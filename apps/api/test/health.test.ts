import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp, type Checks } from '../src/app.js';

async function getHealth(checks: Checks) {
  const server = createApp(checks).listen(0);
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

test('health is 200 when every service responds', async () => {
  const { status, body } = await getHealth({ a: async () => 1, b: async () => 2 });
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true, services: { a: true, b: true } });
});

test('health is 503 and names the service that is down', async () => {
  const { status, body } = await getHealth({
    a: async () => 1,
    b: async () => {
      throw new Error('down');
    },
  });
  assert.equal(status, 503);
  assert.deepEqual(body, { ok: false, services: { a: true, b: false } });
});

test('health reports a service that never answers as down', async () => {
  const { status, body } = await getHealth({ slow: () => new Promise(() => {}) });
  assert.equal(status, 503);
  assert.deepEqual(body, { ok: false, services: { slow: false } });
});
