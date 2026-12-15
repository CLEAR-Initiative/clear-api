/**
 * REST endpoint for uploading a WhatsApp chat export into the ground
 * staging tier.
 *
 * POST /api/ground/upload  (multipart/form-data)
 *   - `groundSourceId` (text field): the groundSources row this export
 *     belongs to. Uploads are rejected for unknown/inactive sources —
 *     the per-source policy record is the consent gate.
 *   - `chat` (file field): the export's `_chat.txt`.
 *   - `media` (file field, repeatable): the attachment files exported
 *     alongside the chat. Matched to messages by the filename in their
 *     `<attached: …>` refs and stored to S3 under content-hash keys
 *     (`ground/{sourceId}/{sha256}.{ext}`), so re-uploads never create
 *     duplicate S3 objects. Unmatched refs are reported, not fatal — an
 *     export can be ingested text-first and media backfilled later.
 *
 * Callers: platform admin only (session or API key) — the staging tier is
 * private, and `analyst` is a TEAM role now rather than a global one.
 * Response reports created vs
 * skipped counts; re-uploading the same export is idempotent and creates
 * zero duplicates (deterministic externalIds + unique constraint).
 *
 * Order, as in routes/upload.ts: a rate limit per client address, then
 * auth and role from the request headers, and only then multer, so no body
 * byte is read for a caller who may not upload. Each media file's
 * content type is stored only when GROUND_MEDIA_CONTENT_TYPES allows it,
 * else as `application/octet-stream` (see utils/upload-policy.ts).
 */

import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { prisma } from "../lib/prisma.js";
import { resolveRequestAuthOnce } from "../utils/request-auth.js";
import { keyCanWrite, READ_ONLY_KEY_MESSAGE } from "../utils/api-key-scopes.js";
import { preAuthLimit } from "../utils/rate-limit.js";
import { storedGroundContentType } from "../utils/upload-policy.js";
import {
  groundMediaKey,
  ingestWhatsAppExport,
  type UploadedMediaFile,
} from "../services/ground-ingest.js";
import { uploadBufferToS3 } from "../services/s3.js";
import { env } from "../utils/env.js";

const router = Router();

// 50 MB per file — matches /api/upload; source PDFs and videos can be big.
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const MAX_MEDIA_FILES = 200;
// `analyst` is a TEAM role now, not a global one, so ground uploads are
// platform-admin-only (ground triage otherwise flows through the ERM).
const GROUND_UPLOAD_ROLES = new Set(["admin"]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_MEDIA_FILES + 1 },
});

async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { user, keyScopes } = await resolveRequestAuthOnce(req);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (!GROUND_UPLOAD_ROLES.has(user.role ?? "")) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    // A key without the `full` scope cannot write (ADR-0027).
    if (!keyCanWrite(keyScopes)) {
      res.status(403).json({ error: READ_ONLY_KEY_MESSAGE });
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}

function uploadFields(req: Request, res: Response, next: NextFunction): void {
  upload.fields([
    { name: "chat", maxCount: 1 },
    { name: "media", maxCount: MAX_MEDIA_FILES },
  ])(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: "File exceeds the 50 MB limit" });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Upload error" });
      return;
    }
    next();
  });
}

router.post("/", preAuthLimit("ground-upload"), authenticate, uploadFields, async (req, res) => {
  try {
    const groundSourceId = typeof req.body?.groundSourceId === "string" ? req.body.groundSourceId : "";
    if (!groundSourceId) {
      res.status(400).json({ error: "groundSourceId is required" });
      return;
    }

    const source = await prisma.groundSources.findUnique({ where: { id: groundSourceId } });
    if (!source || !source.isActive) {
      res.status(404).json({ error: "Ground source not found or inactive" });
      return;
    }

    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const chatFile = files?.chat?.[0];
    if (!chatFile) {
      res.status(400).json({ error: "A chat export file is required (field \"chat\")" });
      return;
    }

    const mediaFiles: UploadedMediaFile[] = (files?.media ?? []).map((f) => ({
      originalname: f.originalname,
      buffer: f.buffer,
      mimetype: storedGroundContentType(f.mimetype),
    }));

    const { HOTLINE_PSEUDONYM_SECRET } = env;
    if (!HOTLINE_PSEUDONYM_SECRET) {
      console.error(
        "[ground-upload] rejected: HOTLINE_PSEUDONYM_SECRET is not set — " +
          "ingesting would store unkeyed sender refs",
      );
      res.status(503).json({ error: "Ground ingestion is not configured" });
      return;
    }

    const result = await ingestWhatsAppExport({
      db: prisma,
      groundSourceId: source.id,
      groupJid: source.transportId,
      exportText: chatFile.buffer.toString("utf-8"),
      pseudonymSecret: HOTLINE_PSEUDONYM_SECRET,
      mediaFiles,
      storeMedia: (file, groundSourceId) =>
        uploadBufferToS3(
          file.buffer,
          groundMediaKey(groundSourceId, file.originalname, file.buffer),
          file.mimetype,
        ),
    });

    res.json(result);
  } catch (err) {
    console.error("[ground-upload] Failed:", err);
    res.status(500).json({ error: "Upload failed" });
  }
});

export { router as groundUploadRouter };
