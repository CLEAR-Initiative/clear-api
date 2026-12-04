/**
 * S3 service for signal media files.
 *
 * Stores S3 keys (not URLs) in the database.
 * Generates presigned GET URLs at runtime when serving media.
 */

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import { env } from "../utils/env.js";
import { normaliseMimeType, safeExtension } from "../utils/upload-policy.js";

const PRESIGNED_URL_EXPIRY = 3600; // 1 hour

let _client: S3Client | null = null;

function getClient(): S3Client {
  if (_client) return _client;

  _client = new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT, forcePathStyle: true } : {}),
    ...(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? {
          credentials: {
            accessKeyId: env.S3_ACCESS_KEY_ID,
            secretAccessKey: env.S3_SECRET_ACCESS_KEY,
          },
        }
      : {}),
  });

  return _client;
}

/**
 * Upload a file stream to S3. Returns the S3 key (NOT a URL).
 */
export async function uploadFileToS3(
  stream: NodeJS.ReadableStream,
  filename: string,
  mimetype: string,
): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Buffer));
  }
  const buffer = Buffer.concat(chunks);

  const ext = safeExtension(filename);
  const key = `signals/${randomUUID()}${ext ? `.${ext}` : ""}`;

  await getClient().send(
    new PutObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
      Body: buffer,
      ContentType: normaliseMimeType(mimetype),
    }),
  );

  return key;
}

/**
 * Upload a buffer to S3 under an explicit key. Used by the ground-intel
 * export ingest, whose keys are content-hashed for idempotency (same
 * bytes → same key → re-upload overwrites one object, never duplicates).
 */
export async function uploadBufferToS3(
  buffer: Buffer,
  key: string,
  mimetype: string,
): Promise<string> {
  await getClient().send(
    new PutObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
      Body: buffer,
      ContentType: mimetype,
    }),
  );
  return key;
}

/**
 * Does an object already exist under this key? Used by content-hash key
 * schemes (same bytes → same key) to skip redundant PUTs and report
 * dedupe status to callers.
 */
export async function s3ObjectExists(key: string): Promise<boolean> {
  try {
    await getClient().send(
      new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: key }),
    );
    return true;
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err !== null &&
      (("name" in err && (err as { name?: string }).name === "NotFound") ||
        ("$metadata" in err &&
          (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404))
    ) {
      return false;
    }
    throw err;
  }
}

/**
 * Generate a presigned GET URL for an S3 key.
 * URLs expire after 1 hour.
 */
export async function getPresignedUrl(key: string): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: key,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return getSignedUrl(getClient() as any, command, { expiresIn: PRESIGNED_URL_EXPIRY });
}

/**
 * Generate presigned GET URLs for multiple S3 keys.
 */
export async function getPresignedUrls(keys: string[]): Promise<string[]> {
  return Promise.all(keys.map(getPresignedUrl));
}
