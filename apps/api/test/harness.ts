import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { after } from 'node:test';
import {
  EgressInfo,
  EgressStatus,
  ParticipantInfo,
  type EncodedFileOutput,
  type SegmentedFileOutput,
} from 'livekit-server-sdk';
import pg from 'pg';
import { createApi } from '../src/api.js';
import { createApp } from '../src/app.js';
import type { Deps } from '../src/deps.js';
import { createMedia } from '../src/media.js';

type Started = { roomId: string; info: EgressInfo; output: any; options: any };
type Json = Record<string, any>;

/** A database schema of its own per test file, so files can run in parallel. */
async function createTestDb() {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  await admin.query('CREATE DATABASE voxel_test').catch((err: { code?: string }) => {
    // It exists, or a parallel test file is creating it right now.
    if (err.code !== '42P04' && err.code !== '23505') throw err;
  });
  await admin.end();

  url.pathname = '/voxel_test';
  const schema = `t_${randomBytes(6).toString('hex')}`;
  const setup = new pg.Client({ connectionString: url.href });
  await setup.connect();
  await setup.query(`CREATE SCHEMA ${schema}`);
  await setup.end();

  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.href;
  await import('../src/migrate.js');
  const db = new pg.Pool({ connectionString: url.href });
  return {
    db,
    async drop() {
      await db.query(`DROP SCHEMA ${schema} CASCADE`);
      await db.end();
    },
  };
}

export async function setup() {
  const { db, drop } = await createTestDb();

  // Fakes. Tests change these fields to steer them.
  const fake = {
    inCall: [randomUUID()] as string[],
    startError: undefined as Error | undefined,
    stopError: undefined as Error | undefined,
    onStart: async (_info: EgressInfo) => {},
    started: [] as Started[],
    stopped: [] as string[],
    listed: [] as EgressInfo[],
    openRooms: true,
    metadata: new Map<string, unknown>(),
    queued: [] as string[],
    queueError: undefined as Error | undefined,
    objects: new Map<string, () => Readable>(),
  };

  const deps: Deps = {
    db,
    rooms: {
      listRooms: async () => (fake.openRooms ? [{} as never] : []),
      listParticipants: async () =>
        fake.inCall.map((identity) => new ParticipantInfo({ identity })),
      updateRoomMetadata: async (room, metadata) => {
        fake.metadata.set(room, JSON.parse(metadata));
        return {} as never;
      },
    },
    egress: {
      startRoomCompositeEgress: async (roomId: string, output: any, options: any) => {
        if (fake.startError) throw fake.startError;
        const info = egressInfo(output, EgressStatus.EGRESS_STARTING);
        fake.started.push({ roomId, info, output, options });
        await fake.onStart(info);
        return info;
      },
      stopEgress: async (id) => {
        fake.stopped.push(id);
        if (fake.stopError) throw fake.stopError;
        const { output } = fake.started.find((s) => s.info.egressId === id)!;
        return egressInfo(output, EgressStatus.EGRESS_ENDING, id);
      },
      listEgress: async () => fake.listed,
    },
    getObject: async (key) => {
      const body = fake.objects.get(key)?.();
      return body ? { body, size: undefined } : null;
    },
    enqueueTranscode: async (id) => {
      if (fake.queueError) throw fake.queueError;
      fake.queued.push(id);
    },
  };

  const media = createMedia(deps);
  const server = createApp({}, createApi(deps, media)).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await drop();
  });

  async function call(
    cookie: string | undefined,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(cookie && { cookie }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json = res.headers.get('content-type')?.includes('json');
    return { status: res.status, headers: res.headers, text, body: (json ? JSON.parse(text) : {}) as Json };
  }

  async function signup(displayName = 'Someone') {
    const email = `${randomUUID()}@example.com`;
    const res = await call(undefined, 'POST', '/auth/signup', {
      email,
      password: 'correct horse',
      displayName,
    });
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    return {
      ...(res.body.user as { id: string }),
      email,
      cookie,
      call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) =>
        call(cookie, method, path, body, headers),
    };
  }

  /** A new room with one person in each role, and an outsider. */
  async function roomWithMembers() {
    const [host, speaker, viewer, outsider] = await Promise.all([
      signup('Host'),
      signup('Speaker'),
      signup('Viewer'),
      signup('Outsider'),
    ]);
    const { room } = (await host.call('POST', '/rooms', { name: 'Room' })).body;
    await speaker.call('POST', `/invites/${room.invites.speaker}/join`);
    await viewer.call('POST', `/invites/${room.invites.viewer}/join`);
    return { host, speaker, viewer, outsider, room, path: `/rooms/${room.id}` };
  }

  return { base, db, fake, media, call, signup, roomWithMembers };
}

/** What LiveKit would report about an egress writing to `output`. */
export function egressInfo(
  output: EncodedFileOutput | SegmentedFileOutput,
  status: EgressStatus,
  egressId = `EG_${randomBytes(6).toString('hex')}`,
) {
  const value = 'filepath' in output ? { fileOutputs: [output] } : { segmentOutputs: [output] };
  return EgressInfo.fromJson({
    egressId,
    status,
    roomComposite: JSON.parse(
      JSON.stringify({
        fileOutputs: value.fileOutputs?.map((o) => o.toJson()),
        segmentOutputs: value.segmentOutputs?.map((o) => o.toJson()),
      }),
    ),
  });
}
