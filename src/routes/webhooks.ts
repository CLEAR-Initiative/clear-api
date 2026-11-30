/**
 * POST /webhooks/glitchtip
 *
 * GlitchTip's Alert Rules push here when an issue matches. We validate a
 * shared-secret query token, file an Exponential bug ticket and post the
 * alert to Matrix (both optional), load matching subscriptions, persist a
 * WebhookDelivery row per subscription, and fire the first attempts in
 * the background. Response is 202 Accepted — delivery is asynchronous
 * from GlitchTip's perspective.
 *
 * GlitchTip's payload shape (as of 2025):
 *   { alias: string,            // event type slug, e.g. "issue.new"
 *     text: string,             // human-readable summary
 *     attachments: [...],       // Slack-style content
 *     ...various project + issue fields... }
 *
 * We treat the payload as opaque JSON — the ONLY thing we introspect
 * out of it are `alias` (→ eventType) and a best-effort event ID (used
 * for correlation in the admin UI). Everything else is forwarded
 * verbatim to subscribers.
 *
 * The token travels in the URL because GlitchTip's general webhook recipient
 * (6.2, and 7.0) can send neither a custom header nor a body signature. The
 * consequence: anyone who can read the project's alert rules in GlitchTip,
 * including read-only API tokens, can read the token. `scrubEvent` in
 * utils/sentry.ts keeps it out of error events; rotation is in clear-infra
 * docs/error-alerts.md.
 *
 * Not GraphQL because:
 *   - GlitchTip's webhook config only speaks HTTP + JSON body.
 *   - Splitting external-webhook receive from internal-CRUD API means
 *     we can rate-limit / route the two independently without affecting
 *     each other.
 */

import { Router, type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { env } from "../utils/env.js";
import { attemptDelivery } from "../services/webhook/deliver.js";
import {
  formatGlitchtipAlert,
  formatOpenObserveAlert,
  matrixConfigFromEnv,
  postMatrixMessage,
} from "../services/webhook/matrix.js";
import { exponentialBugConfigFromEnv, fileBugTicket } from "../services/webhook/exponential.js";

const router = Router();

/**
 * Constant-time string compare. Returns false when lengths differ
 * (short-circuit is safe because `timingSafeEqual` throws on length
 * mismatch anyway — the branch here is just to avoid the throw).
 */
function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Best-effort extraction of a stable event ID from GlitchTip's payload
 *  for correlation. Falls back to a placeholder — the delivery is still
 *  useful without it, just harder to trace back to the source issue. */
function extractEventId(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "unknown";
  const p = payload as Record<string, unknown>;
  // GlitchTip currently sends `issue_id` at the top level for issue alerts.
  if (typeof p.issue_id === "string") return p.issue_id;
  if (typeof p.event_id === "string") return p.event_id;
  if (typeof p.id === "string") return p.id;
  return "unknown";
}

/** Extract the event type from GlitchTip's payload. GlitchTip populates
 *  `alias` on Slack-style webhooks (e.g. "issue.new"). Fall back to a
 *  generic tag so downstream filtering still lands somewhere. */
function extractEventType(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "unknown";
  const p = payload as Record<string, unknown>;
  if (typeof p.alias === "string" && p.alias.length > 0) return p.alias;
  return "unknown";
}

router.post("/glitchtip", async (req: Request, res: Response) => {
  // Endpoint disabled if no token is configured — mirrors the pattern
  // used by the S3 upload route: explicit-off is safer than
  // silently-allowing.
  if (!env.GLITCHTIP_WEBHOOK_TOKEN) {
    return res.status(503).json({
      error: "Webhook receiver not configured",
    });
  }

  const providedToken = typeof req.query.token === "string" ? req.query.token : "";
  if (!providedToken || !constantTimeEqual(providedToken, env.GLITCHTIP_WEBHOOK_TOKEN)) {
    // 401, not 403 — the caller CAN authenticate (there is a mechanism),
    // they just presented a bad credential.
    return res.status(401).json({ error: "Invalid token" });
  }

  // express.json() must be mounted globally on the /webhooks path for
  // req.body to be populated here. See src/index.ts mounting order.
  const payload = req.body;
  if (!payload || typeof payload !== "object") {
    return res.status(400).json({ error: "Body must be JSON object" });
  }

  const eventType = extractEventType(payload);
  const eventId = extractEventId(payload);

  // File the alert as an Exponential bug ticket, then post it to the Matrix
  // alerts room with the ticket link. Each half is optional and configured on
  // its own. Fire-and-forget: independent of subscriptions, never blocks or
  // fails the 202.
  const matrix = matrixConfigFromEnv(env);
  const exponential = exponentialBugConfigFromEnv(env);
  if (matrix || exponential) {
    // Inside the task: a malformed payload must not throw here and skip the
    // subscription fan-out below. `fileBugTicket` never throws, and a failed
    // call still posts the alert, without the link.
    void Promise.resolve()
      .then(async () => {
        const ticket = exponential ? await fileBugTicket(exponential, payload) : null;
        if (matrix) await postMatrixMessage(matrix, formatGlitchtipAlert(payload, { ticket }));
      })
      .catch((e) => {
        console.error("[webhook-receive] ticket or matrix post threw:", e);
      });
  }

  // Fan out. `eventTypeFilter: []` matches all — postgres array_contains
  // logic would require special handling, so we filter in JS: cheaper
  // than expressing "empty OR contains X" in Prisma's where DSL and the
  // subscription set is small (dozens at most).
  // ONLY glitchtip subscriptions receive GlitchTip events. `clear_alert`
  // (team) subscriptions have an empty eventTypeFilter and would otherwise
  // match every GlitchTip alert, leaking its raw payload to team endpoints and
  // bypassing the team location/type/severity filters.
  const active = await prisma.webhookSubscription.findMany({
    where: { active: true, source: "glitchtip" },
    select: { id: true, eventTypeFilter: true },
  });

  const matching = active.filter(
    (s) => s.eventTypeFilter.length === 0 || s.eventTypeFilter.includes(eventType),
  );

  if (matching.length === 0) {
    // Nothing subscribed — record intent-to-log via response, no work.
    return res.status(202).json({ delivered_to: 0, event_type: eventType });
  }

  // Create one WebhookDelivery per matching subscription, then attempt
  // each in the background. We deliberately return BEFORE the attempts
  // complete so GlitchTip's HTTP call isn't blocked on downstream
  // latency (their retry logic is coarse; better to accept fast).
  const deliveries = await Promise.all(
    matching.map((s) =>
      prisma.webhookDelivery.create({
        data: {
          subscriptionId: s.id,
          eventId,
          eventType,
          requestBody: payload,
          // First attempt fires immediately below — no nextRetryAt yet.
        },
        select: { id: true },
      }),
    ),
  );

  // Fire attempts in the background. Each `attemptDelivery` updates the
  // row with outcome (success/failure/retry-scheduled). We `.catch` so
  // an unexpected exception doesn't create an unhandled-rejection.
  for (const d of deliveries) {
    void attemptDelivery(prisma, d.id).catch((e) => {
      console.error(`[webhook-receive] initial attempt ${d.id} threw:`, e);
    });
  }

  return res.status(202).json({
    delivered_to: deliveries.length,
    event_type: eventType,
  });
});

/**
 * POST /webhooks/openobserve
 *
 * OpenObserve alerts (clear-infra `alerts/`, e.g. a data source gone LATE)
 * post here, and we post one message to the same Matrix alerts room as
 * GlitchTip. Nothing else: no Exponential ticket, no subscription fan-out.
 *
 * The token travels in the `X-Webhook-Token` header (an OpenObserve
 * destination can send headers) and is the alert senders' shared secret,
 * GLITCHTIP_WEBHOOK_TOKEN: rotating it means re-running clear-infra's
 * `scripts/import_alerts.sh` too.
 *
 * Unlike the GlitchTip route, the post is awaited and a failure answers
 * 502: OpenObserve then counts the notification as not sent and sends it
 * again at its next evaluation, instead of staying silent for its silence
 * window.
 */
router.post("/openobserve", async (req: Request, res: Response) => {
  if (!env.GLITCHTIP_WEBHOOK_TOKEN) {
    return res.status(503).json({ error: "Webhook receiver not configured" });
  }
  const providedToken = req.get("x-webhook-token") ?? "";
  if (!providedToken || !constantTimeEqual(providedToken, env.GLITCHTIP_WEBHOOK_TOKEN)) {
    return res.status(401).json({ error: "Invalid token" });
  }

  const payload = req.body;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return res.status(400).json({ error: "Body must be JSON object" });
  }

  const matrix = matrixConfigFromEnv(env);
  if (!matrix) {
    return res.status(503).json({ error: "Matrix posting not configured" });
  }

  let posted = false;
  try {
    posted = await postMatrixMessage(matrix, formatOpenObserveAlert(payload));
  } catch (e) {
    // postMatrixMessage never throws; a malformed payload is the only way here.
    console.error("[webhook-openobserve] format or post threw:", e);
  }
  if (!posted) {
    return res.status(502).json({ error: "Matrix post failed" });
  }
  return res.status(202).json({ posted: true });
});

export const webhooksRouter = router;
