import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from './config.js';

const s3 = new S3Client({
  region: config.S3_REGION,
  endpoint: config.S3_ENDPOINT,
  forcePathStyle: config.S3_ENDPOINT !== undefined,
  credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY },
});

export type StoredObject = { body: Readable; size: number | undefined };

/** Returns null when the key does not exist. */
export async function getObject(key: string): Promise<StoredObject | null> {
  try {
    const out = await s3.send(new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: key }));
    return { body: out.Body as Readable, size: out.ContentLength };
  } catch (err) {
    if (err instanceof NoSuchKey) return null;
    throw err;
  }
}

export async function putFile(key: string, path: string, size: number, contentType: string) {
  await s3.send(
    new PutObjectCommand({
      Bucket: config.S3_BUCKET,
      Key: key,
      Body: createReadStream(path),
      ContentLength: size,
      ContentType: contentType,
    }),
  );
}

// Object layout. Egress and the worker write these keys; the API reads them.
export const keys = {
  recordingSource: (recordingId: string) => `recordings/${recordingId}/source.mp4`,
  recordingHls: (recordingId: string, file: string) => `recordings/${recordingId}/hls/${file}`,
  broadcast: (broadcastId: string, file: string) => `broadcasts/${broadcastId}/${file}`,
};
