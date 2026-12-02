/**
 * Rate limits (src/utils/rate-limit.ts) and client addresses
 * (src/utils/client-ip.ts).
 *
 * The auth-route limiter is mounted on a throwaway Express app with the same
 * `trust proxy` setting as src/index.ts and driven over HTTP. Requests come
 * from 127.0.0.1 (a private hop), so `X-Forwarded-For` stands for a client
 * behind Caddy, and no header stands for clear-mvp's server.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import type { Server } from "node:http";
import express, { type Request } from "express";
import {
  FixedWindowLimiter,
  RATE_LIMITS,
  authRouteLimit,
  callerBucket,
  isSensitiveAuthRequest,
  limiter,
} from "../../src/utils/rate-limit.js";
import { TRUST_PROXY, clientAddress, isPrivateAddress } from "../../src/utils/client-ip.js";
import { env } from "../../src/utils/env.js";
import type { ResolvedAuth } from "../../src/utils/request-auth.js";

describe("FixedWindowLimiter", () => {
  it("allows `limit` hits per window and resets after it", () => {
    const l = new FixedWindowLimiter(1000);
    const bucket = { key: "k", limit: 2 };
    expect(l.hit(bucket, 0).allowed).toBe(true);
    expect(l.hit(bucket, 10).allowed).toBe(true);
    const third = l.hit(bucket, 20);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterMs).toBe(980);
    expect(l.hit(bucket, 1000).allowed).toBe(true); // new window
  });

  it("counts buckets separately", () => {
    const l = new FixedWindowLimiter(1000);
    expect(l.hit({ key: "a", limit: 1 }, 0).allowed).toBe(true);
    expect(l.hit({ key: "b", limit: 1 }, 0).allowed).toBe(true);
    expect(l.hit({ key: "a", limit: 1 }, 0).allowed).toBe(false);
  });
});

describe("isPrivateAddress", () => {
  it.each(["10.0.0.5", "172.18.0.3", "192.168.1.1", "127.0.0.1", "::1", "::ffff:172.18.0.3", "fd00::1"])(
    "treats %s as internal",
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(["203.0.113.7", "8.8.8.8", "172.32.0.1", "::ffff:203.0.113.7", "2001:db8::1", "garbage"])(
    "treats %s as external",
    (ip) => expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe("clientAddress", () => {
  it("marks a public address external and a private one internal", () => {
    expect(clientAddress({ ip: "203.0.113.7" } as Request)).toEqual({ ip: "203.0.113.7", internal: false });
    expect(clientAddress({ ip: "172.18.0.4" } as Request)).toEqual({ ip: "172.18.0.4", internal: true });
  });
});

describe("isSensitiveAuthRequest", () => {
  it.each([
    "/api/auth/sign-in/email",
    "/api/auth/sign-up/email",
    "/api/auth/forget-password",
    "/api/auth/request-password-reset",
    "/api/auth/reset-password",
    "/api/auth/change-password",
  ])("POST %s is sensitive", (path) => expect(isSensitiveAuthRequest("POST", path)).toBe(true));

  it("session reads and sign-out are not", () => {
    expect(isSensitiveAuthRequest("GET", "/api/auth/get-session")).toBe(false);
    expect(isSensitiveAuthRequest("POST", "/api/auth/sign-out")).toBe(false);
    expect(isSensitiveAuthRequest("GET", "/api/auth/sign-in/social")).toBe(false);
  });
});

describe("callerBucket", () => {
  const limits = { apiKey: 4, user: 3, anonymous: 2, anonymousInternal: 1 };
  const req = (ip: string, authorization?: string) =>
    ({ ip, headers: authorization ? { authorization } : {} }) as unknown as Request;
  const auth = (user: { id: string } | null, authMethod: ResolvedAuth["authMethod"]) =>
    ({ user, session: null, authMethod, viaAgent: false }) as unknown as ResolvedAuth;

  it("keys an API key by a fingerprint of the key, never the key itself", () => {
    const b = callerBucket("gql", req("203.0.113.7", "Bearer sk_live_secret"), auth({ id: "u1" }, "api-key"), limits);
    expect(b.limit).toBe(4);
    expect(b.key).toMatch(/^gql:key:[0-9a-f]{16}$/);
    expect(b.key).not.toContain("secret");
  });

  it("keys a session by user id, whatever the address", () => {
    expect(callerBucket("gql", req("172.18.0.4"), auth({ id: "u1" }, "session"), limits)).toEqual({
      key: "gql:user:u1",
      limit: 3,
    });
  });

  it("keys an anonymous caller by address, with the internal limit for a private hop", () => {
    expect(callerBucket("gql", req("203.0.113.7"), auth(null, null), limits)).toEqual({
      key: "gql:anon:203.0.113.7",
      limit: 2,
    });
    expect(callerBucket("gql", req("172.18.0.4"), auth(null, null), limits)).toEqual({
      key: "gql:anon-internal:172.18.0.4",
      limit: 1,
    });
  });
});

describe("authRouteLimit over HTTP", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    app.set("trust proxy", TRUST_PROXY);
    app.all("/api/auth/*splat", authRouteLimit(), (_req, res) => {
      res.json({ ok: true });
    });
    await new Promise<void>((resolve) => {
      server = app.listen(0, resolve);
    });
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => limiter.reset());
  afterEach(() => {
    env.RATE_LIMIT_SCALE = 1;
  });

  const signIn = (headers: Record<string, string> = {}) =>
    fetch(`${base}/api/auth/sign-in/email`, { method: "POST", headers });

  it(`allows ${RATE_LIMITS.auth.sensitive} sign-ins a minute per client address, then 429`, async () => {
    const client = { "X-Forwarded-For": "203.0.113.7" };
    for (let i = 0; i < RATE_LIMITS.auth.sensitive; i++) {
      expect((await signIn(client)).status).toBe(200);
    }
    const limited = await signIn(client);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(await limited.json()).toMatchObject({ code: "RATE_LIMITED" });

    // Another address is unaffected; so are non-sensitive routes.
    expect((await signIn({ "X-Forwarded-For": "198.51.100.9" })).status).toBe(200);
    expect((await fetch(`${base}/api/auth/get-session`, { headers: client })).status).toBe(200);
  });

  it("uses the client address Caddy appends, not one the client forged in front of it", async () => {
    // A forged first entry, then the real address appended by the proxy.
    // Trusting only private hops, Express takes the right-most public one,
    // so rotating the forged entry does not buy a fresh budget.
    for (let i = 0; i < RATE_LIMITS.auth.sensitive; i++) {
      await signIn({ "X-Forwarded-For": `1.2.3.${i}, 203.0.113.7` });
    }
    expect((await signIn({ "X-Forwarded-For": "9.9.9.9, 203.0.113.7" })).status).toBe(429);
  });

  it(`gives an internal hop with no client address the shared limit of ${RATE_LIMITS.auth.sensitiveInternal}`, async () => {
    for (let i = 0; i < RATE_LIMITS.auth.sensitiveInternal; i++) {
      expect((await signIn()).status).toBe(200);
    }
    expect((await signIn()).status).toBe(429);
  });

  it("RATE_LIMIT_SCALE scales limits, and 0 turns them off", async () => {
    env.RATE_LIMIT_SCALE = 0;
    for (let i = 0; i < RATE_LIMITS.auth.sensitive + 5; i++) {
      expect((await signIn({ "X-Forwarded-For": "203.0.113.8" })).status).toBe(200);
    }
    env.RATE_LIMIT_SCALE = 0.1; // 20 → 2
    limiter.reset();
    expect((await signIn({ "X-Forwarded-For": "203.0.113.8" })).status).toBe(200);
    expect((await signIn({ "X-Forwarded-For": "203.0.113.8" })).status).toBe(200);
    expect((await signIn({ "X-Forwarded-For": "203.0.113.8" })).status).toBe(429);
  });
});
