import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { TokenVerifier } from 'livekit-server-sdk';
import { config } from '../src/config.js';
import { setup } from './harness.js';

const app = await setup();
const { host, speaker, viewer, outsider, room, path } = await app.roomWithMembers();

test('every room route needs a session', async () => {
  for (const [method, url] of [
    ['GET', '/rooms'],
    ['GET', path],
    ['POST', `${path}/token`],
    ['GET', `${path}/live/live.m3u8`],
    ['GET', `/recordings/${randomUUID()}/hls/master.m3u8`],
  ] as const) {
    assert.equal((await app.call(undefined, method, url)).status, 401, url);
  }
});

test('the creator is host and only hosts see invite codes', async () => {
  assert.equal(room.role, 'host');
  assert.equal(room.live, false);
  assert.equal(room.recording, false);
  assert.notEqual(room.invites.speaker, room.invites.viewer);
  for (const member of [speaker, viewer]) {
    const seen = (await member.call('GET', path)).body.room;
    assert.deepEqual(Object.keys(seen).sort(), ['createdAt', 'id', 'live', 'name', 'recording', 'role']);
  }
});

test('rooms are listed newest first, own rooms only', async () => {
  const second = (await host.call('POST', '/rooms', { name: 'Second' })).body.room;
  const list = (await host.call('GET', '/rooms')).body.rooms;
  assert.deepEqual(list.map((r: { id: string }) => r.id), [second.id, room.id]);
  assert.deepEqual((await outsider.call('GET', '/rooms')).body.rooms, []);
});

test('non-members get 404 everywhere, and no token', async () => {
  for (const [method, url] of [
    ['GET', path],
    ['POST', `${path}/token`],
    ['POST', `${path}/live`],
    ['DELETE', `${path}/live`],
    ['GET', `${path}/recordings`],
    ['POST', `${path}/recordings`],
    ['DELETE', `${path}/recordings/current`],
  ] as const) {
    const res = await outsider.call(method, url);
    assert.equal(res.status, 404, url);
    assert.equal(res.body.token, undefined);
  }
  assert.equal((await host.call('GET', '/rooms/not-a-uuid')).status, 404);
});

test('only the host can record or go live', async () => {
  for (const member of [speaker, viewer]) {
    assert.equal((await member.call('POST', `${path}/live`)).status, 403);
    assert.equal((await member.call('DELETE', `${path}/live`)).status, 403);
    assert.equal((await member.call('POST', `${path}/recordings`)).status, 403);
    assert.equal((await member.call('DELETE', `${path}/recordings/current`)).status, 403);
  }
  assert.equal(app.fake.started.length, 0);
});

test('tokens carry the identity and what the role allows', async () => {
  const verifier = new TokenVerifier(config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET);
  for (const [member, mayPublish] of [
    [host, true],
    [speaker, true],
    [viewer, false],
  ] as const) {
    const { status, body } = await member.call('POST', `${path}/token`);
    assert.equal(status, 200);
    assert.equal(body.url, config.LIVEKIT_PUBLIC_URL);
    const claims = await verifier.verify(body.token);
    assert.equal(claims.sub, member.id);
    assert.deepEqual(claims.video, {
      room: room.id,
      roomJoin: true,
      canSubscribe: true,
      canPublish: mayPublish,
      canPublishData: mayPublish,
    });
    const secondsLeft = claims.exp! - Date.now() / 1000;
    assert.ok(secondsLeft > 590 && secondsLeft <= 600);
  }
});

test('an invite can raise a role but never lower it', async () => {
  const guest = await app.signup();
  const join = async (user: typeof guest, code: string) =>
    (await user.call('POST', `/invites/${code}/join`)).body.room?.role;
  assert.equal(await join(guest, room.invites.viewer), 'viewer');
  assert.equal(await join(guest, room.invites.speaker), 'speaker');
  assert.equal(await join(guest, room.invites.viewer), 'speaker');
  assert.equal(await join(host, room.invites.viewer), 'host');
  for (const code of ['nope', 'x'.repeat(22), '%00']) {
    assert.equal((await guest.call('POST', `/invites/${code}/join`)).status, 404);
  }
});
