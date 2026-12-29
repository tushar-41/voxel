// Full browser test against the running app: `npm run infra:up`, `npm run dev`, then `npm run test:e2e`.
// Uses installed Chrome with a fake camera and microphone. Leaves its test users and rooms in the database.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const RUN = Date.now().toString(36);
const started = Date.now();
const log = (msg) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${msg}`);

const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL ?? 'chrome',
  headless: process.env.HEADED !== '1',
  args: [
    '--use-fake-device-for-media-stream=fps=10', // five callers and two recorders share one machine
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

const people = [];
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function person(name, path = '/') {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const p = { name, page, context, errors: [] };
  page.on('pageerror', (e) => p.errors.push(e.message));
  people.push(p);
  await page.goto(`${BASE}/signup`);
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Email').fill(`${name.toLowerCase()}-${RUN}@example.test`);
  await page.getByLabel('Password').fill('correct horse battery');
  await button(page, 'Create account').click();
  await button(page, 'Sign out').waitFor();
  if (path !== '/') await page.goto(BASE + path);
  return p;
}

// True once `count` videos matching the selector have a picture and their clocks move.
async function videosPlaying(page, selector, count, timeout = 30_000) {
  await page.waitForFunction(
    ([sel, n]) => {
      const seen = (window.__seen ??= new WeakMap());
      const moving = [...document.querySelectorAll(sel)].filter((v) => {
        const before = seen.get(v);
        if (before === undefined) seen.set(v, v.currentTime);
        return v.videoWidth > 0 && before !== undefined && v.currentTime > before + 0.3;
      });
      return moving.length >= n;
    },
    [selector, count],
    { timeout, polling: 500 },
  );
}

const api = (p, method, path) => p.page.request.fetch(`${BASE}/api${path}`, { method });

try {
  // Rooms and access
  const host = await person('Host');
  await host.page.getByLabel('Room name').fill(`Test room ${RUN}`);
  await button(host.page, 'Create room').click();
  await button(host.page, 'Join call').waitFor();
  const roomId = new URL(host.page.url()).pathname.split('/')[2];
  const { room } = await (await api(host, 'GET', `/rooms/${roomId}`)).json();
  assert.equal(room.role, 'host');
  assert.equal((await api(host, 'POST', `/rooms/${roomId}/live`)).status(), 409, 'cannot go live in an empty room');
  log('host created a room');

  const [viewer, outsider, ...speakers] = await Promise.all([
    person('Viewer', `/join/${room.invites.viewer}`),
    person('Outsider'),
    ...[1, 2, 3, 4].map((n) => person(`Speaker${n}`, n === 1 ? '/' : `/join/${room.invites.speaker}`)),
  ]);
  await speakers[0].page.getByLabel('Invite link or code').fill(`${BASE}/join/${room.invites.speaker}`);
  await button(speakers[0].page, 'Join room').click();
  await button(speakers[0].page, 'Join call').waitFor();
  await outsider.page.getByLabel('Invite link or code').fill('12345');
  await button(outsider.page, 'Join room').click();
  await outsider.page.getByText('A room name does not work here').waitFor();
  for (const [method, path] of [['GET', ''], ['POST', '/token'], ['POST', '/live'], ['GET', '/recordings'], ['GET', '/live/live.m3u8']]) {
    assert.equal((await api(outsider, method, `/rooms/${roomId}${path}`)).status(), 404, `outsider ${method} ${path}`);
  }
  assert.equal((await api(speakers[0], 'POST', `/rooms/${roomId}/recordings`)).status(), 403);
  await viewer.page.waitForURL(`**/rooms/${roomId}/watch`);
  log('outsider and speaker limits hold; viewer reached the watch page');

  // Five-person call
  const callers = [host, ...speakers];
  await Promise.all(callers.map((p) => button(p.page, 'Join call').click()));
  await Promise.all(callers.map((p) => videosPlaying(p.page, '[data-testid=participant-tile] video', 5)));
  log('five people see five moving videos');

  await button(speakers[0].page, 'Mute microphone').click();
  await button(speakers[0].page, 'Unmute microphone').waitFor();
  await button(host.page, 'Chat').click();
  await button(speakers[1].page, 'Chat').click();
  await host.page.getByRole('textbox', { name: 'Message', exact: true }).fill(`hello ${RUN}`);
  await button(host.page, 'Send').click();
  await speakers[1].page.getByText(`hello ${RUN}`).waitFor();
  await button(speakers[2].page, 'Share screen').click();
  await videosPlaying(host.page, '[data-testid=screen-share] video', 1);
  await button(speakers[2].page, 'Stop sharing').click();
  await host.page.getByTestId('screen-share').waitFor({ state: 'detached' });
  log('mute, chat and screen share work');

  // Recording and broadcast at the same time
  await button(host.page, 'Start recording').click();
  await speakers[0].page.getByTestId('recording-indicator').waitFor({ timeout: 60_000 });
  log('recording has started');
  await button(host.page, 'Go live').click();
  await speakers[0].page.getByTestId('live-indicator').waitFor({ timeout: 60_000 });
  const bothSince = Date.now();
  log('broadcast has started');
  assert.equal((await api(host, 'POST', `/rooms/${roomId}/live`)).status(), 409, 'cannot go live twice');
  await videosPlaying(viewer.page, 'video', 1, 60_000);
  log('viewer is watching the live broadcast');
  assert.equal((await api(outsider, 'GET', `/rooms/${roomId}/live/live.m3u8`)).status(), 404);

  await host.page.waitForTimeout(Math.max(0, 10_000 - (Date.now() - bothSince)));
  await button(host.page, 'Stop recording').click();
  await button(host.page, 'End broadcast').click();
  await speakers[0].page.getByTestId('recording-indicator').waitFor({ state: 'detached' });
  await speakers[0].page.getByTestId('live-indicator').waitFor({ state: 'detached' });
  await button(speakers[3].page, 'Leave call').click();
  await host.page.waitForFunction(() => document.querySelectorAll('[data-testid=participant-tile]').length === 4);
  log('recording and broadcast stopped; leaving removes the tile');

  // Playback
  await speakers[3].page.goto(`${BASE}/rooms/${roomId}/recordings`);
  const row = speakers[3].page.locator('[data-testid=recording][data-status=ready]');
  await row.waitFor({ timeout: 120_000 });
  log('recording is ready');
  await row.getByRole('button', { name: 'Play' }).click();
  await videosPlaying(speakers[3].page, 'video', 1);
  const quality = speakers[3].page.getByLabel('Quality');
  const options = await quality.locator('option').allTextContents();
  for (const q of ['720p', '480p']) assert.ok(options.some((o) => o.includes(q)), `${q} in ${options}`);
  await quality.selectOption({ label: options.find((o) => o.includes('480p')) });
  await speakers[3].page.waitForFunction(() => document.querySelector('video').videoHeight === 480);
  const { recordings } = await (await api(host, 'GET', `/rooms/${roomId}/recordings`)).json();
  assert.equal((await api(outsider, 'GET', `/recordings/${recordings[0].id}/hls/master.m3u8`)).status(), 404);
  log('recording plays and switches quality; outsider is blocked');

  for (const p of people) assert.deepEqual(p.errors, [], `${p.name} page errors`);
  log('PASS');
} catch (err) {
  process.exitCode = 1;
  console.error(err);
  if (process.env.SHOTS) {
    await Promise.all(people.map((p) => p.page.screenshot({ path: `${process.env.SHOTS}/${p.name}.png` }).catch(() => {})));
  }
  for (const p of people) if (p.errors.length) console.error(p.name, p.errors);
} finally {
  await browser.close();
}
