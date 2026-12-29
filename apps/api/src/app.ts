import express, { type Router } from 'express';
import { errorHandler, notFound } from './http.js';

export type Checks = Record<string, () => Promise<unknown>>;

const CHECK_TIMEOUT_MS = 3000;

async function passes(check: () => Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([check(), timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function createApp(checks: Checks, api?: Router) {
  const app = express();
  app.disable('x-powered-by');
  // Rate limits need the client's address, which a proxy on this machine passes along.
  app.set('trust proxy', 'loopback');

  app.get('/health', async (_req, res) => {
    const services = Object.fromEntries(
      await Promise.all(
        Object.entries(checks).map(
          async ([name, check]) => [name, await passes(check)] as const,
        ),
      ),
    );
    const ok = Object.values(services).every(Boolean);
    res.status(ok ? 200 : 503).json({ ok, services });
  });

  if (api) app.use(api);
  app.use(notFound, errorHandler);
  return app;
}
