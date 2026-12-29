import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Pool } from 'pg';
import { z } from 'zod';
import { config } from './config.js';
import { HttpError, parseBody, text } from './http.js';

export type User = { id: string; email: string; displayName: string };

const COOKIE = 'voxel_session';
const SESSION_DAYS = 7;
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: config.COOKIE_SECURE,
  path: '/',
} as const;

const SCRYPT: ScryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`;
}

async function verifyPassword(password: string, stored: string) {
  const [salt = '', hash = ''] = stored.split(':');
  return timingSafeEqual(
    await derive(password, Buffer.from(salt, 'hex')),
    Buffer.from(hash, 'hex'),
  );
}

// Compared against when the email is unknown, so that takes as long as a wrong password.
const NO_USER_HASH = `${'0'.repeat(32)}:${'0'.repeat(64)}`;

const sha256 = (value: string) => createHash('sha256').update(value).digest();

const email = z
  .string('Email is required')
  .trim()
  .max(254, 'Email is too long')
  .pipe(z.email('Enter a valid email address'));
const signupBody = z.object({
  email,
  password: z
    .string('Password is required')
    .min(8, 'Password must be at least 8 characters')
    .max(200, 'Password can be at most 200 characters'),
  displayName: text('Display name', 60),
});
const loginBody = z.object({
  email,
  password: z.string('Password is required').max(200, 'Wrong email or password'),
});

const limiter = (limit: number, skipSuccessfulRequests: boolean) =>
  rateLimit({
    windowMs: 15 * 60_000,
    limit,
    skipSuccessfulRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Try again in a few minutes.' },
  });

/** Loads the signed-in user into res.locals, or answers 401. */
export function requireUser(db: Pool): RequestHandler {
  return async (req, res, next) => {
    const token: unknown = req.cookies[COOKIE];
    const { rows } =
      typeof token === 'string'
        ? await db.query<User>(
            `SELECT u.id, u.email, u.display_name AS "displayName"
             FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND s.expires_at > now()`,
            [sha256(token)],
          )
        : { rows: [] };
    if (!rows[0]) throw new HttpError(401, 'Sign in to continue');
    res.locals.user = rows[0];
    next();
  };
}

export const currentUser = (res: Response) => res.locals.user as User;

export function authRoutes(db: Pool) {
  const router = Router();

  async function startSession(res: Response, userId: string) {
    const token = randomBytes(32).toString('base64url');
    await db.query('DELETE FROM sessions WHERE expires_at < now()');
    await db.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, now() + make_interval(days => $3))`,
      [sha256(token), userId, SESSION_DAYS],
    );
    res.cookie(COOKIE, token, { ...cookieOptions, maxAge: SESSION_DAYS * 86_400_000 });
  }

  router.post('/auth/signup', limiter(50, false), async (req, res) => {
    const body = parseBody(signupBody, req.body);
    const { rows } = await db.query<User>(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3)
       ON CONFLICT (lower(email)) DO NOTHING
       RETURNING id, email, display_name AS "displayName"`,
      [body.email, await hashPassword(body.password), body.displayName],
    );
    const user = rows[0];
    if (!user) throw new HttpError(409, 'An account with this email already exists');
    await startSession(res, user.id);
    res.status(201).json({ user });
  });

  router.post('/auth/login', limiter(20, true), async (req, res) => {
    const body = parseBody(loginBody, req.body);
    const { rows } = await db.query<User & { password_hash: string }>(
      `SELECT id, email, display_name AS "displayName", password_hash
       FROM users WHERE lower(email) = lower($1)`,
      [body.email],
    );
    const found = rows[0];
    const matches = await verifyPassword(body.password, found?.password_hash ?? NO_USER_HASH);
    if (!found || !matches) throw new HttpError(401, 'Wrong email or password');
    await startSession(res, found.id);
    const { password_hash: _, ...user } = found;
    res.json({ user });
  });

  router.post('/auth/logout', requireUser(db), async (req, res) => {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(req.cookies[COOKIE])]);
    res.clearCookie(COOKIE, cookieOptions).status(204).end();
  });

  router.get('/auth/me', requireUser(db), (_req, res) => {
    res.json({ user: currentUser(res) });
  });

  return router;
}
