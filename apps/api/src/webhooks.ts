import express, { Router } from 'express';
import { WebhookReceiver } from 'livekit-server-sdk';
import { config } from './config.js';
import { HttpError } from './http.js';
import type { Media } from './media.js';

export function webhookRoutes(media: Media) {
  const router = Router();
  const receiver = new WebhookReceiver(config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET);

  // The signature covers the exact bytes, so the body must not be parsed first.
  const rawBody = express.raw({ type: () => true, limit: '1mb' });
  router.post('/webhooks/livekit', rawBody, async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const event = await receiver.receive(body, req.get('authorization')).catch(() => {
      throw new HttpError(401, 'Invalid signature');
    });

    if (event.egressInfo) await media.applyEgress(event.egressInfo);
    // LiveKit forgets metadata when a room closes, which can happen while it is still recorded.
    if (event.event === 'room_started' && event.room) await media.syncMetadata(event.room.name);
    res.json({ ok: true });
  });

  return router;
}
