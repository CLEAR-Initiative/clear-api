import "dotenv/config";
// Sentry must be imported BEFORE anything that may throw — its init runs as a
// side effect of module load, attaching the global error handler. If imported
// later, errors raised during earlier imports go uncaught.
import { sentryApolloPlugin } from "./utils/sentry.js";
import { ApolloServer } from "@apollo/server";
import { expressMiddleware } from "@as-integrations/express5";
import { ApolloServerPluginDrainHttpServer } from "@apollo/server/plugin/drainHttpServer";
import express from "express";
import http from "node:http";
import { join } from "node:path";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import { typeDefs } from "./schema/index.js";
import { resolvers } from "./resolvers/index.js";
import { createContext, type Context } from "./context.js";
import { prisma } from "./lib/prisma.js";
import { auth } from "./lib/auth.js";
import { env } from "./utils/env.js";
import { portalRouter } from "./portal/index.js";
import { homeRouter } from "./home/index.js";
import { createDocsRouter } from "./docs/index.js";
import { cssRouter } from "./ui/css-routes.js";
import { uploadRouter } from "./routes/upload.js";
import { graphqlGates } from "./routes/graphql-gates.js";
import { TRUST_PROXY } from "./utils/client-ip.js";
import { authRouteLimit } from "./utils/rate-limit.js";
import { QUERY_LIMITS, queryLimitRule } from "./utils/query-limits.js";
import { groundUploadRouter } from "./routes/ground-upload.js";
import { groundIngestRouter } from "./routes/ground-ingest.js";
import { xIngestRouter } from "./routes/x-ingest.js";
import { groundMediaRouter } from "./routes/ground-media.js";
import { webhooksRouter } from "./routes/webhooks.js";
import { hotlineWebhookRouter } from "./routes/hotline-webhook.js";
import { logieRouter } from "./routes/logie.js";
import { usgsRouter } from "./routes/usgs.js";
import { healthRouter } from "./routes/health.js";
import { briefsUnsubscribeRouter } from "./routes/briefs-unsubscribe.js";
import { startWebhookRetryWorker } from "./services/webhook/worker.js";
import { startActivityLogTrimWorker } from "./services/activity-log/trim-worker.js";
import { startCrmSyncWorker } from "./services/crm-sync.js";
import { startInboxDigestWorker } from "./services/inbox-digest/worker.js";
import { startHotlineTransportDeleteWorker } from "./services/hotline-transport-delete.js";
import { matrixConfigFromEnv } from "./services/webhook/matrix.js";

const app = express();
// Read X-Forwarded-For only from private-network hops (Caddy, clear-mvp), so
// req.ip is the real client and a caller on the public port can't forge it.
// See utils/client-ip.ts.
app.set("trust proxy", TRUST_PROXY);
const httpServer = http.createServer(app);

const server = new ApolloServer<Context>({
  typeDefs,
  resolvers,
  plugins: [ApolloServerPluginDrainHttpServer({ httpServer }), sentryApolloPlugin],
  introspection: env.NODE_ENV !== "production",
  csrfPrevention: false,
  // Depth and size limits, checked before a query runs (utils/query-limits.ts).
  validationRules: [queryLimitRule(QUERY_LIMITS)],
});

await server.start();

// CORS — global, with credentials for cookie-based sessions
app.use(cors({ origin: env.CORS_ORIGINS, credentials: true }));

// Static assets (favicon, icons), served from <cwd>/public. cwd is the repo
// root in dev and /app in the production image (WORKDIR /app) — the Dockerfile
// copies public/ there so this resolves in both environments.
// Static assets (favicon, icons), served from <cwd>/public. cwd is the repo
// root in dev and /app in the production image (WORKDIR /app) — the Dockerfile
// copies public/ there so this resolves in both environments.
// Shared portal chrome CSS is a TS-generated stylesheet (not a file in
// public/) so tokens stay the source of truth and the browser can cache
// it across /portal, /docs, and /portal/admin.
app.use(express.static(join(process.cwd(), "public"), { maxAge: "1d" }));
app.use("/css", cssRouter);

// Better Auth handler — MUST be before express.json()
// Per-address rate limits first (utils/rate-limit.ts).
app.all("/api/auth/*splat", authRouteLimit(), toNodeHandler(auth));

// Developer portal
app.use("/portal", portalRouter);

// Auto-generated docs (pre-built HTML)
app.use("/docs", createDocsRouter());

// Public home page
app.use("/", homeRouter);

// Media upload (multipart/form-data → S3)
app.use("/api/upload", uploadRouter);

// WhatsApp chat-export ingest into the ground staging tier
// (multipart/form-data; admin/analyst only)
app.use("/api/ground/upload", groundUploadRouter);

// Live gateway ingest into the ground staging tier (JSON; machine auth,
// consent-gated per group JID — see routes/ground-ingest.ts)
app.use("/api/ground/ingest", groundIngestRouter);

// X (Twitter) push-feed ingest into the Signals tier (JSON; machine auth,
// per-feed data source resolution — see routes/x-ingest.ts)
app.use("/api/x/ingest", xIngestRouter);

// Live gateway media byte upload into the ground staging tier
// (multipart/form-data; machine auth, consent-gated — see
// routes/ground-media.ts)
app.use("/api/ground/media", groundMediaRouter);

// Hotline webhook receiver (Twilio WhatsApp → ground staging tier).
// Scoped urlencoded parser inside the router (Twilio sends form-encoded);
// signature-validated, inbound-only — see routes/hotline-webhook.ts
app.use("/api/webhooks/twilio/whatsapp", hotlineWebhookRouter);

// External webhook receiver (GlitchTip → clear-api). Scoped
// express.json() because the global GraphQL mount does its own — we
// want a small body limit here (webhooks are tiny) and to avoid
// coupling to the global handler.
app.use(
  "/webhooks",
  express.json({ limit: "1mb" }),
  webhooksRouter,
);

// LogIE Blockages serve (map-ready slim GeoJSON from persisted metadata).
// Read-only GET; auth is enforced inside the route (session or API key).
app.use("/api/logie", logieRouter);
app.use("/api/usgs", usgsRouter);

// Health probes. `/health` is liveness only (the compose healthcheck in
// clear-infra hits it — keep it independent of the DB so an outage doesn't
// restart-loop the API); `/health/ready` adds a 2s `SELECT 1` and 503s when
// Postgres is unreachable. See routes/health.ts.
app.use("/health", healthRouter);

// Public unsubscribe link from Brief emails (`?token=` is the credential).
// See routes/briefs-unsubscribe.ts.
app.use("/briefs", briefsUnsubscribeRouter);

// GraphQL (with multipart upload support). Rate limits, auth and body limits
// run before the body is read — see routes/graphql-gates.ts.
app.use(
  "/graphql",
  ...graphqlGates(),
  expressMiddleware(server, {
    context: createContext,
  }),
);

httpServer.listen(env.PORT, () => {
  console.log(`Server ready at http://localhost:${env.PORT}/graphql`);
  console.log(`Auth API at http://localhost:${env.PORT}/api/auth`);
  // Start the webhook retry poller — checks `webhook_deliveries` for
  // due retries every 15s. Safe to start unconditionally; if there are
  // no rows, the tick is essentially free.
  startWebhookRetryWorker(prisma);
  // Clear ip / user agent on activity_logs rows older than 90 days.
  startActivityLogTrimWorker(prisma);
  // Repair the Exponential CRM mirror from the users table. Opt-in via
  // CRM_SYNC_INTERVAL_HOURS; off by default.
  if (startCrmSyncWorker(prisma, env.CRM_SYNC_INTERVAL_HOURS)) {
    console.log(`[crm-sync] scheduled every ${env.CRM_SYNC_INTERVAL_HOURS}h`);
  }
  // Once a day, post the waiting Inbox counts to the Matrix room GlitchTip
  // alerts use. Off when the Matrix env is not set.
  if (startInboxDigestWorker(prisma, matrixConfigFromEnv(env), env.FRONTEND_URL)) {
    console.log("[inbox-digest] scheduled daily at 07:00 UTC");
  }
  // Retry deleting Twilio's copy of a hotline message when the webhook's
  // inline delete failed (clear #1991). Off without Twilio credentials —
  // an environment with no hotline has nothing to sweep.
  if (startHotlineTransportDeleteWorker(prisma, env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN)) {
    console.log("[hotline-transport-delete] scheduled every 5 minutes");
  }
});

const shutdown = async () => {
  await server.stop();
  await prisma.$disconnect();
  process.exit(0);
};

// A signal handler cannot await, so catch here: a failed stop must not
// become an unhandled rejection that leaves the process half shut down.
const onSignal = () => {
  shutdown().catch((err: unknown) => {
    console.error("[shutdown] failed", err);
    process.exit(1);
  });
};

process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);
