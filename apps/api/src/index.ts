import { Queue } from 'bullmq';
import { createApi } from './api.js';
import { createApp } from './app.js';
import { db, livekitEgress, livekitRooms, redis } from './clients.js';
import { config } from './config.js';
import type { Deps } from './deps.js';
import { createMedia } from './media.js';
import { queueConnection, TRANSCODE_QUEUE, type TranscodeJob } from './queue.js';
import { getObject } from './storage.js';

const transcodes = new Queue<TranscodeJob>(TRANSCODE_QUEUE, {
  // Fail at once while Redis is down instead of holding up webhooks. The reconciler retries.
  connection: { ...queueConnection, enableOfflineQueue: false },
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
    // Kept for a while, so queueing a recording again soon after is ignored.
    removeOnComplete: { age: 3600 },
    removeOnFail: { age: 3600 },
  },
});
transcodes.on('error', (err) => console.error('queue:', err.message));

const deps: Deps = {
  db,
  rooms: livekitRooms,
  egress: livekitEgress,
  getObject,
  enqueueTranscode: (recordingId) =>
    transcodes.add('transcode', { recordingId }, { jobId: recordingId }),
};
const media = createMedia(deps);

const app = createApp(
  {
    postgres: () => db.query('SELECT 1 FROM users LIMIT 1'), // also fails if migrations have not run
    redis: () => redis.ping(),
    livekit: () => livekitRooms.listRooms(), // also proves the key and secret match
    s3: () => getObject('health'), // a missing object still proves the bucket and keys work
  },
  createApi(deps, media),
);

const server = app.listen(config.API_PORT, (err) => {
  if (err) throw err;
  console.log(`API on http://localhost:${config.API_PORT}`);
});
const stopReconciler = media.startReconciler();

async function shutdown() {
  setTimeout(() => process.exit(1), 10_000).unref();
  const closed = new Promise((resolve) => server.close(resolve));
  await Promise.all([closed, stopReconciler()]);
  await Promise.all([transcodes.close(), db.end()]);
  redis.disconnect();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    shutdown().then(
      () => process.exit(0),
      (err) => {
        console.error('shutdown failed:', err);
        process.exit(1);
      },
    );
  });
}
