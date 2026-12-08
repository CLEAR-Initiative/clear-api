/**
 * REST endpoint for uploading files to S3.
 *
 * POST /api/upload  (multipart/form-data, files under the "files" field)
 *
 * Two authenticated callers, distinguished by auth method:
 *   - **Session** (UI user, approved roles only): signal media and documents —
 *     stored under `signals/{uuid}.{ext}`; pre-uploaded keys feed
 *     createManualSignal and crisis attachments.
 *   - **API key** (`Bearer sk_live_…`, role admin/pipeline): the CLEAR pipeline
 *     archiving **source PDFs** — stored under `sources/{sha256}.pdf`, keyed by
 *     content hash so identical re-uploads are idempotent (one S3 object).
 *
 * The caller is checked BEFORE a byte of the body is read, in this order:
 *
 *   1. rate limit per client address (`preAuthLimit`);
 *   2. auth: anonymous → 401; a pending account, or an API key whose role is
 *      not admin/pipeline → 403;
 *   3. rate limit per caller;
 *   4. size: a request without `Content-Length` → 411, over 100 MB → 413;
 *   5. per file, as each one starts: a content type outside the allowlist
 *      (utils/upload-policy.ts) → 415, over 50 MB → 413.
 *
 * Returns { keys: string[] }.
 */

import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { randomUUID, createHash } from "node:crypto";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { env } from "../utils/env.js";
import { resolveRequestAuthOnce, type ResolvedAuth } from "../utils/request-auth.js";
import { keyCanWrite, READ_ONLY_KEY_MESSAGE } from "../utils/api-key-scopes.js";
import { isApprovedRole } from "../utils/auth-guard.js";
import {
  REST_UPLOAD_LIMITS,
  SOURCE_UPLOAD_CONTENT_TYPES,
  UPLOAD_CONTENT_TYPES,
  isAllowedContentType,
  normaliseMimeType,
  safeExtension,
} from "../utils/upload-policy.js";
import { RATE_LIMITS, callerBucket, consume, preAuthLimit, refuseJson } from "../utils/rate-limit.js";

const router = Router();

const UPLOAD_ROLES = new Set(["admin", "pipeline"]);

/** Content-hash archive key for a source PDF. Deterministic in the bytes, so
 * re-uploading identical content overwrites the same key (one S3 object). */
export function sourceKeyForBytes(buffer: Buffer): string {
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  return `sources/${sha256}.pdf`;
}

/** Legacy random key for session-uploaded signal media. */
export function legacyMediaKey(originalname: string): string {
  const ext = safeExtension(originalname);
  return `signals/${randomUUID()}${ext ? `.${ext}` : ""}`;
}

let _s3: S3Client | null = null;
function getS3(): S3Client {
  if (_s3) return _s3;
  _s3 = new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT, forcePathStyle: true } : {}),
    ...(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? { credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } }
      : {}),
  });
  return _s3;
}

/** The caller, as resolved by `authenticate`. */
function uploadAuth(res: Response): ResolvedAuth {
  return res.locals.uploadAuth as ResolvedAuth;
}

/** Steps 2–3: who is calling, may they upload, and are they within their rate. */
async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const auth = await resolveRequestAuthOnce(req);
    if (!auth.user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    // The source-PDF archive path is restricted to the pipeline/admin key;
    // the session path to approved accounts (not `pending`).
    const allowed =
      auth.authMethod === "api-key"
        ? UPLOAD_ROLES.has(auth.user.role ?? "")
        : isApprovedRole(auth.user.role);
    if (!allowed) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    // A key without the `full` scope cannot write (ADR-0027).
    if (!keyCanWrite(auth.keyScopes)) {
      res.status(403).json({ error: READ_ONLY_KEY_MESSAGE });
      return;
    }
    res.locals.uploadAuth = auth;
    const bucket = callerBucket("upload", req, auth, {
      apiKey: RATE_LIMITS.upload.caller,
      user: RATE_LIMITS.upload.caller,
      anonymous: RATE_LIMITS.upload.caller,
      anonymousInternal: RATE_LIMITS.upload.caller,
    });
    if (consume("upload", [bucket], res, refuseJson)) next();
  } catch (err) {
    next(err);
  }
}

/** Step 4: refuse an oversized request from its declared length, unread. */
function checkRequestSize(req: Request, res: Response, next: NextFunction): void {
  const declared = req.headers["content-length"];
  if (declared === undefined) {
    res.status(411).json({ error: "Content-Length is required" });
    return;
  }
  if (Number(declared) > REST_UPLOAD_LIMITS.maxRequestBytes) {
    res.status(413).json({ error: "Upload exceeds the 100 MB request limit" });
    return;
  }
  next();
}

class DisallowedTypeError extends Error {}

const MAX_FILE_MB = REST_UPLOAD_LIMITS.maxFileBytes / (1024 * 1024);

/** Step 5: multer, checking each file's type before reading its bytes. */
function uploadArray(req: Request, res: Response, next: NextFunction): void {
  const allowed =
    uploadAuth(res).authMethod === "api-key" ? SOURCE_UPLOAD_CONTENT_TYPES : UPLOAD_CONTENT_TYPES;
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: REST_UPLOAD_LIMITS.maxFileBytes, files: REST_UPLOAD_LIMITS.maxFiles },
    fileFilter: (_req, file, cb) => {
      if (isAllowedContentType(file.mimetype, allowed)) cb(null, true);
      else cb(new DisallowedTypeError(`File type not allowed: ${normaliseMimeType(file.mimetype) || "unknown"}`));
    },
  });
  upload.array("files", REST_UPLOAD_LIMITS.maxFiles)(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof DisallowedTypeError) {
        res.status(415).json({ error: err.message });
        return;
      }
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: `File exceeds the ${MAX_FILE_MB} MB limit` });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Upload error" });
      return;
    }
    next();
  });
}

router.post("/", preAuthLimit("upload"), authenticate, checkRequestSize, uploadArray, async (req, res) => {
  try {
    const isApiKey = uploadAuth(res).authMethod === "api-key";

    const files = req.files as Express.Multer.File[] | undefined;
    if (!files || files.length === 0) {
      res.status(400).json({ error: "No files uploaded" });
      return;
    }

    const s3 = getS3();
    const keys: string[] = [];

    for (const file of files) {
      const key = isApiKey
        ? sourceKeyForBytes(file.buffer)
        : legacyMediaKey(file.originalname);

      await s3.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: key,
          Body: file.buffer,
          ContentType: normaliseMimeType(file.mimetype),
        }),
      );

      keys.push(key);
    }

    // Return S3 keys (not URLs) — presigned URLs are generated at read time.
    res.json({ keys });
  } catch (err) {
    console.error("[upload] Failed:", err);
    res.status(500).json({ error: "Upload failed" });
  }
});

export { router as uploadRouter };
