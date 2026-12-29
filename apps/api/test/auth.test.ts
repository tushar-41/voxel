import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './harness.js';

const app = await setup();

test('sign up, use the session, log out', async () => {
  const user = await app.signup('Ada');
  const me = await user.call('GET', '/auth/me');
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, { user: { id: user.id, email: user.email, displayName: 'Ada' } });

  assert.equal((await user.call('POST', '/auth/logout')).status, 204);
  assert.equal((await user.call('GET', '/auth/me')).status, 401);
});

test('the session cookie is httpOnly and neither it nor the password is stored', async () => {
  const user = await app.signup();
  const login = await app.call(undefined, 'POST', '/auth/login', {
    email: user.email.toUpperCase(),
    password: 'correct horse',
  });
  assert.equal(login.status, 200);
  assert.deepEqual(Object.keys(login.body.user), ['id', 'email', 'displayName']);
  const cookie = login.headers.get('set-cookie')!;
  assert.match(cookie, /^voxel_session=[\w-]{43};.*HttpOnly;.*SameSite=Lax/);

  const token = cookie.split(/[=;]/)[1]!;
  const { rows } = await app.db.query(
    `SELECT encode(s.token_hash, 'hex') AS hash, encode(s.token_hash, 'escape') AS raw, u.password_hash
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.id = $1`,
    [user.id],
  );
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.hash.length, 64);
    assert.ok(!row.raw.includes(token));
    assert.ok(!row.password_hash.includes('correct horse'));
  }
});

test('an expired session is refused', async () => {
  const user = await app.signup();
  await app.db.query('UPDATE sessions SET expires_at = now() WHERE user_id = $1', [user.id]);
  assert.equal((await user.call('GET', '/auth/me')).status, 401);
});

test('signup refuses a taken email in any case, and bad input', async () => {
  const user = await app.signup();
  const valid = { email: user.email, password: 'correct horse', displayName: 'X' };
  const post = (body: unknown) => app.call(undefined, 'POST', '/auth/signup', body);
  assert.equal((await post({ ...valid, email: user.email.toUpperCase() })).status, 409);

  const fresh = { ...valid, email: 'fresh@example.com' };
  for (const bad of [
    { password: 'short' },
    { password: 'x'.repeat(201) },
    { email: 'nope' },
    { displayName: '  ' },
    { displayName: 'x'.repeat(61) },
    { displayName: 'a\u0000b' },
    { displayName: undefined },
  ]) {
    const res = await post({ ...fresh, ...bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal(typeof res.body.error, 'string');
  }
});

test('signing in says the same for a wrong password and an unknown email', async () => {
  const user = await app.signup();
  const login = (email: string) =>
    app.call(undefined, 'POST', '/auth/login', { email, password: 'wrong password' });
  const wrong = await login(user.email);
  const unknown = await login('nobody@example.com');
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
});

test('requests from another site cannot change anything', async () => {
  const user = await app.signup();
  const create = (headers: Record<string, string>) =>
    user.call('POST', '/rooms', { name: 'x' }, headers);
  assert.equal((await create({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await create({ origin: 'null' })).status, 403);
  assert.equal((await create({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await create({ origin: app.base })).status, 201);
});

test('errors do not leak details', async () => {
  const user = await app.signup();
  const malformed = await fetch(`${app.base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{oops',
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'Invalid request' });
  assert.equal((await user.call('GET', '/rooms/%E0%A4%A')).status, 400);
  assert.equal((await user.call('GET', '/nope')).status, 404);
});

test('repeated failed sign-ins are rate limited', async () => {
  const statuses = await Promise.all(
    Array.from({ length: 25 }, async () => {
      const body = { email: 'nobody@example.com', password: 'wrong password' };
      return (await app.call(undefined, 'POST', '/auth/login', body)).status;
    }),
  );
  assert.ok(statuses.includes(429));
});
