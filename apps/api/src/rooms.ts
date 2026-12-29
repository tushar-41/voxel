import { randomBytes } from 'node:crypto';
import { Router, type Response } from 'express';
import { AccessToken } from 'livekit-server-sdk';
import type { Pool } from 'pg';
import { z } from 'zod';
import { currentUser } from './auth.js';
import { config } from './config.js';
import { HttpError, parseBody, text, uuid } from './http.js';
import type { Media } from './media.js';

type Role = 'host' | 'speaker' | 'viewer';
type RoomRow = {
  id: string;
  name: string;
  role: Role;
  createdAt: Date;
  live: boolean;
  recording: boolean;
  speaker_code: string;
  viewer_code: string;
};

// $1 is the user, so a room they are not a member of never comes back.
const SELECT_ROOMS = `
  SELECT r.id, r.name, m.role, r.created_at AS "createdAt",
    EXISTS (SELECT 1 FROM broadcasts b WHERE b.room_id = r.id AND b.status = 'live') AS live,
    EXISTS (SELECT 1 FROM recordings c WHERE c.room_id = r.id AND c.status = 'recording') AS recording,
    r.speaker_code, r.viewer_code
  FROM rooms r JOIN memberships m ON m.room_id = r.id AND m.user_id = $1`;

function toRoom({ speaker_code, viewer_code, ...room }: RoomRow) {
  if (room.role !== 'host') return room;
  return { ...room, invites: { speaker: speaker_code, viewer: viewer_code } };
}

const RECORDING_COLUMNS = 'id, status, created_at AS "createdAt"';
const inviteCode = () => randomBytes(16).toString('base64url');
const roomBody = z.object({ name: text('Room name', 80) });

export function roomRoutes(db: Pool, media: Media) {
  const router = Router();

  async function getRoom(res: Response, roomId: string) {
    if (uuid.safeParse(roomId).success) {
      const { rows } = await db.query<RoomRow>(`${SELECT_ROOMS} WHERE r.id = $2`, [
        currentUser(res).id,
        roomId,
      ]);
      if (rows[0]) return rows[0];
    }
    throw new HttpError(404, 'Room not found');
  }

  async function getHostedRoom(res: Response, roomId: string) {
    const room = await getRoom(res, roomId);
    if (room.role !== 'host') throw new HttpError(403, 'Only the host can do this');
    return room;
  }

  async function getRecording(id: string) {
    const { rows } = await db.query(`SELECT ${RECORDING_COLUMNS} FROM recordings WHERE id = $1`, [
      id,
    ]);
    return rows[0];
  }

  router.get('/rooms', async (_req, res) => {
    const { rows } = await db.query<RoomRow>(`${SELECT_ROOMS} ORDER BY r.created_at DESC, r.id`, [
      currentUser(res).id,
    ]);
    res.json({ rooms: rows.map(toRoom) });
  });

  router.post('/rooms', async (req, res) => {
    const { name } = parseBody(roomBody, req.body);
    // One statement, so the room and its host are created together or not at all.
    const { rows } = await db.query<{ id: string }>(
      `WITH room AS (
         INSERT INTO rooms (name, owner_id, speaker_code, viewer_code)
         VALUES ($1, $2, $3, $4) RETURNING id
       )
       INSERT INTO memberships (room_id, user_id, role)
       SELECT id, $2, 'host' FROM room RETURNING room_id AS id`,
      [name, currentUser(res).id, inviteCode(), inviteCode()],
    );
    res.status(201).json({ room: toRoom(await getRoom(res, rows[0]!.id)) });
  });

  router.get('/rooms/:id', async (req, res) => {
    res.json({ room: toRoom(await getRoom(res, req.params.id)) });
  });

  router.post('/invites/:code/join', async (req, res) => {
    const { code } = req.params;
    const { rows } = /^[\w-]{22}$/.test(code)
      ? await db.query<{ room_id: string }>(
          `INSERT INTO memberships (room_id, user_id, role)
           SELECT id, $2, CASE WHEN speaker_code = $1 THEN 'speaker' ELSE 'viewer' END
           FROM rooms WHERE speaker_code = $1 OR viewer_code = $1
           ON CONFLICT (room_id, user_id) DO UPDATE SET role =
             CASE WHEN memberships.role = 'viewer' THEN EXCLUDED.role ELSE memberships.role END
           RETURNING room_id`,
          [code, currentUser(res).id],
        )
      : { rows: [] };
    if (!rows[0]) throw new HttpError(404, 'This invite link is not valid');
    res.json({ room: toRoom(await getRoom(res, rows[0].room_id)) });
  });

  router.post('/rooms/:id/token', async (req, res) => {
    const room = await getRoom(res, req.params.id);
    const user = currentUser(res);
    const canPublish = room.role !== 'viewer';
    const token = new AccessToken(config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET, {
      identity: user.id,
      name: user.displayName,
      ttl: '10m',
    });
    // LiveKit treats a missing permission as granted, so each one is spelled out.
    token.addGrant({
      room: room.id,
      roomJoin: true,
      canSubscribe: true,
      canPublish,
      canPublishData: canPublish,
    });
    res.json({ token: await token.toJwt(), url: config.LIVEKIT_PUBLIC_URL });
  });

  router.post('/rooms/:id/live', async (req, res) => {
    const { id } = await getHostedRoom(res, req.params.id);
    await media.start('broadcast', id);
    res.status(201).json({ room: toRoom(await getRoom(res, id)) });
  });

  router.delete('/rooms/:id/live', async (req, res) => {
    const { id } = await getHostedRoom(res, req.params.id);
    await media.stop('broadcast', id);
    res.json({ room: toRoom(await getRoom(res, id)) });
  });

  router.get('/rooms/:id/recordings', async (req, res) => {
    const { id } = await getRoom(res, req.params.id);
    const { rows } = await db.query(
      `SELECT ${RECORDING_COLUMNS} FROM recordings WHERE room_id = $1 ORDER BY created_at DESC, id`,
      [id],
    );
    res.json({ recordings: rows });
  });

  router.post('/rooms/:id/recordings', async (req, res) => {
    const { id } = await getHostedRoom(res, req.params.id);
    const recordingId = await media.start('recording', id);
    res.status(201).json({ recording: await getRecording(recordingId) });
  });

  router.delete('/rooms/:id/recordings/current', async (req, res) => {
    const { id } = await getHostedRoom(res, req.params.id);
    const recordingId = await media.stop('recording', id);
    if (!recordingId) throw new HttpError(404, 'Nothing is being recorded');
    res.json({ recording: await getRecording(recordingId) });
  });

  return router;
}
