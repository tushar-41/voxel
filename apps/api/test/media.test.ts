import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { AccessToken, EgressStatus, ServerError } from 'livekit-server-sdk';
import { config } from '../src/config.js';
import { egressInfo, setup } from './harness.js';

const app = await setup();
const { fake, media, db } = app;
const { host, viewer, room, path } = await app.roomWithMembers();
const { EGRESS_ACTIVE, EGRESS_ENDING, EGRESS_COMPLETE, EGRESS_FAILED, EGRESS_ABORTED } = EgressStatus;

const defaults = { ...fake };
beforeEach(async () => {
  Object.assign(fake, defaults, { started: [], stopped: [], listed: [], queued: [] });
  await db.query('DELETE FROM recordings');
  await db.query('DELETE FROM broadcasts');
});

async function record() {
  const res = await host.call('POST', `${path}/recordings`);
  assert.equal(res.status, 201);
  const { info, output, options } = fake.started.at(-1)!;
  const report = (status: EgressStatus) =>
    media.applyEgress(egressInfo(output, status, info.egressId));
  return { id: res.body.recording.id as string, info, output, options, report };
}
async function goLive() {
  assert.equal((await host.call('POST', `${path}/live`)).status, 201);
  const { info, output, options } = fake.started.at(-1)!;
  const report = (status: EgressStatus) =>
    media.applyEgress(egressInfo(output, status, info.egressId));
  return { info, output, options, report };
}
const recordingRow = async () =>
  (await db.query('SELECT status, source_key, egress_id FROM recordings')).rows[0];
const broadcastStatus = async () => (await db.query('SELECT status FROM broadcasts')).rows[0].status;
const makeOld = () =>
  db.query(`UPDATE recordings SET created_at = now() - interval '5 minutes'`);
const serverError = (code: string) => new ServerError('x', 'x', 500, code);

test('recording from start to queued conversion', async () => {
  const { id, info, output, options, report } = await record();
  assert.equal(output.filepath, `recordings/${id}/source.mp4`);
  assert.equal(options.layout, 'grid');
  assert.deepEqual(fake.metadata.get(room.id), { live: false, liveStarting: false, recording: true, recordingStarting: true });
  assert.equal((await host.call('POST', `${path}/recordings`)).status, 409);

  await report(EGRESS_ACTIVE);
  assert.deepEqual(fake.metadata.get(room.id), { live: false, liveStarting: false, recording: true, recordingStarting: false });
  const stopped = await host.call('DELETE', `${path}/recordings/current`);
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.recording.id, id);
  assert.deepEqual(fake.stopped, [info.egressId]);

  await report(EGRESS_COMPLETE);
  assert.deepEqual(await recordingRow(), {
    status: 'processing',
    source_key: `recordings/${id}/source.mp4`,
    egress_id: info.egressId,
  });
  assert.deepEqual(fake.queued, [id]);
  assert.deepEqual(fake.metadata.get(room.id), { live: false, liveStarting: false, recording: false, recordingStarting: false });

  const list = (await viewer.call('GET', `${path}/recordings`)).body.recordings;
  assert.deepEqual(Object.keys(list[0]), ['id', 'status', 'createdAt']);
  assert.equal((await host.call('DELETE', `${path}/recordings/current`)).status, 404);
});

test('repeated and late reports change nothing', async () => {
  const { report } = await record();
  await Promise.all([report(EGRESS_COMPLETE), report(EGRESS_COMPLETE), report(EGRESS_COMPLETE)]);
  await report(EGRESS_ACTIVE);
  await report(EGRESS_ENDING);
  assert.equal((await recordingRow()).status, 'processing');
  assert.equal(fake.queued.length, 1);

  for (const final of ['ready', 'failed']) {
    await db.query('UPDATE recordings SET status = $1', [final]); // as the worker does
    await report(EGRESS_COMPLETE);
    await report(EGRESS_ACTIVE);
    assert.equal((await recordingRow()).status, final);
  }
  assert.equal(fake.queued.length, 1);
});

test('a failed or aborted egress fails the recording, and another can start', async () => {
  for (const status of [EGRESS_FAILED, EGRESS_ABORTED]) {
    const { report } = await record();
    await report(status);
    await report(status);
  }
  const { rows } = await db.query('SELECT status FROM recordings');
  assert.deepEqual(rows, [{ status: 'failed' }, { status: 'failed' }]);
  assert.equal(fake.queued.length, 0);
});

test('a report that arrives before egress_id is saved still finds its recording', async () => {
  fake.onStart = async (info) => {
    const { output } = fake.started.at(-1)!;
    await media.applyEgress(egressInfo(output, EGRESS_COMPLETE, info.egressId));
  };
  const { info } = await record();
  const row = await recordingRow();
  assert.equal(row.status, 'processing');
  assert.equal(row.egress_id, info.egressId);
});

test('nobody in the call is 409, even if a recorder is', async () => {
  for (const inCall of [[], ['EG_abc123']]) {
    fake.inCall = inCall;
    assert.equal((await host.call('POST', `${path}/recordings`)).status, 409);
    assert.equal((await host.call('POST', `${path}/live`)).status, 409);
  }
  assert.equal(fake.started.length, 0);
});

test('concurrent starts create one recording', async () => {
  const results = await Promise.all(
    Array.from({ length: 5 }, () => host.call('POST', `${path}/recordings`)),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
  assert.equal(fake.started.length, 1);
});

test('a failed start is reported, and an egress that started anyway is stopped', async () => {
  fake.startError = new Error('secret internal detail');
  const res = await host.call('POST', `${path}/recordings`);
  assert.equal(res.status, 503);
  assert.ok(!res.text.includes('secret'));
  assert.equal((await recordingRow()).status, 'failed');

  const { id } = (await db.query('SELECT id FROM recordings')).rows[0];
  fake.startError = undefined;
  const { output } = await goLive();
  const late = egressInfo(output, EGRESS_ACTIVE, 'EG_late');
  const json = late.toJsonString().replace(/broadcasts\/[^/"]+/g, `recordings/${id}`);
  await media.applyEgress(late.fromJsonString(json));
  assert.deepEqual(fake.stopped, ['EG_late']);
});

test('broadcast from start to end', async () => {
  const { output, options, report } = await goLive();
  assert.match(output.livePlaylistName, /^broadcasts\/[0-9a-f-]{36}\/live\.m3u8$/);
  assert.notEqual(output.playlistName, output.livePlaylistName);
  assert.equal(output.segmentDuration, 4);
  assert.equal(options.encodingOptions.height, 720);
  assert.equal((await viewer.call('GET', path)).body.room.live, true);
  assert.deepEqual(fake.metadata.get(room.id), { live: true, liveStarting: true, recording: false, recordingStarting: false });
  assert.equal((await host.call('POST', `${path}/live`)).status, 409);

  const stopped = await host.call('DELETE', `${path}/live`);
  assert.equal(stopped.body.room.live, false);
  assert.deepEqual(fake.metadata.get(room.id), { live: false, liveStarting: false, recording: false, recordingStarting: false });
  await report(EGRESS_COMPLETE);
  assert.equal(await broadcastStatus(), 'ended');
  assert.equal((await host.call('DELETE', `${path}/live`)).status, 200);
});

test('a broadcast whose egress fails is no longer live', async () => {
  const { report } = await goLive();
  await report(EGRESS_FAILED);
  assert.equal(await broadcastStatus(), 'failed');
});

test('stopping works when the egress has ended or vanished', async () => {
  const first = await record();
  fake.stopError = serverError('failed_precondition');
  fake.listed = [egressInfo(first.output, EGRESS_COMPLETE, first.info.egressId)];
  assert.equal(
    (await host.call('DELETE', `${path}/recordings/current`)).body.recording.status,
    'processing',
  );

  await db.query('DELETE FROM recordings');
  await record();
  fake.stopError = serverError('unavailable');
  assert.equal(
    (await host.call('DELETE', `${path}/recordings/current`)).body.recording.status,
    'failed',
  );
});

test('a stop that times out is accepted, and the result follows', async () => {
  fake.stopError = new DOMException('too slow', 'TimeoutError');
  const { report } = await record();
  const res = await host.call('DELETE', `${path}/recordings/current`);
  assert.equal(res.status, 200);
  assert.equal(res.body.recording.status, 'recording');
  await report(EGRESS_COMPLETE);
  assert.equal((await recordingRow()).status, 'processing');

  await goLive();
  assert.equal((await host.call('DELETE', `${path}/live`)).body.room.live, false);
});

test('the reconciler applies what a lost webhook would have', async () => {
  const { id, output, info } = await record();
  await db.query('UPDATE recordings SET egress_id = NULL'); // as after a crash during the start
  fake.listed = [egressInfo(output, EGRESS_COMPLETE, info.egressId)];
  await media.reconcile();
  const row = await recordingRow();
  assert.equal(row.status, 'processing');
  assert.equal(row.egress_id, info.egressId);
  assert.ok(fake.queued.includes(id));
});

test('the reconciler fails rows whose egress is gone, but not new ones', async () => {
  await record();
  await media.reconcile();
  assert.equal((await recordingRow()).status, 'recording');
  await makeOld();
  await media.reconcile();
  assert.equal((await recordingRow()).status, 'failed');
});

test('the reconciler settles an egress still listed as active after its room closed', async () => {
  const { output, info } = await record();
  await makeOld();
  fake.listed = [egressInfo(output, EGRESS_ACTIVE, info.egressId)];
  await media.reconcile();
  assert.equal((await recordingRow()).status, 'recording');
  fake.openRooms = false;
  fake.stopError = serverError('unavailable');
  await media.reconcile();
  assert.equal((await recordingRow()).status, 'failed');
});

test('a recording that could not be queued is queued by the reconciler', async () => {
  const { id, report } = await record();
  fake.queueError = new Error('redis is down');
  await report(EGRESS_COMPLETE);
  assert.equal((await recordingRow()).status, 'processing');
  fake.queueError = undefined;
  await media.reconcile();
  assert.deepEqual(fake.queued, [id]);
});

async function webhook(body: string, secret = config.LIVEKIT_API_SECRET, signedBody = body) {
  const token = new AccessToken(config.LIVEKIT_API_KEY, secret);
  token.sha256 = createHash('sha256').update(signedBody).digest('base64');
  return fetch(`${app.base}/webhooks/livekit`, {
    method: 'POST',
    headers: { 'content-type': 'application/webhook+json', authorization: await token.toJwt() },
    body,
  });
}

test('webhooks are applied only when correctly signed', async () => {
  const { output, info } = await record();
  const body = JSON.stringify({
    event: 'egress_ended',
    egressInfo: egressInfo(output, EGRESS_COMPLETE, info.egressId).toJson(),
  });

  assert.equal((await webhook(body, 'x'.repeat(32))).status, 401);
  assert.equal((await webhook(body, undefined, `${body} `)).status, 401);
  const unsigned = await fetch(`${app.base}/webhooks/livekit`, { method: 'POST', body });
  assert.equal(unsigned.status, 401);
  assert.equal((await recordingRow()).status, 'recording');

  assert.equal((await webhook(body)).status, 200);
  assert.equal((await recordingRow()).status, 'processing');
});

test('metadata is restored when the room opens again', async () => {
  await goLive();
  fake.metadata.clear();
  const body = JSON.stringify({ event: 'room_started', room: { name: room.id } });
  assert.equal((await webhook(body)).status, 200);
  assert.deepEqual(fake.metadata.get(room.id), { live: true, liveStarting: true, recording: false, recordingStarting: false });
});
