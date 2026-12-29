import {
  AudioCodec,
  EgressStatus,
  EncodedFileOutput,
  EncodedFileType,
  EncodingOptions,
  EncodingOptionsPreset,
  SegmentedFileOutput,
  ServerError,
  VideoCodec,
  type EgressInfo,
} from 'livekit-server-sdk';
import { config } from './config.js';
import type { Deps } from './deps.js';
import { HttpError, uuid } from './http.js';
import { keys } from './storage.js';

type Kind = 'recording' | 'broadcast';
const KINDS = {
  recording: { table: 'recordings', active: 'recording' },
  broadcast: { table: 'broadcasts', active: 'live' },
} as const;

type Row = { kind: Kind; id: string; room_id: string; egress_id: string | null; status: string };

const RECONCILE_MS = 15_000;
// Longer than a start request can take, so a row that is still starting is left alone.
const START_GRACE = '60 seconds';

// Every output path contains our row id. That links an egress to its row even when
// egress_id was never saved.
const OUTPUT_PATH = /"(?:recordings|broadcasts)\/([0-9a-f-]{36})\//;
const rowIdOf = (info: EgressInfo) => OUTPUT_PATH.exec(info.toJsonString())?.[1] ?? null;

const errorCode = (err: unknown) => (err instanceof ServerError ? err.code : undefined);
// Stopping an egress that is still starting takes longer than the request may.
const timedOut = (err: unknown) =>
  errorCode(err) === 'deadline_exceeded' || (err instanceof Error && err.name === 'TimeoutError');
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// Not the 720p preset: its enum value is 0, which the SDK drops, giving 1080p.
const HD_720P = new EncodingOptions({
  width: 1280,
  height: 720,
  framerate: 30,
  videoCodec: VideoCodec.H264_MAIN,
  videoBitrate: 3000,
  keyFrameInterval: 4,
  audioCodec: AudioCodec.AAC,
  audioBitrate: 128,
  audioFrequency: 48000,
});

function outputFor(kind: Kind, id: string) {
  if (kind === 'recording') {
    return {
      output: new EncodedFileOutput({
        fileType: EncodedFileType.MP4,
        filepath: keys.recordingSource(id),
        disableManifest: true,
      }),
      encodingOptions:
        config.RECORDING_QUALITY === '1080p' ? EncodingOptionsPreset.H264_1080P_30 : HD_720P,
    };
  }
  return {
    output: new SegmentedFileOutput({
      filenamePrefix: keys.broadcast(id, 'seg'),
      playlistName: keys.broadcast(id, 'full.m3u8'),
      livePlaylistName: keys.broadcast(id, 'live.m3u8'),
      segmentDuration: 4,
      disableManifest: true,
    }),
    encodingOptions: HD_720P,
  };
}

export type Media = ReturnType<typeof createMedia>;

export function createMedia({ db, rooms, egress, enqueueTranscode }: Deps) {
  /** Tells everyone in the call whether it is live or being recorded. Never throws. */
  async function syncMetadata(roomId: string) {
    try {
      let sent: string | undefined;
      // Reads again after sending, so of two overlapping calls the newest state wins.
      for (;;) {
        const { rows } = await db.query<{ kind: 'live' | 'recording'; capturing: boolean }>(
          `SELECT 'live' AS kind, capturing_since IS NOT NULL AS capturing
           FROM broadcasts WHERE room_id = $1 AND status = 'live'
           UNION ALL
           SELECT 'recording', capturing_since IS NOT NULL
           FROM recordings WHERE room_id = $1 AND status = 'recording'`,
          [roomId],
        );
        const stateOf = (kind: 'live' | 'recording') => rows.find((r) => r.kind === kind);
        const metadata = JSON.stringify({
          live: stateOf('live') !== undefined,
          liveStarting: stateOf('live')?.capturing === false,
          recording: stateOf('recording') !== undefined,
          recordingStarting: stateOf('recording')?.capturing === false,
        });
        if (metadata === sent) return;
        await rooms.updateRoomMetadata(roomId, metadata);
        sent = metadata;
      }
    } catch (err) {
      if (errorCode(err) !== 'not_found') {
        console.error(`room ${roomId}: metadata not updated:`, message(err));
      }
    }
  }

  async function enqueue(recordingId: string) {
    try {
      await enqueueTranscode(recordingId);
    } catch (err) {
      // The row stays `processing`, and the reconciler queues those again.
      console.error(`recording ${recordingId}: not queued yet:`, message(err));
    }
  }

  async function finish({ kind, id, room_id }: Row, status: 'failed' | 'ended') {
    const { table, active } = KINDS[kind];
    const { rowCount } = await db.query(
      `UPDATE ${table} SET status = $2 WHERE id = $1 AND status = $3`,
      [id, status, active],
    );
    if (rowCount) await syncMetadata(room_id);
  }

  async function markCapturing({ kind, id, room_id }: Row) {
    const { table, active } = KINDS[kind];
    const { rowCount } = await db.query(
      `UPDATE ${table} SET capturing_since = now()
       WHERE id = $1 AND status = $2 AND capturing_since IS NULL`,
      [id, active],
    );
    if (rowCount) await syncMetadata(room_id);
  }

  async function completeRecording(row: Row) {
    // Also from `failed`: we may have given up on an egress that did finish. source_key keeps
    // a repeated event from reviving a recording whose conversion failed.
    const { rowCount } = await db.query(
      `UPDATE recordings SET status = 'processing', source_key = $2
       WHERE id = $1 AND status IN ('recording', 'failed') AND source_key IS NULL`,
      [row.id, keys.recordingSource(row.id)],
    );
    if (!rowCount) return;
    await enqueue(row.id);
    await syncMetadata(row.room_id);
  }

  async function findRow(info: EgressInfo): Promise<Row | undefined> {
    const { rows } = await db.query<Row>(
      `SELECT 'recording' AS kind, id, room_id, egress_id, status FROM recordings
       WHERE egress_id = $1 OR id = $2
       UNION ALL
       SELECT 'broadcast', id, room_id, egress_id, status FROM broadcasts
       WHERE egress_id = $1 OR id = $2`,
      [info.egressId, rowIdOf(info)],
    );
    return rows[0];
  }

  /**
   * Brings our row in line with what LiveKit reports. Called for webhooks and by the
   * reconciler, with repeated and out-of-order reports, so every step is safe to repeat.
   */
  async function applyEgress(info: EgressInfo) {
    const row = await findRow(info);
    if (!row) return;
    if (row.egress_id === null) {
      await db.query(
        `UPDATE ${KINDS[row.kind].table} SET egress_id = $2 WHERE id = $1 AND egress_id IS NULL`,
        [row.id, info.egressId],
      );
    }

    switch (info.status) {
      case EgressStatus.EGRESS_STARTING:
      case EgressStatus.EGRESS_ACTIVE:
        // We already gave up on it, for example because the start request timed out.
        if (row.status === 'failed' || row.status === 'ended') {
          await egress.stopEgress(info.egressId).catch((err) => {
            console.warn(`egress ${info.egressId}: not stopped:`, message(err));
          });
        } else if (info.status === EgressStatus.EGRESS_ACTIVE) {
          await markCapturing(row);
        }
        return;
      case EgressStatus.EGRESS_COMPLETE:
      case EgressStatus.EGRESS_LIMIT_REACHED:
        if (row.kind === 'recording') await completeRecording(row);
        else await finish(row, 'ended');
        return;
      case EgressStatus.EGRESS_FAILED:
      case EgressStatus.EGRESS_ABORTED:
        console.error(`${row.kind} ${row.id}: egress failed:`, info.error);
        await finish(row, 'failed');
    }
  }

  async function start(kind: Kind, roomId: string): Promise<string> {
    const participants = await rooms.listParticipants(roomId).catch((err) => {
      if (errorCode(err) === 'not_found') return [];
      throw err;
    });
    // People are identified by user id. An Egress recorder also shows up as a participant.
    if (!participants.some((p) => uuid.safeParse(p.identity).success)) {
      throw new HttpError(409, 'Nobody is in the call yet');
    }

    const { table } = KINDS[kind];
    const inserted = await db.query<Row>(
      `INSERT INTO ${table} (room_id) VALUES ($1) ON CONFLICT DO NOTHING
       RETURNING '${kind}' AS kind, id, room_id, egress_id, status`,
      [roomId],
    );
    const row = inserted.rows[0];
    if (!row) {
      throw new HttpError(409, kind === 'recording' ? 'Already recording' : 'Already live');
    }

    let info: EgressInfo;
    try {
      const { output, encodingOptions } = outputFor(kind, row.id);
      info = await egress.startRoomCompositeEgress(roomId, output, {
        layout: 'grid',
        encodingOptions,
      });
    } catch (err) {
      console.error(`${kind} ${row.id}: egress did not start:`, message(err));
      await finish(row, 'failed');
      throw new HttpError(503, `Could not start the ${kind}. Please try again.`);
    }
    await db.query(`UPDATE ${table} SET egress_id = $2 WHERE id = $1`, [row.id, info.egressId]);
    await syncMetadata(roomId);
    return row.id;
  }

  /** Returns the id of what was stopped, or null when nothing was running. */
  async function stop(kind: Kind, roomId: string): Promise<string | null> {
    const { table, active } = KINDS[kind];
    const { rows } = await db.query<Row>(
      `SELECT '${kind}' AS kind, id, room_id, egress_id, status FROM ${table}
       WHERE room_id = $1 AND status = $2`,
      [roomId, active],
    );
    const row = rows[0];
    if (!row) return null;
    if (!row.egress_id) throw new HttpError(409, 'Still starting. Try again in a moment.');
    await stopRow(row, row.egress_id).catch((err) => {
      if (!timedOut(err)) throw err; // otherwise it has been told to stop, and will report that
    });
    if (kind === 'broadcast') await finish(row, 'ended'); // no file to wait for, so over right away
    return row.id;
  }

  async function stopRow(row: Row, egressId: string) {
    try {
      await applyEgress(await egress.stopEgress(egressId));
    } catch (err) {
      switch (errorCode(err)) {
        case 'failed_precondition': // it already ended
          for (const info of await egress.listEgress({ egressId })) await applyEgress(info);
          break;
        case 'not_found':
        case 'unavailable': // no Egress worker is running it any more
          console.error(`${row.kind} ${row.id}: egress is gone:`, message(err));
          await finish(row, 'failed');
          break;
        default:
          throw err;
      }
    }
  }

  async function reconcileRow(row: Row & { stale: boolean }) {
    const infos = await egress.listEgress({ roomName: row.room_id });
    const info = infos.find((i) => i.egressId === row.egress_id || rowIdOf(i) === row.id);
    if (!info) {
      if (row.stale) await finish(row, 'failed');
      return;
    }
    await applyEgress(info);
    // An egress ends with its room. If LiveKit still lists it as running after that, the
    // Egress worker probably died without reporting; stopping it settles the row.
    if (
      row.stale &&
      info.status === EgressStatus.EGRESS_ACTIVE &&
      (await rooms.listRooms([row.room_id])).length === 0
    ) {
      await stopRow(row, info.egressId).catch((err) => {
        if (!timedOut(err)) throw err;
        return finish(row, 'failed');
      });
    }
  }

  /** Repairs whatever lost webhooks, crashes and failed enqueues left behind. */
  async function reconcile() {
    const active = await db.query<Row & { stale: boolean }>(
      `SELECT 'recording' AS kind, id, room_id, egress_id, status,
              created_at < now() - $1::interval AS stale
       FROM recordings WHERE status = 'recording'
       UNION ALL
       SELECT 'broadcast', id, room_id, egress_id, status, created_at < now() - $1::interval
       FROM broadcasts WHERE status = 'live'`,
      [START_GRACE],
    );
    for (const row of active.rows) {
      await reconcileRow(row).catch((err) => {
        console.error(`${row.kind} ${row.id}: not reconciled:`, message(err));
      });
    }

    const processing = await db.query<{ id: string }>(
      `SELECT id FROM recordings WHERE status = 'processing'`,
    );
    for (const { id } of processing.rows) await enqueue(id);
  }

  /** Runs reconcile() repeatedly, never overlapping. Returns a function that stops it. */
  function startReconciler() {
    let timer: NodeJS.Timeout;
    let stopped = false;
    let running = Promise.resolve();
    const tick = () => {
      running = reconcile()
        .catch((err) => console.error('reconciler:', message(err)))
        .then(() => {
          if (!stopped) timer = setTimeout(tick, RECONCILE_MS);
        });
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
      return running;
    };
  }

  return { start, stop, applyEgress, syncMetadata, reconcile, startReconciler };
}
