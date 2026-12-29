import cookieParser from 'cookie-parser';
import express, { Router } from 'express';
import { authRoutes, requireUser } from './auth.js';
import type { Deps } from './deps.js';
import { hlsRoutes } from './hls.js';
import { sameOriginOnly } from './http.js';
import type { Media } from './media.js';
import { roomRoutes } from './rooms.js';
import { webhookRoutes } from './webhooks.js';

/** Every route except /health. */
export function createApi(deps: Deps, media: Media) {
  const api = Router();
  api.use(webhookRoutes(media)); // signed instead of using a cookie, and needs the raw body
  api.use(sameOriginOnly, cookieParser(), express.json({ limit: '20kb' }));
  api.use(authRoutes(deps.db));
  api.use(requireUser(deps.db));
  api.use(roomRoutes(deps.db, media));
  api.use(hlsRoutes(deps));
  return api;
}
