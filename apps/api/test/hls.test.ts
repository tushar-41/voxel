import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { setup } from './harness.js';

const app = await setup();
const { fake, db } = app;
const { host, viewer, outsider, room, path } = await app.roomWithMembers();

const { rows } = await db.query(
  `INSERT INTO recordings (room_id, status) VALUES ($1, 'ready') RETURNING id`,
  [room.id],
);
const recordingId: string = rows[0].id;
const hls = `/recordings/${recordingId}/hls`;
const put = (key: string, text: string) => fake.objects.set(key, () => Readable.from([Buffer.from(text)]));

test('members can play a recording', async () => {
  put(`recordings/${recordingId}/hls/master.m3u8`, 'master');
  put(`recordings/${recordingId}/hls/v0/seg_000.ts`, 'segment');

  const master = await viewer.call('GET', `${hls}/master.m3u8`);
  assert.equal(master.text, 'master');
  assert.equal(master.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  assert.equal(master.headers.get('cache-control'), 'no-store');

  const segment = await viewer.call('GET', `${hls}/v0/seg_000.ts`);
  assert.equal(segment.text, 'segment');
  assert.equal(segment.headers.get('content-type'), 'video/mp2t');
  assert.match(segment.headers.get('cache-control')!, /^private, max-age=\d+$/);

  assert.equal((await viewer.call('GET', `${hls}/v1/index.m3u8`)).status, 404); // not in storage
  assert.equal((await outsider.call('GET', `${hls}/master.m3u8`)).status, 404);
});

test('a recording plays only when ready', async () => {
  for (const status of ['recording', 'processing', 'failed']) {
    await db.query('UPDATE recordings SET status = $1', [status]);
    assert.equal((await host.call('GET', `${hls}/master.m3u8`)).status, 404);
  }
  await db.query(`UPDATE recordings SET status = 'ready'`);
});

test('no other file name reaches storage', async (t) => {
  assert.equal((await host.call('POST', `${path}/live`)).status, 201);
  const has = t.mock.method(fake.objects, 'get');
  for (const file of [
    '../source.mp4',
    '..%2fsource.mp4',
    '..%5csource.mp4',
    'v0/..%2f..%2fsource.mp4',
    'v0%2f..%2fmaster.m3u8',
    'master.m3u8%00',
    'master.m3u8%0a',
    'v0/seg_000.ts.mp4',
    'v10/index.m3u8',
    'source.mp4',
    'full.m3u8',
    '%2e%2e/%2e%2e/x',
  ]) {
    assert.equal((await host.call('GET', `${hls}/${file}`)).status, 404, file);
    assert.equal((await host.call('GET', `${path}/live/${file}`)).status, 404, file);
  }
  assert.equal((await host.call('GET', `/recordings/nope/hls/master.m3u8`)).status, 404);
  assert.equal(has.mock.callCount(), 0);
});

test('the live playlist is for members, while live', async () => {
  const { id } = (await db.query(`SELECT id FROM broadcasts WHERE status = 'live'`)).rows[0];
  const url = `${path}/live/live.m3u8`;
  assert.equal((await viewer.call('GET', url)).status, 404); // no segment yet
  put(`broadcasts/${id}/live.m3u8`, 'live');
  put(`broadcasts/${id}/seg_00000.ts`, 'segment');
  assert.equal((await viewer.call('GET', url)).text, 'live');
  assert.equal((await viewer.call('GET', `${path}/live/seg_00000.ts`)).text, 'segment');
  assert.equal((await outsider.call('GET', url)).status, 404);
  assert.equal((await host.call('DELETE', `${path}/live`)).status, 200);
  assert.equal((await viewer.call('GET', url)).status, 404);
});

test('the storage stream is closed when the client disconnects', { timeout: 5000 }, async () => {
  const body = new Readable({ read() {} });
  body.push('first bytes');
  fake.objects.set(`recordings/${recordingId}/hls/v0/seg_001.ts`, () => body);
  const client = new AbortController();
  const closed = new Promise((resolve) => body.once('close', resolve));
  const res = await fetch(`${app.base}${hls}/v0/seg_001.ts`, {
    headers: { cookie: viewer.cookie },
    signal: client.signal,
  });
  assert.equal(res.status, 200);
  client.abort();
  await closed;
  assert.ok(body.destroyed);
});
