/**
 * Handler tests for the source-PDF upload path.
 *
 * The route is mounted on a throwaway Express server and driven over HTTP with
 * `fetch` + `FormData`, so status codes and the returned key scheme are tested
 * exactly as a caller sees them. S3 + the Better Auth session are mocked.
 *
 * DB-FREE: the route's only DB touch is API-key auth (resolveRequestAuth's
 * `prisma.apiKeys.findUnique`). We mock the prisma singleton so a generated key
 * resolves to a canned user by its keyHash — no seeded users/keys, no cleanup.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import type { Server } from "node:http";

// Hoisted so the vi.mock factories can close over them.
const { getSessionMock, s3SendMock, apiKeyRows } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  s3SendMock: vi.fn(),
  // keyHash → the row resolveRequestAuth expects (with the joined user).
  apiKeyRows: new Map<string, unknown>(),
}));

vi.mock("../../src/lib/auth.js", () => ({
  auth: { api: { getSession: getSessionMock } },
}));

vi.mock("@aws-sdk/client-s3", () => ({
  // Real classes — `new S3Client()` / `new PutObjectCommand()` must construct.
  S3Client: class {
    send = s3SendMock;
  },
  PutObjectCommand: class {
    constructor(public input: unknown) {}
  },
}));

vi.mock("../../src/lib/prisma.js", () => ({
  prisma: {
    apiKeys: {
      findUnique: vi.fn(async ({ where }: { where: { keyHash: string } }) => apiKeyRows.get(where.keyHash) ?? null),
      update: vi.fn(async () => ({})), // lastUsedAt fire-and-forget
    },
  },
}));

import express from "express";
import http from "node:http";
import { generateApiKey } from "../../src/utils/api-key.js";
import { uploadRouter, legacyMediaKey } from "../../src/routes/upload.js";
import { limiter, RATE_LIMITS } from "../../src/utils/rate-limit.js";

describe("POST /api/upload — source-PDF archival", () => {
  let server: Server;
  let url: string;
  let pipelineKey: string;
  let viewerKey: string;

  const PDF = Buffer.from("%PDF-1.4 test source document bytes");
  const EXPECTED_KEY = `sources/${createHash("sha256").update(PDF).digest("hex")}.pdf`;

  /** Register a key→user in the mock and return the plaintext key. No DB. */
  function mintUserKey(role: string, scopes: string[] = ["full"]): string {
    const { plaintextKey, prefix, keyHash } = generateApiKey();
    apiKeyRows.set(keyHash, {
      id: `key-${role}`, prefix, keyHash, revokedAt: null, expiresAt: null, scopes,
      user: { id: `user-${role}`, role, isActive: true },
    });
    return plaintextKey;
  }

  async function post(
    bytes: Buffer,
    headers: Record<string, string> = {},
    type = "application/pdf",
    name = "doc.pdf",
  ) {
    const form = new FormData();
    form.append("files", new Blob([bytes], { type }), name);
    return fetch(url, { method: "POST", body: form, headers });
  }

  function signInAs(role: string) {
    getSessionMock.mockResolvedValue({
      user: { id: `sess-${role}`, role, isActive: true },
      session: { id: `sess-${role}` },
    });
  }

  /**
   * Send only the request head (no body) and resolve with the status. The
   * route can answer only if it decides without reading the body; if it
   * tried to read the declared bytes, this would time out instead.
   */
  function headOnly(headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.request(url, { method: "POST", headers }, (res) => {
        resolve(res.statusCode ?? 0);
        res.resume();
        req.destroy();
      });
      req.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") reject(err);
      });
      req.flushHeaders();
    });
  }

  beforeAll(async () => {
    const app = express();
    app.use("/api/upload", uploadRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, resolve);
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    url = `http://127.0.0.1:${port}/api/upload`;

    pipelineKey = mintUserKey("pipeline");
    viewerKey = mintUserKey("viewer");
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    limiter.reset();
    getSessionMock.mockReset();
    getSessionMock.mockResolvedValue(null); // no session by default
    s3SendMock.mockReset();
    s3SendMock.mockResolvedValue({});
  });

  it("rejects an unauthenticated request with 401", async () => {
    const res = await post(PDF);
    expect(res.status).toBe(401);
    expect(s3SendMock).not.toHaveBeenCalled();
  });

  it("refuses a read-only key, even on the pipeline role (ADR-0027)", async () => {
    const readOnlyKey = mintUserKey("pipeline", ["read"]);
    const res = await post(PDF, { Authorization: `Bearer ${readOnlyKey}` });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/read-only/);
    expect(s3SendMock).not.toHaveBeenCalled();
  });

  it("accepts the pipeline API key and returns sources/<sha256>.pdf", async () => {
    const res = await post(PDF, { Authorization: `Bearer ${pipelineKey}` });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { keys: string[] };
    expect(body.keys).toEqual([EXPECTED_KEY]);
    expect(s3SendMock).toHaveBeenCalledTimes(1);
    expect((s3SendMock.mock.calls[0][0] as { input: { Key: string } }).input.Key).toBe(EXPECTED_KEY);
  });

  it("rejects a viewer-role API key with 403", async () => {
    const res = await post(PDF, { Authorization: `Bearer ${viewerKey}` });
    expect(res.status).toBe(403);
    expect(s3SendMock).not.toHaveBeenCalled();
  });

  it("accepts a session caller (legacy media path, signals/ key)", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "sess-admin", role: "admin", isActive: true },
      session: { id: "sess" },
    });
    const res = await post(PDF);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { keys: string[] };
    expect(body.keys[0]).toMatch(/^signals\//);
    expect(body.keys[0]).not.toBe(EXPECTED_KEY);
  });

  it("is idempotent: identical bytes → same key both times", async () => {
    const first = await post(PDF, { Authorization: `Bearer ${pipelineKey}` });
    const second = await post(PDF, { Authorization: `Bearer ${pipelineKey}` });
    const k1 = ((await first.json()) as { keys: string[] }).keys[0];
    const k2 = ((await second.json()) as { keys: string[] }).keys[0];
    expect(k1).toBe(EXPECTED_KEY);
    expect(k2).toBe(EXPECTED_KEY);
  });

  it("derives different keys for different content", async () => {
    const other = Buffer.from("%PDF-1.4 a different document");
    const res = await post(other, { Authorization: `Bearer ${pipelineKey}` });
    const key = ((await res.json()) as { keys: string[] }).keys[0];
    expect(key).toBe(`sources/${createHash("sha256").update(other).digest("hex")}.pdf`);
    expect(key).not.toBe(EXPECTED_KEY);
  });

  // ─── Gates added for the 23 Nov 2026 security review ───────────────────

  it("refuses an anonymous caller from the headers alone, before reading the body", async () => {
    const status = await headOnly({
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(40 * 1024 * 1024),
    });
    expect(status).toBe(401);
    expect(s3SendMock).not.toHaveBeenCalled();
  });

  it("refuses a pending session with 403, before reading the body", async () => {
    signInAs("pending");
    const status = await headOnly({
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(40 * 1024 * 1024),
    });
    expect(status).toBe(403);
    expect(s3SendMock).not.toHaveBeenCalled();
  });

  it("refuses a request over 100 MB from its Content-Length, unread", async () => {
    signInAs("member");
    const status = await headOnly({
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(101 * 1024 * 1024),
    });
    expect(status).toBe(413);
  });

  it("refuses a request without a Content-Length with 411", async () => {
    signInAs("member");
    const status = await headOnly({
      "Content-Type": "multipart/form-data; boundary=x",
      "Transfer-Encoding": "chunked",
    });
    expect(status).toBe(411);
  });

  it.each(["text/html", "image/svg+xml", "application/javascript", "application/octet-stream"])(
    "refuses a session upload of %s with 415",
    async (type) => {
      signInAs("member");
      const res = await post(Buffer.from("<script>alert(1)</script>"), {}, type, "x.html");
      expect(res.status).toBe(415);
      expect(s3SendMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["image/jpeg", "photo.jpg"],
    ["video/mp4", "clip.mp4"],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "report.docx"],
    ["text/csv", "figures.csv"],
  ])("accepts a member session upload of %s", async (type, name) => {
    signInAs("member");
    const res = await post(Buffer.from("bytes"), {}, type, name);
    expect(res.status).toBe(200);
    const input = (s3SendMock.mock.calls[0][0] as { input: { ContentType: string; Key: string } }).input;
    expect(input.ContentType).toBe(type);
    expect(input.Key).toMatch(new RegExp(`^signals/[0-9a-f-]+\\.${name.split(".")[1]}$`));
  });

  it("refuses a non-PDF on the API-key (source archive) path with 415", async () => {
    const res = await post(Buffer.from("png"), { Authorization: `Bearer ${pipelineKey}` }, "image/png", "x.png");
    expect(res.status).toBe(415);
    expect(s3SendMock).not.toHaveBeenCalled();
  });

  it("keeps only a plain extension on the key", () => {
    expect(legacyMediaKey("evil.html/../x")).toMatch(/^signals\/[0-9a-f-]+$/);
    expect(legacyMediaKey("photo.JPG")).toMatch(/^signals\/[0-9a-f-]+\.jpg$/);
    expect(legacyMediaKey("noext")).toMatch(/^signals\/[0-9a-f-]+$/);
  });

  it(`rate-limits one caller to ${RATE_LIMITS.upload.caller} requests a minute`, async () => {
    for (let i = 0; i < RATE_LIMITS.upload.caller; i++) {
      const ok = await post(PDF, { Authorization: `Bearer ${pipelineKey}` });
      expect(ok.status).toBe(200);
    }
    const limited = await post(PDF, { Authorization: `Bearer ${pipelineKey}` });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another caller has its own budget.
    signInAs("member");
    expect((await post(PDF)).status).toBe(200);
  });
});
