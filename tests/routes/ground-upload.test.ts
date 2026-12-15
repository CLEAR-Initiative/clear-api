/**
 * Handler tests for the WhatsApp export upload route: auth and role are
 * checked before any body byte is read, and each media file is handed to
 * the ingest under a safe content type.
 *
 * Fully hermetic: `resolveRequestAuthOnce`, the Prisma client module, S3 and
 * the export ingest are vi.mock()ed. Fixtures synthetic.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { request as httpRequest, type Server } from "node:http";

const { resolveRequestAuthMock, ingestMock, prismaStub, envStub } = vi.hoisted(() => ({
  envStub: {} as Record<string, string | undefined>,
  resolveRequestAuthMock: vi.fn(),
  ingestMock: vi.fn(async () => ({ created: 0, skipped: 0 })),
  prismaStub: {
    groundSources: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === "gs_active" ? { id: "gs_active", transportId: "111@g.us", isActive: true } : null,
    },
  },
}));

vi.mock("../../src/utils/request-auth.js", () => ({
  resolveRequestAuth: resolveRequestAuthMock,
  resolveRequestAuthOnce: (req: { headers: unknown }) => resolveRequestAuthMock(req.headers),
}));
vi.mock("../../src/lib/prisma.js", () => ({ prisma: prismaStub }));
vi.mock("../../src/utils/env.js", () => ({ env: envStub }));
vi.mock("../../src/services/s3.js", () => ({ uploadBufferToS3: vi.fn(async (_b: Buffer, key: string) => key) }));
vi.mock("../../src/services/ground-ingest.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/ground-ingest.js")>()),
  ingestWhatsAppExport: ingestMock,
}));

import express from "express";
import { groundUploadRouter } from "../../src/routes/ground-upload.js";

function asAdmin() {
  resolveRequestAuthMock.mockResolvedValue({ user: { id: "a1", role: "admin" }, session: null, authMethod: "session" });
}

describe("POST /api/ground/upload", () => {
  let server: Server;
  let url: string;

  /** POST that declares a 500 MB multipart body, sends 1 KB of it and never
   *  finishes. A route that reads the body first never answers. */
  function postWithoutBody(): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(url, {
        method: "POST",
        headers: {
          "content-type": "multipart/form-data; boundary=x",
          "content-length": String(500 * 1024 * 1024),
        },
      });
      req.on("response", (res) => {
        resolve(res.statusCode ?? 0);
        req.destroy();
      });
      req.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") reject(err);
      });
      req.write(`--x\r\nContent-Disposition: form-data; name="media"; filename="a.jpg"\r\n\r\n${"a".repeat(1024)}`);
    });
  }

  beforeAll(async () => {
    const app = express();
    app.use("/api/ground/upload", groundUploadRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, resolve);
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    url = `http://127.0.0.1:${port}/api/ground/upload`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    envStub.HOTLINE_PSEUDONYM_SECRET = "test-secret-at-least-16-chars";
    resolveRequestAuthMock.mockReset();
    ingestMock.mockClear();
  });

  it("401s an unauthenticated caller before reading the body", async () => {
    resolveRequestAuthMock.mockResolvedValue({ user: null, session: null, authMethod: null });
    expect(await postWithoutBody()).toBe(401);
    expect(ingestMock).not.toHaveBeenCalled();
  });

  it("403s a caller who is not a platform admin before reading the body", async () => {
    resolveRequestAuthMock.mockResolvedValue({ user: { id: "u1", role: "user" }, session: null, authMethod: "session" });
    expect(await postWithoutBody()).toBe(403);
    expect(ingestMock).not.toHaveBeenCalled();
  });

  it("hands each media file to the ingest under a safe content type", async () => {
    asAdmin();
    const form = new FormData();
    form.append("groundSourceId", "gs_active");
    form.append("chat", new Blob(["01/01/2026, 10:00 - A: hi"], { type: "text/plain" }), "_chat.txt");
    form.append("media", new Blob(["jpeg"], { type: "image/jpeg" }), "IMG-1.jpg");
    form.append("media", new Blob(["voice"], { type: "audio/ogg; codecs=opus" }), "PTT-1.opus");
    form.append("media", new Blob(["<script>"], { type: "text/html" }), "page.html");
    const res = await fetch(url, { method: "POST", body: form });
    expect(res.status).toBe(200);
    const { mediaFiles } = (ingestMock.mock.calls[0] as unknown as [{ mediaFiles: Array<{ originalname: string; mimetype: string }> }])[0];
    expect(mediaFiles.map((f) => [f.originalname, f.mimetype])).toEqual([
      ["IMG-1.jpg", "image/jpeg"],
      ["PTT-1.opus", "audio/ogg"],
      ["page.html", "application/octet-stream"],
    ]);
  });
});
