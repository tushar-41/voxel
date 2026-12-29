import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';

/** An error whose message is safe to show to the user. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const uuid = z.uuid();

/** Trimmed text for display. Control characters are refused; Postgres cannot store NUL. */
export const text = (label: string, max: number) =>
  z
    .string(`${label} is required`)
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} can be at most ${max} characters`)
    .regex(/^\P{Cc}*$/u, `${label} contains characters that are not allowed`);

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    throw new HttpError(400, result.error.issues[0]?.message ?? 'Invalid request');
  }
  return result.data;
}

/** CSRF defence on top of the SameSite cookie: only our own pages may change state. */
export const sameOriginOnly: RequestHandler = (req, _res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const site = req.get('sec-fetch-site');
  const origin = req.get('origin');
  // The proxy in front of the API must pass the browser's Host header through, as Vite does.
  const foreign =
    site === 'cross-site' ||
    site === 'same-site' ||
    (origin !== undefined && origin.replace(/^https?:\/\//, '') !== req.get('host'));
  next(foreign ? new HttpError(403, 'Request from another site refused') : undefined);
};

export const notFound: RequestHandler = () => {
  throw new HttpError(404, 'Not found');
};

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  // Errors the client caused, from Express (malformed URL) or its body parsers. Other
  // libraries also put a status on their errors, which says nothing about this request.
  const byClient = err instanceof URIError || (err instanceof Error && 'expose' in err);
  const status = byClient && 'status' in err ? Number(err.status) : 500;
  if (status >= 500) {
    console.error(`${req.method} ${req.path}:`, err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
    return;
  }
  res.status(status).json({ error: 'Invalid request' });
};
