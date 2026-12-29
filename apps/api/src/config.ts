import { z } from 'zod';

const schema = z.object({
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  LIVEKIT_URL: z.string().min(1),
  LIVEKIT_API_KEY: z.string().min(1),
  LIVEKIT_API_SECRET: z.string().min(32),
  LIVEKIT_PUBLIC_URL: z.string().min(1),
  S3_ENDPOINT: z.string().min(1).optional(), // unset for real AWS S3
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  RECORDING_QUALITY: z.enum(['720p', '1080p']).default('1080p'),
  COOKIE_SECURE: z.stringbool().default(false), // true behind HTTPS
});

// Throws at startup and names the variable when one is missing or invalid.
export const config = schema.parse(process.env);
