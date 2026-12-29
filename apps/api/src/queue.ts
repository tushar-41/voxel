import type { ConnectionOptions } from 'bullmq';
import { config } from './config.js';

export const TRANSCODE_QUEUE = 'transcode';
export type TranscodeJob = { recordingId: string };

export const queueConnection: ConnectionOptions = { url: config.REDIS_URL };
