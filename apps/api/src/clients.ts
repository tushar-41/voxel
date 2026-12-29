import { Redis } from 'ioredis';
import { EgressClient, RoomServiceClient } from 'livekit-server-sdk';
import pg from 'pg';
import { config } from './config.js';

export const db = new pg.Pool({
  connectionString: config.DATABASE_URL,
  connectionTimeoutMillis: 3000,
});
db.on('error', (err) => console.error('postgres:', err.message));

export const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
redis.on('error', (err: Error) => console.error('redis:', err.message));

export const livekitRooms = new RoomServiceClient(
  config.LIVEKIT_URL,
  config.LIVEKIT_API_KEY,
  config.LIVEKIT_API_SECRET,
);

export const livekitEgress = new EgressClient(
  config.LIVEKIT_URL,
  config.LIVEKIT_API_KEY,
  config.LIVEKIT_API_SECRET,
);
