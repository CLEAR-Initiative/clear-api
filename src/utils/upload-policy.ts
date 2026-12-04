/**
 * What a caller may upload to S3: content types and sizes.
 *
 * The content type a client sends is stored on the S3 object and comes back
 * on every presigned GET. If any type were allowed, a caller could store
 * `text/html` or `image/svg+xml` and get a working script page on the bucket's
 * origin. So only the types clear-mvp's upload pickers produce are allowed:
 *
 *   - signal media (Observe page, `accept="image/*,video/*"`): phone photos
 *     and videos;
 *   - signal and crisis documents (`.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt`,
 *     plus slides, which crisis documents also take);
 *   - source PDFs from the pipeline's API key.
 *
 * SVG is an image, but it can carry script, so it is not allowed.
 */

/** Types a person may upload (session callers of `/api/upload`, and GraphQL
 *  `createManualSignal(media:)`). */
export const UPLOAD_CONTENT_TYPES: ReadonlySet<string> = new Set([
  // Images
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/heic",
  "image/heif",
  // Video (phones record mp4 / mov / 3gp; browsers record webm)
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/3gpp",
  // Documents
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/csv",
  "text/plain",
]);

/** Types the API-key path (the pipeline archiving source PDFs) may upload. */
export const SOURCE_UPLOAD_CONTENT_TYPES: ReadonlySet<string> = new Set(["application/pdf"]);

/**
 * Types stored as sent for ground-tier media (`/api/ground/upload`,
 * `/api/ground/media`): what a person may upload, plus the audio types
 * WhatsApp voice notes and forwarded audio arrive as.
 *
 * Ground media is consented field data, so a file of another type is not
 * refused: it is stored as `application/octet-stream` (see
 * `storedGroundContentType`), which a browser downloads and never renders.
 */
export const GROUND_MEDIA_CONTENT_TYPES: ReadonlySet<string> = new Set([
  ...UPLOAD_CONTENT_TYPES,
  "audio/ogg",
  "audio/opus",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/amr",
  "audio/webm",
]);

/** The ContentType to store a ground media file under: its normalised type
 *  when allowed, else `application/octet-stream`. */
export function storedGroundContentType(mimetype: string | null | undefined): string {
  return isAllowedContentType(mimetype, GROUND_MEDIA_CONTENT_TYPES)
    ? normaliseMimeType(mimetype)
    : "application/octet-stream";
}

/** Normalise a client-sent MIME type: lowercase, parameters dropped
 *  (`text/plain; charset=utf-8` → `text/plain`). */
export function normaliseMimeType(mimetype: string | null | undefined): string {
  return (mimetype ?? "").split(";")[0]!.trim().toLowerCase();
}

/** True when `mimetype` (after normalising) is in `allowed`. */
export function isAllowedContentType(
  mimetype: string | null | undefined,
  allowed: ReadonlySet<string> = UPLOAD_CONTENT_TYPES,
): boolean {
  return allowed.has(normaliseMimeType(mimetype));
}

/**
 * The file extension to put on an S3 key, from the client's file name: 1–10
 * lowercase letters or digits, or "" when the name has none that fits. Keeps
 * path separators and odd bytes out of keys.
 */
export function safeExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "";
  const ext = filename.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}

const MB = 1024 * 1024;

/**
 * `/api/upload` limits.
 *
 * Per file, 50 MB: phone videos from the Observe page reach tens of MB, and
 * source PDFs from the pipeline sometimes pass 20 MB (#40). Unchanged.
 *
 * Per request, 10 files and 100 MB in all. clear-mvp sends one request per
 * form, with the files the person picked. 100 MB is two maximum-size videos;
 * a request that declares more is refused from its Content-Length before any
 * byte is read.
 */
export const REST_UPLOAD_LIMITS = {
  maxFileBytes: 50 * MB,
  maxFiles: 10,
  maxRequestBytes: 100 * MB,
} as const;

/**
 * GraphQL multipart limits (graphql-upload). The only clear-mvp caller is
 * `uploadKnowledgebaseDocument`, one PDF per request
 * (`src/app/api/analysis/evidence/route.ts`); `createManualSignal(media:)`
 * also takes files, but clear-mvp sends media through `/api/upload` instead.
 * 20 MB per file is unchanged; 10 files → 5.
 */
export const GRAPHQL_UPLOAD_LIMITS = {
  maxFileBytes: 20 * MB,
  maxFiles: 5,
} as const;

/**
 * JSON body limits on `/graphql`, chosen by caller once the caller is known.
 * Was 50 MB for everyone.
 *
 *   - anonymous: 100 KB. Enough for any query document (the largest client
 *     query, clear-mvp's 500-alias `MyTaskEvents`, is about 26 KB); an
 *     anonymous caller can only reach sign-in-free fields.
 *   - signed in, or an API key: 25 MB. The largest body is clear-pipeline's
 *     `upsertKnowledgebaseChunks`, one request per report: at its cap of 500
 *     chunks (embedding + chunk text each) it is about 11–17 MB. Everything
 *     else the pipeline sends is under about 1 MB.
 */
export const GRAPHQL_JSON_LIMITS = {
  anonymous: "100kb",
  authenticated: "25mb",
} as const;
