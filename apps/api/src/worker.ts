import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { WaitingError, Worker, type Job } from 'bullmq';
import { db, redis } from './clients.js';
import { queueConnection, TRANSCODE_QUEUE, type TranscodeJob } from './queue.js';
import { getObject, keys, putFile } from './storage.js';
import { transcodeToHls } from './transcode.js';

const UPLOADS_IN_PARALLEL = 4;
const MASTER = 'master.m3u8';

const shutdown = new AbortController();

async function retry<T>(attempts: number, signal: AbortSignal | undefined, fn: () => Promise<T>) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts) throw err;
      await sleep(500 * 2 ** attempt, undefined, { signal });
    }
  }
}

async function upload(recordingId: string, dir: string, file: string, signal: AbortSignal) {
  const local = path.join(dir, file);
  const { size } = await stat(local);
  const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
  await retry(3, signal, () => putFile(keys.recordingHls(recordingId, file), local, size, type));
}

async function uploadHls(recordingId: string, dir: string, signal: AbortSignal) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const pending = entries
    .filter((e) => e.isFile() && e.name !== MASTER)
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replaceAll('\\', '/'));

  // allSettled, not all: every stream must be closed before the directory is removed.
  let failed = false;
  const results = await Promise.allSettled(
    Array.from({ length: UPLOADS_IN_PARALLEL }, async () => {
      for (let file = pending.pop(); file && !failed; file = pending.pop()) {
        try {
          await upload(recordingId, dir, file, signal);
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    }),
  );
  for (const r of results) if (r.status === 'rejected') throw r.reason;

  // Last, so a master playlist never points at renditions that are not there yet.
  await upload(recordingId, dir, MASTER, signal);
}

/** Safe to rerun: the output keys are the same every time and are overwritten. */
async function processRecording(recordingId: string, signal: AbortSignal) {
  const { rows } = await db.query<{ status: string; source_key: string | null }>(
    'SELECT status, source_key FROM recordings WHERE id = $1',
    [recordingId],
  );
  const recording = rows[0];
  if (!recording) return console.log(`recording ${recordingId}: deleted, skipping`);
  if (recording.status === 'ready') return;
  if (!recording.source_key) throw new Error(`recording ${recordingId} has no source_key`);

  const started = Date.now();
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'voxel-transcode-'));
  try {
    const source = path.join(tmp, 'source.mp4');
    const out = path.join(tmp, 'hls');
    await mkdir(out);

    const object = await getObject(recording.source_key);
    if (!object) throw new Error(`source object ${recording.source_key} does not exist`);
    await pipeline(object.body, createWriteStream(source), { signal });

    const { rungs } = await transcodeToHls(source, out, signal);
    await uploadHls(recordingId, out, signal);
    await db.query(`UPDATE recordings SET status = 'ready' WHERE id = $1`, [recordingId]);

    const heights = rungs.map((r) => `${r.height}p`).join(', ');
    console.log(`recording ${recordingId}: ready (${heights}) in ${Date.now() - started} ms`);
  } finally {
    // Retries cover Windows briefly holding files open after a process exits.
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
      (err: Error) => console.error(`could not remove ${tmp}:`, err.message),
    );
  }
}

const worker = new Worker<TranscodeJob>(
  TRANSCODE_QUEUE,
  async (job: Job<TranscodeJob>, token, cancelled) => {
    const signal = cancelled ? AbortSignal.any([shutdown.signal, cancelled]) : shutdown.signal;
    try {
      await processRecording(job.data.recordingId, signal);
    } catch (err) {
      if (!shutdown.signal.aborted) throw err;
      // Interrupted by a restart: back to the queue without using up an attempt.
      await job.moveToWait(token);
      throw new WaitingError();
    }
  },
  {
    connection: queueConnection,
    concurrency: 1,
    // A killed worker leaves a stalled job. Allow a few before giving up on it.
    maxStalledCount: 3,
  },
);

worker.on('error', (err) => console.error('worker:', err.message));

// The lock is gone, so another worker may already have this job.
worker.on('lockRenewalFailed', (jobIds) => {
  for (const id of jobIds) worker.cancelJob(id, 'lost the job lock');
});

// Also fires for jobs that stalled too often, which never reach the processor.
const statusWrites = new Set<Promise<void>>();
worker.on('failed', (job, err) => {
  if (!job) return;
  const { recordingId } = job.data;
  console.error(`recording ${recordingId}: attempt ${job.attemptsMade} failed:`, err.message);
  if (!job.finishedOn) return; // will be retried

  const write = retry(5, undefined, () =>
    db.query(`UPDATE recordings SET status = 'failed' WHERE id = $1 AND status = 'processing'`, [
      recordingId,
    ]),
  )
    .then(() => {})
    .catch((e: Error) => console.error(`recording ${recordingId}: not marked failed:`, e.message))
    .finally(() => statusWrites.delete(write));
  statusWrites.add(write);
});

async function stop() {
  if (shutdown.signal.aborted) return;
  console.log('worker: shutting down');
  shutdown.abort();
  await worker.close(); // waits for the current job to be handed back
  await Promise.all(statusWrites);
  redis.disconnect();
  await db.end();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stop().then(
      () => process.exit(0),
      (err: Error) => {
        console.error('worker: shutdown failed:', err.message);
        process.exit(1);
      },
    );
  });
}

console.log(`worker: waiting for jobs on "${TRANSCODE_QUEUE}"`);
