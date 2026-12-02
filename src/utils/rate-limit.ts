/**
 * Request rate limits for `/graphql`, `/api/upload` and `/api/auth/*`.
 *
 * Fixed one-minute windows, counted in this process's memory. clear-api runs
 * as one container (clear-infra `components/app-vm`), so one process sees all
 * traffic; a restart forgets the counts, which only ever lets more through.
 *
 * Two layers per request:
 *
 *   1. Before auth, a coarse cap per client address, so a flood cannot make
 *      clear-api do a session or API-key lookup per request.
 *   2. After auth, a cap per caller: per API key, per signed-in user, or, for
 *      an anonymous caller, per client address.
 *
 * An internal address (clear-mvp's server, see client-ip.ts) stands for many
 * people at once, so it skips layer 1 and gets a higher anonymous cap. Signed-
 * in people behind it are still limited one by one in layer 2.
 *
 * `RATE_LIMIT_SCALE` multiplies every limit; 0 turns limiting off.
 */

import { createHash } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { env } from "./env.js";
import { createLogger } from "./logger.js";
import { clientAddress } from "./client-ip.js";
import { resolveRequestAuthOnce, type ResolvedAuth } from "./request-auth.js";

const log = createLogger("rate-limit");

export const WINDOW_MS = 60_000;

/**
 * Requests per minute. Why each number is what it is:
 *
 * - `preAuthPerIp`: no real client comes near it. The heaviest caller is
 *   clear-pipeline's drain, which goes through Caddy from the Dagster VM.
 * - `graphql.apiKey`: the pipeline drain and the CLEAR Agent run on API keys
 *   and burst (per-signal geolocation every minute); 50 a second leaves them
 *   room while stopping a leaked key from hammering the API.
 * - `graphql.user`: a person's page loads fan out into a dozen queries;
 *   20 a second is far above any human.
 * - `graphql.anonymous`: an anonymous caller reaches sign-in-free fields only
 *   (public event links, `me`).
 * - `graphql.anonymousInternal`: clear-mvp's server, for all its anonymous
 *   visitors together (public event pages).
 * - `upload.caller`: each upload request carries up to 10 files.
 * - `auth.sensitive`: sign-in, sign-up and password reset, per address. A
 *   whole office behind one NAT signing in for a training still fits.
 * - `auth.sensitiveInternal`: the same, for everyone who signs in through
 *   clear-mvp together, until clear-mvp forwards the browser's address.
 * - `auth.other` / `auth.otherInternal`: session reads and sign-out; clear-mvp
 *   reads the session on every page load.
 */
export const RATE_LIMITS = {
  preAuthPerIp: 3000,
  graphql: { apiKey: 3000, user: 1200, anonymous: 120, anonymousInternal: 1200 },
  upload: { caller: 60 },
  auth: { sensitive: 20, sensitiveInternal: 60, other: 300, otherInternal: 3000 },
} as const;

/** One counter a request counts against. */
export interface Bucket {
  /** Unique across all limiters, e.g. `gql:user:<id>`. */
  key: string;
  /** Requests allowed per window, before `RATE_LIMIT_SCALE`. */
  limit: number;
}

interface Window {
  count: number;
  resetAt: number;
}

/** Fixed-window counters. One shared instance (`limiter`) in production. */
export class FixedWindowLimiter {
  private windows = new Map<string, Window>();
  private lastSweep = 0;

  constructor(private readonly windowMs: number = WINDOW_MS) {}

  /**
   * Count one request against `bucket`. Returns whether it is within the
   * limit, and how long until the window resets.
   */
  hit(bucket: Bucket, now = Date.now()): { allowed: boolean; count: number; retryAfterMs: number } {
    this.sweep(now);
    let w = this.windows.get(bucket.key);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(bucket.key, w);
    }
    w.count += 1;
    return { allowed: w.count <= bucket.limit, count: w.count, retryAfterMs: w.resetAt - now };
  }

  /** Forget expired windows, at most once per window length. */
  private sweep(now: number): void {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const [key, w] of this.windows) {
      if (w.resetAt <= now) this.windows.delete(key);
    }
  }

  /** Test hook. */
  reset(): void {
    this.windows.clear();
    this.lastSweep = 0;
  }
}

export const limiter = new FixedWindowLimiter();

/** `limit` × `RATE_LIMIT_SCALE`, at least 1; null when limiting is off. */
function scaled(limit: number): number | null {
  const scale = env.RATE_LIMIT_SCALE;
  if (scale <= 0) return null;
  return Math.max(1, Math.ceil(limit * scale));
}

/** Short, non-reversible id for a credential, so a key never sits in memory
 *  or logs as itself. */
function fingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** How a refused request is answered. */
export type Refuse = (res: Response, retryAfterSeconds: number) => void;

export const refuseJson: Refuse = (res, retryAfterSeconds) => {
  res.status(429).json({ error: `Too many requests. Try again in ${retryAfterSeconds} seconds.` });
};

/** GraphQL clients read `errors[].extensions.code`. */
export const refuseGraphql: Refuse = (res, retryAfterSeconds) => {
  res.status(429).json({
    errors: [
      {
        message: `Too many requests. Try again in ${retryAfterSeconds} seconds.`,
        extensions: { code: "RATE_LIMITED", retryAfterSeconds },
      },
    ],
  });
};

/** Better Auth's client reads `{ code, message }`. */
export const refuseAuth: Refuse = (res, retryAfterSeconds) => {
  res.status(429).json({
    code: "RATE_LIMITED",
    message: `Too many requests. Try again in ${retryAfterSeconds} seconds.`,
  });
};

/**
 * Count the request against every bucket. When any is over its limit, answer
 * 429 with `Retry-After` and return false.
 */
export function consume(
  name: string,
  buckets: Bucket[],
  res: Response,
  refuse: Refuse,
): boolean {
  for (const bucket of buckets) {
    const limit = scaled(bucket.limit);
    if (limit === null) return true;
    const { allowed, count, retryAfterMs } = limiter.hit({ key: bucket.key, limit });
    if (!allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      // Once per bucket per window, so a flood does not flood the logs.
      if (count === limit + 1) {
        log.warn({ limiter: name, bucket: bucket.key.split(":").slice(0, 2).join(":"), limit }, "rate limit hit");
      }
      res.setHeader("Retry-After", String(retryAfterSeconds));
      refuse(res, retryAfterSeconds);
      return false;
    }
  }
  return true;
}

/** Layer 1: the coarse per-address cap, before any auth lookup. */
export function preAuthLimit(name: string, refuse: Refuse = refuseJson): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const { ip, internal } = clientAddress(req);
    if (internal) return next();
    if (consume(name, [{ key: `pre:${ip}`, limit: RATE_LIMITS.preAuthPerIp }], res, refuse)) next();
  };
}

/** The layer-2 bucket for an authenticated or anonymous caller. */
export function callerBucket(
  prefix: string,
  req: Request,
  auth: ResolvedAuth,
  limits: { apiKey: number; user: number; anonymous: number; anonymousInternal: number },
): Bucket {
  if (auth.user && auth.authMethod === "api-key") {
    const header = req.headers.authorization ?? "";
    return { key: `${prefix}:key:${fingerprint(header)}`, limit: limits.apiKey };
  }
  if (auth.user) {
    return { key: `${prefix}:user:${auth.user.id}`, limit: limits.user };
  }
  const { ip, internal } = clientAddress(req);
  return internal
    ? { key: `${prefix}:anon-internal:${ip}`, limit: limits.anonymousInternal }
    : { key: `${prefix}:anon:${ip}`, limit: limits.anonymous };
}

/** Layer 2 for `/graphql`. Resolves the caller (once per request). */
export function graphqlCallerLimit(): RequestHandler {
  return async (req, res, next) => {
    try {
      const auth = await resolveRequestAuthOnce(req);
      const bucket = callerBucket("gql", req, auth, RATE_LIMITS.graphql);
      if (consume("graphql", [bucket], res, refuseGraphql)) next();
    } catch (err) {
      next(err);
    }
  };
}

/** Sign-in, sign-up, password and email changes: the brute-forceable ones. */
const SENSITIVE_AUTH_PATH = /^\/api\/auth\/(sign-in|sign-up|forget-password|request-password-reset|reset-password|send-verification-email|change-password|change-email)(\/|$)/;

export function isSensitiveAuthRequest(method: string, path: string): boolean {
  return method === "POST" && SENSITIVE_AUTH_PATH.test(path);
}

/** Per-address limits for Better Auth's `/api/auth/*`. */
export function authRouteLimit(): RequestHandler {
  return (req, res, next) => {
    const { ip, internal } = clientAddress(req);
    const path = req.originalUrl.split("?")[0] ?? "";
    const sensitive = isSensitiveAuthRequest(req.method, path);
    const limits = RATE_LIMITS.auth;
    const bucket: Bucket = sensitive
      ? { key: `auth:sensitive:${ip}`, limit: internal ? limits.sensitiveInternal : limits.sensitive }
      : { key: `auth:other:${ip}`, limit: internal ? limits.otherInternal : limits.other };
    const buckets = internal ? [bucket] : [{ key: `pre:${ip}`, limit: RATE_LIMITS.preAuthPerIp }, bucket];
    if (consume("auth", buckets, res, refuseAuth)) next();
  };
}
