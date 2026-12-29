import { pipeline } from 'node:stream/promises';
import { Router, type Response } from 'express';
import { currentUser } from './auth.js';
import type { Deps } from './deps.js';
import { HttpError, uuid } from './http.js';
import { keys } from './storage.js';

// Exactly the names Egress and the worker write, so nothing else in storage is reachable.
const LIVE_FILE = /^(live\.m3u8|seg_\d{5,}\.ts)$/;
const RECORDING_FILE = /^(master\.m3u8|v\d\/(index\.m3u8|seg_\d{3,}\.ts))$/;

export function hlsRoutes({ db, getObject }: Pick<Deps, 'db' | 'getObject'>) {
  const router = Router();

  async function send(res: Response, key: string) {
    const object = await getObject(key);
    if (!object) throw new HttpError(404, 'Not found');
    if (res.destroyed) {
      object.body.destroy(); // the client left while storage was answering
      return;
    }
    const playlist = key.endsWith('.m3u8');
    res.set({
      'Content-Type': playlist ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
      'Cache-Control': playlist ? 'no-store' : 'private, max-age=3600',
    });
    if (object.size !== undefined) res.set('Content-Length', String(object.size));
    try {
      await pipeline(object.body, res); // destroys the storage stream if the client leaves
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
        console.error(`${key}: stream failed:`, err);
      }
    }
  }

  router.get('/rooms/:id/live/:file', async (req, res) => {
    const { id, file } = req.params;
    if (!LIVE_FILE.test(file) || !uuid.safeParse(id).success) throw new HttpError(404, 'Not found');
    const { rows } = await db.query<{ id: string }>(
      `SELECT b.id FROM broadcasts b JOIN memberships m ON m.room_id = b.room_id AND m.user_id = $1
       WHERE b.room_id = $2 AND b.status = 'live'`,
      [currentUser(res).id, id],
    );
    if (!rows[0]) throw new HttpError(404, 'Not live');
    await send(res, keys.broadcast(rows[0].id, file));
  });

  router.get('/recordings/:id/hls/*file', async (req, res) => {
    const { id } = req.params;
    const file = req.params.file.join('/');
    if (!RECORDING_FILE.test(file) || !uuid.safeParse(id).success) {
      throw new HttpError(404, 'Not found');
    }
    const { rows } = await db.query<{ id: string }>(
      `SELECT c.id FROM recordings c JOIN memberships m ON m.room_id = c.room_id AND m.user_id = $1
       WHERE c.id = $2 AND c.status = 'ready'`,
      [currentUser(res).id, id],
    );
    if (!rows[0]) throw new HttpError(404, 'Recording not found');
    await send(res, keys.recordingHls(rows[0].id, file));
  });

  return router;
}
