/**
 * The checks ahead of Apollo on `/graphql` (src/routes/graphql-gates.ts).
 *
 * The gates are mounted on a throwaway Express app in front of a stub that
 * reports what reached it, and driven over HTTP. Better Auth and Prisma are
 * mocked as in tests/routes/upload.test.ts, so it is DB-free.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import http, { type Server } from "node:http";

const { getSessionMock, findApiKeyMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  findApiKeyMock: vi.fn(async (): Promise<unknown> => null),
}));

vi.mock("../../src/lib/auth.js", () => ({
  auth: { api: { getSession: getSessionMock } },
}));

vi.mock("../../src/lib/prisma.js", () => ({
  prisma: {
    apiKeys: { findUnique: findApiKeyMock, update: vi.fn(async () => ({})) },
  },
}));

import express from "express";
import { graphqlGates } from "../../src/routes/graphql-gates.js";
import { TRUST_PROXY } from "../../src/utils/client-ip.js";
import { RATE_LIMITS, limiter } from "../../src/utils/rate-limit.js";
import { resolveRequestAuthOnce } from "../../src/utils/request-auth.js";

describe("/graphql gates", () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    const app = express();
    app.set("trust proxy", TRUST_PROXY);
    app.use("/graphql", ...graphqlGates(), async (req, res) => {
      // What Apollo would see. Also re-resolves auth the way createContext does.
      await resolveRequestAuthOnce(req);
      const body = req.body as { query?: string; variables?: Record<string, unknown> } | undefined;
      res.json({ reached: true, queryLength: body?.query?.length ?? 0, hasVariables: !!body?.variables });
    });
    await new Promise<void>((resolve) => {
      server = app.listen(0, resolve);
    });
    const addr = server.address();
    url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/graphql`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    limiter.reset();
    getSessionMock.mockReset();
    getSessionMock.mockResolvedValue(null);
  });

  function signInAs(role: string) {
    getSessionMock.mockResolvedValue({
      user: { id: `sess-${role}`, role, isActive: true },
      session: { id: `sess-${role}` },
    });
  }

  const postJson = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  function multipart(fileCount = 1, headers: Record<string, string> = {}) {
    const form = new FormData();
    const map: Record<string, string[]> = {};
    for (let i = 0; i < fileCount; i++) map[String(i)] = [`variables.files.${i}`];
    form.append(
      "operations",
      JSON.stringify({ query: "mutation ($files: [Upload!]!) { x(files: $files) }", variables: { files: [] } }),
    );
    form.append("map", JSON.stringify(map));
    for (let i = 0; i < fileCount; i++) {
      form.append(String(i), new Blob(["%PDF-1.4"], { type: "application/pdf" }), `${i}.pdf`);
    }
    return fetch(url, { method: "POST", body: form, headers });
  }

  /** Send only the request head; resolves only if the gate answers unread. */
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

  it("lets a normal anonymous query through", async () => {
    const res = await postJson({ query: "{ me { id } }" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reached: true });
  });

  it("refuses an anonymous JSON body over 100 KB with 413", async () => {
    const res = await postJson({ query: "{ me { id } }", variables: { pad: "x".repeat(150_000) } });
    expect(res.status).toBe(413);
  });

  it("accepts a signed-in JSON body of several MB", async () => {
    signInAs("member");
    const res = await postJson({ query: "{ me { id } }", variables: { pad: "x".repeat(3_000_000) } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reached: true, hasVariables: true });
  });

  it("refuses an anonymous multipart upload from the headers alone (401)", async () => {
    const status = await headOnly({
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(15 * 1024 * 1024),
    });
    expect(status).toBe(401);
  });

  it("refuses a pending account's multipart upload from the headers alone (403)", async () => {
    signInAs("pending");
    const status = await headOnly({
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(15 * 1024 * 1024),
    });
    expect(status).toBe(403);
  });

  it("refuses a read-only API key's multipart upload from the headers alone (403)", async () => {
    findApiKeyMock.mockResolvedValueOnce({
      id: "k1", revokedAt: null, expiresAt: null, scopes: ["read"],
      user: { id: "u1", role: "admin", isActive: true },
    });
    const status = await headOnly({
      Authorization: "Bearer sk_live_read_only_test_key",
      "Content-Type": "multipart/form-data; boundary=x",
      "Content-Length": String(15 * 1024 * 1024),
    });
    expect(status).toBe(403);
  });

  it("tells a read-only key why its upload was refused (subCode READ_ONLY_KEY)", async () => {
    findApiKeyMock.mockResolvedValueOnce({
      id: "k1", revokedAt: null, expiresAt: null, scopes: ["read"],
      user: { id: "u1", role: "admin", isActive: true },
    });
    const res = await multipart(1, { Authorization: "Bearer sk_live_read_only_test_key" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      errors: [{ extensions: { code: "FORBIDDEN", subCode: "READ_ONLY_KEY" } }],
    });
  });

  it("lets an approved member's upload through to Apollo", async () => {
    signInAs("member");
    const res = await multipart(1);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reached: true });
  });

  it("refuses more than 5 files in one request", async () => {
    signInAs("member");
    const res = await multipart(6);
    expect(res.status).toBe(413);
  });

  it(`limits an anonymous client address to ${RATE_LIMITS.graphql.anonymous} requests a minute`, async () => {
    const client = { "X-Forwarded-For": "203.0.113.7" };
    for (let i = 0; i < RATE_LIMITS.graphql.anonymous; i++) {
      expect((await postJson({ query: "{ me { id } }" }, client)).status).toBe(200);
    }
    const limited = await postJson({ query: "{ me { id } }" }, client);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({
      errors: [{ extensions: { code: "RATE_LIMITED" } }],
    });
    // Signing in moves the caller to their own, larger budget.
    signInAs("member");
    expect((await postJson({ query: "{ me { id } }" }, client)).status).toBe(200);
  });

  it("looks the caller up once per request, however many gates ask", async () => {
    signInAs("member");
    await postJson({ query: "{ me { id } }" });
    expect(getSessionMock).toHaveBeenCalledTimes(1);
  });
});
