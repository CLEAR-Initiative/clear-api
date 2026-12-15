import { z } from "zod";
import { isRetiredKind } from "./task-kinds.js";

/**
 * Optional URL that treats the empty string as "not set". Needed because
 * our env files (rendered by terraform from tfvars) always emit the
 * variable even when the value is empty — e.g. `DAGSTER_URL=` when
 * `dagster_enabled=false`. Bare `z.string().url().optional()` accepts
 * `undefined` but rejects `""` with a Zod URL-validation error, which
 * crashes clear-api on boot.
 */
const optionalUrl = () =>
  z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional());

/**
 * Reduce a server base URL to a bare origin.
 *
 * Everything this process serves — Better Auth at `/api/auth`, the
 * Developer Portal at `/portal`, the docs at `/docs` — is mounted at the
 * root of the express app (see `src/index.ts`), so a path component on
 * `BETTER_AUTH_URL` is always a misconfiguration.
 *
 * It used to pass validation and then silently corrupt every link built
 * by hand from it: with `BETTER_AUTH_URL=https://dev-api.example/auth`,
 * the emailed password-reset link came out as
 * `https://dev-api.example/auth/portal/reset-password?token=…` — a 404,
 * with no way for the recipient to guess the working URL.
 *
 * Normalising here rather than at each call site means a stray path
 * can't reach `buildResetUrl`, `portalWelcomeUrl`, or Better Auth's own
 * `baseURL`. The warning keeps the bad value visible so it still gets
 * fixed at source.
 *
 * Deliberately never throws. A value this function can't make sense of
 * is returned close to as-given: an env var that can only produce dead
 * links is already broken, and crash-looping the API over it would turn
 * a degraded deployment into an outage.
 */
export function normaliseServerUrl(raw: string): string {
  const url = new URL(raw);

  // `z.string().url()` accepts any scheme, and `URL.origin` is the string
  // "null" for every non-special one (`foo://bar` → "null"). Returning that
  // would bake a literal "null" into every emailed link — harder to trace
  // back to this env var than the original value was. Hand it back instead.
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    console.warn(
      `[ENV] BETTER_AUTH_URL is "${raw}", which is not an http(s) URL. Leaving it ` +
        `as-is; links built from it will not work until it is corrected.`,
    );
    return raw.replace(/\/+$/, "");
  }

  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    console.warn(
      `[ENV] BETTER_AUTH_URL is "${raw}" but this server mounts every route at the ` +
        `root; using origin "${url.origin}" instead. Set BETTER_AUTH_URL to a bare ` +
        `origin to silence this.`,
    );
  }

  return url.origin;
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "staging", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  DATABASE_URL: z.string(),
  BETTER_AUTH_SECRET: z.string().min(32),
  /** Server base URL. Always stored as a bare origin — see
   *  {@link normaliseServerUrl} for why a path here is never valid. */
  BETTER_AUTH_URL: z.string().url().transform(normaliseServerUrl),

  // Frontend URL (for verification links). The platform default; a calling
  // frontend can override per request via a `frontendBaseUrl` argument, but
  // on unauthenticated flows that override is only honoured when its origin
  // is in ALLOWED_FRONTEND_ORIGINS (see below).
  FRONTEND_URL: z.string().default("http://localhost:3000"),

  // Operator allowlist of frontend origins that may appear in the links of
  // UNAUTHENTICATED touchpoint emails (password reset). A caller-supplied
  // `frontendBaseUrl` whose origin is not listed falls back to FRONTEND_URL,
  // so a request can never inject an arbitrary host into a token-bearing
  // link (account-takeover guard). Comma-separated; each entry is reduced to
  // its bare origin and invalid entries are dropped with a warning. Empty
  // (the default) means "no overrides trusted" — every unauthenticated link
  // uses FRONTEND_URL. FRONTEND_URL's own origin is always implicitly
  // trusted. Authenticated flows (invite, verify) trust the arg directly and
  // do not consult this list.
  ALLOWED_FRONTEND_ORIGINS: z
    .string()
    .default("")
    .transform((s) => {
      const origins = new Set<string>();
      for (const raw of s
        .split(",")
        .map((e) => e.trim())
        .filter(Boolean)) {
        try {
          origins.add(new URL(raw).origin);
        } catch {
          console.warn(
            `[ENV] ALLOWED_FRONTEND_ORIGINS entry "${raw}" is not a valid ` + `URL; ignoring it.`,
          );
        }
      }
      return [...origins];
    }),

  // Email provider: "smtp" | "postmark"
  EMAIL_PROVIDER: z.string().default("smtp"),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().default("noreply@clear-platform.org"),
  POSTMARK_SERVER_TOKEN: z.string().optional(),
  POSTMARK_SENDER_EMAIL: z.string().optional(),

  // Alert-email batching (clear #1731). Alerts are queued by `createAlert` and
  // flushed by a Dagster schedule, which decides per recipient whether their
  // pending alerts go out individually or as one digest.
  /**
   * More than this many alerts for one recipient inside the window ⇒ send one
   * digest instead of one email each. 10 is the agreed ceiling on how much
   * individual mail a burst may produce for one person.
   */
  ALERT_EMAIL_DIGEST_THRESHOLD: z.coerce.number().int().positive().default(10),
  /**
   * Length of the rolling window the threshold is counted over, in minutes.
   * Measured on when the alerts were raised, not on when they were sent.
   */
  ALERT_EMAIL_WINDOW_MINUTES: z.coerce.number().int().positive().default(60),
  /**
   * Most alerts a digest body lists before it says "+N more". Caps the email's
   * size when a recipient is owed hundreds.
   */
  ALERT_EMAIL_MAX_DIGEST_ITEMS: z.coerce.number().int().positive().default(25),
  /**
   * Recipients one flush handles; the rest wait for the next tick. The burst
   * ceiling — it bounds how much mail a single flush can emit even if the
   * queue is pathologically long.
   */
  ALERT_EMAIL_MAX_RECIPIENTS_PER_FLUSH: z.coerce.number().int().positive().default(500),
  /**
   * How long a flush's claim on a queued email is honoured. A flush claims
   * rows before sending so two overlapping flushes cannot send the same email
   * twice; a flush that dies mid-send leaves them claimed, so a claim older
   * than this is treated as abandoned and may be retaken. Must comfortably
   * exceed one flush's runtime — 15 is 3x the default 5-minute cadence.
   */
  ALERT_EMAIL_CLAIM_TTL_MINUTES: z.coerce.number().int().positive().default(15),

  // Mail-flood alarm (clear #1744). Watches how much email ONE PERSON is
  // receiving, from any sender, and reports it. Total send volume is
  // deliberately not measured: a large legitimate Brief is not a problem, and
  // what hurts is one inbox filling up.
  /**
   * More than this many messages to a single address inside the window raises
   * the alarm. 10 matches the alert-email digest threshold, so a recipient who
   * should have received a digest instead of individual mail is exactly the
   * case this catches.
   */
  MAIL_FLOOD_ALARM_THRESHOLD: z.coerce.number().int().positive().default(10),
  /** Rolling window the per-recipient count is measured over. */
  MAIL_FLOOD_ALARM_WINDOW_MINUTES: z.coerce.number().int().positive().default(60),
  /** A recipient already alarmed for is not alarmed again until this expires. */
  MAIL_FLOOD_ALARM_COOLDOWN_MINUTES: z.coerce.number().int().positive().default(60),
  /**
   * Most alarms raised per cooldown, however many recipients cross the
   * threshold. A burst that floods 200 people must not raise 200 alerts; the
   * rest are counted and reported in the next alarm.
   */
  MAIL_FLOOD_ALARM_MAX_PER_COOLDOWN: z.coerce.number().int().positive().default(5),

  // SMS provider: "twilio" | "46elks"
  SMS_PROVIDER: z.string().default("twilio"),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  ELKS46_API_USERNAME: z.string().optional(),
  ELKS46_API_PASSWORD: z.string().optional(),
  ELKS46_FROM: z.string().optional(),

  // WhatsApp hotline webhook (Twilio transport POC — WhatsApp Signal
  // Pipeline V3). All three must be set for the route to accept traffic;
  // it answers 503 otherwise. HOTLINE_WEBHOOK_URL is the EXACT public
  // URL Twilio calls (signature validation is defined over it);
  // HOTLINE_PSEUDONYM_SECRET keys the hotline's per-conversation reporter
  // pseudonyms (services/hotline-ingest.ts) AND, since #1995, the group
  // paths' sender refs (services/whatsapp-export.ts) — rotating it unlinks
  // every pseudonym in both. Kept optional so a local server boots without
  // it; the ground routes answer 503 rather than store an unkeyed ref.
  HOTLINE_WEBHOOK_URL: optionalUrl(),
  HOTLINE_PSEUDONYM_SECRET: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(16).optional(),
  ),

  // Shared Redis instance (name kept from the pre-Dagster Celery broker;
  // renaming is an infra change, not a code one). Used by redis-cache.ts.
  CELERY_BROKER_URL: z.string().default("redis://localhost:6379/0"),

  // S3 (for manual signal media uploads)
  S3_BUCKET: z.string().default("clear-media"),
  S3_REGION: z.string().default("us-east-1"),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),

  // Global admin for prisma/seed.ts and scripts/create-admin.ts. No default
  // password: create-admin requires it, and the seed falls back to a local
  // demo password only in development.
  ADMIN_EMAIL: z.string().email().default("admin@clearinitiative.io"),
  ADMIN_PASSWORD: z.string().min(8).optional(),

  // ─── Exponential CRM integration ─────────────────────────────────────
  // Used to push new signups into the prospects collection and to move
  // approved users into the approved collection. All optional in dev so
  // the absence of these vars degrades cleanly (the CRM calls become
  // best-effort no-ops with a log line, not a startup failure).
  EXPONENTIAL_API_URL: optionalUrl(),
  /** Long-lived JWT bearer token issued by Exponential. Used as
   *  `Authorization: Bearer <token>` on every Exponential request.
   *  Resolves to a user; that user must be a member of the workspace
   *  and have edit rights on the prospects + approved collections. */
  EXPONENTIAL_JWT: z.string().optional(),
  EXPONENTIAL_WORKSPACE_ID: z.string().optional(),
  /** Collection id holding contacts that signed up but haven't been
   *  approved yet. Members are added here from the Better Auth signup
   *  hook. */
  EXPONENTIAL_PROSPECTS_COLLECTION_ID: z.string().optional(),
  /** Collection id holding admin-approved contacts. The approval action
   *  removes the contact from prospects and adds it here. */
  EXPONENTIAL_APPROVED_COLLECTION_ID: z.string().optional(),
  /** Hours between scheduled CRM syncs (src/services/crm-sync.ts), which
   *  repair the CRM from the users table. Unset or empty (the default)
   *  means no schedule; run `dist/cli/sync-crm.js` by hand instead. Turn
   *  it on only once Exponential's automations on the two collections
   *  have their email steps off, or every synced user gets emailed. */
  CRM_SYNC_INTERVAL_HOURS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().positive().optional(),
  ),

  // ─── Developer sign-up notifications ─────────────────────────────
  /** Comma-separated addresses told about every new Developer Portal
   *  sign-up, and again when that Developer first fills in the Welcome
   *  page. Empty (the default) sends nothing. */
  SIGNUP_NOTIFY_EMAILS: z
    .string()
    .default("")
    .transform((s) => [
      ...new Set(
        s
          .split(",")
          .map((e) => e.trim())
          .filter(Boolean),
      ),
    ]),

  // Buttondown newsletter — optional; powers the subscriber count on
  // `/portal/admin`. Absent in dev → dashboard shows "not configured".
  BUTTONDOWN_API_KEY: z.string().optional(),

  // ─── Dagster (knowledge-base manual ingest trigger) ──────────────
  // Used by `uploadKnowledgebaseDocument` to hand off freshly uploaded
  // PDFs to the `process_manual_document_job` in dagster-quickstart.
  // All optional in dev: when unset, the mutation still uploads to S3
  // but returns a UNKNOWN-status job (i.e. no run is launched) — useful
  // when Dagster is offline and you just want to stage a PDF.
  /** Base URL of the Dagster webserver, e.g. http://localhost:3000. */
  DAGSTER_URL: optionalUrl(),
  /** Location name Dagster's UI shows for the dagster-quickstart code
   *  location. Typically `dagster_quickstart` (module name) or
   *  `dagster-quickstart` (project slug). Run
   *  `curl <dagster_url>/graphql -d '{"query":"{ repositoryLocations{ id name } }"}'`
   *  to check. */
  DAGSTER_REPOSITORY_LOCATION_NAME: z.string().default("clear-pipeline"),
  /** Repository name inside that location. Dagster auto-names it
   *  `__repository__` when the module uses `@definitions`. */
  DAGSTER_REPOSITORY_NAME: z.string().default("__repository__"),

  // ─── Webhook receiver (GlitchTip → clear-api) ────────────────────
  /** Shared secret required as `?token=` query param on
   *  POST /webhooks/glitchtip. Rotates via redeploy — set it in the
   *  environment env, and re-configure each GlitchTip project's Alert
   *  Rule webhook URL to include the new token. Empty value disables
   *  the endpoint (returns 503) — used in tests + local dev when the
   *  admin hasn't provisioned a token yet. Keep this ≥ 32 hex chars
   *  when set (`openssl rand -hex 32`). Also the `X-Webhook-Token` header
   *  of POST /webhooks/openobserve (OpenObserve alerts): after a rotation,
   *  re-run clear-infra's `scripts/import_alerts.sh` too. */
  GLITCHTIP_WEBHOOK_TOKEN: z.string().default(""),
  /** Matrix room for GlitchTip alerts and the daily Inbox digest
   *  (services/inbox-digest). All three must be set to post;
   *  otherwise posting is off. The room must be unencrypted and the bot
   *  joined. Room id is the internal `!id:server`, not an alias. */
  MATRIX_HOMESERVER_URL: z.string().default(""),
  MATRIX_ACCESS_TOKEN: z.string().default(""),
  MATRIX_GLITCHTIP_ROOM_ID: z.string().default(""),
  /** Exponential Sentry integration that files each GlitchTip alert as a
   *  bug ticket; the Matrix alert then links the ticket. Both must be set,
   *  otherwise no ticket is filed. URL is the integration's webhook URL
   *  (`…/api/webhooks/sentry/<webhookId>`), token is its webhook secret. */
  EXPONENTIAL_BUG_WEBHOOK_URL: z.string().default(""),
  EXPONENTIAL_BUG_WEBHOOK_TOKEN: z.string().default(""),

  // ─── CLEAR Agent ─────────────────────────────────────────────────
  /** Daily Agent budget per user, in USD. Once a user's turns since UTC
   *  midnight cost this much, `myAgentBudget` reports it spent and
   *  clear-mvp declines new turns until the next UTC midnight. The
   *  amount is provisional until it is decided; empty means default. */
  AGENT_DAILY_BUDGET_USD: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().nonnegative().default(2),
  ),

  // ─── Tasks and Workers (ADR-0010) ────────────────────────────────
  // All four are enforced server-side in task.resolver.ts (unlike
  // AGENT_DAILY_BUDGET_USD, which is only reported): third-party Workers
  // and API callers will not self-limit. Empty means default.
  /** Minutes a claimed Task stays leased before it returns to the pool;
   *  a heartbeat extends the lease by this much again. */
  TASK_LEASE_MINUTES: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().default(15),
  ),
  /** Claims a Task may take before it is marked FAILED with its last
   *  error. Stamped on each Task at creation (`maxAttempts`). */
  TASK_MAX_ATTEMPTS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().default(3),
  ),
  /** Most Tasks one `claimTasks` call may lease at once. */
  TASK_CLAIM_MAX: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().default(10),
  ),
  /** Enrichment requests one requester may create per UTC day. A request
   *  that fans out into several Tasks counts once. */
  TASK_REQUEST_DAILY_CAP: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().default(20),
  ),
  /** Automatic place research (ADR-0010, ADR-0019): clear-api requests
   *  research by itself for an open row of the Places queue with this many
   *  Signals or more. No value: automatic research is off. */
  PLACE_RESEARCH_AUTO_MIN_SIGNALS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().optional(),
  ),
  /** Automatic place research Tasks created per UTC day, at most. A request
   *  by a person does not count. */
  PLACE_RESEARCH_AUTO_DAILY_CAP: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().positive().default(10),
  ),
  /** The source kinds one enrichment request fans out into — one Task per
   *  kind, each drained by its own Worker. Comma-separated; each must be
   *  `event.impact_prior.<source>`. Dropping a kind here stops new Tasks of
   *  it; open ones stay claimable.
   *
   *  Default `.web` only: the Claude routine proposes signals, and the
   *  ImpactPrior is computed from accepted history. The retired whole-prior
   *  kinds (the bare `event.impact_prior`, `event.impact_prior.clear`) are
   *  dropped with a warning rather than failing boot, since an env file may
   *  still name them. */
  TASK_IMPACT_PRIOR_KINDS: z
    .preprocess((v) => (v === "" ? undefined : v), z.string().default("event.impact_prior.web"))
    .transform((s) => {
      const kinds = [
        ...new Set(
          s
            .split(",")
            .map((k) => k.trim())
            .filter(Boolean),
        ),
      ];
      const retired = kinds.filter(isRetiredKind);
      if (retired.length > 0) {
        console.warn(
          `[env] TASK_IMPACT_PRIOR_KINDS: ignoring retired kind(s) ${retired.join(", ")}`,
        );
      }
      return kinds.filter((k) => !isRetiredKind(k));
    })
    .pipe(
      z
        .array(
          z
            .string()
            .regex(
              /^event\.impact_prior\.[a-z0-9_]+$/,
              "each kind must be event.impact_prior.<source> (lowercase letters, digits, _)",
            ),
        )
        .min(1, "TASK_IMPACT_PRIOR_KINDS must name at least one kind that is not retired"),
    ),

  // ─── Abuse limits (src/utils/rate-limit.ts) ──────────────────────
  /** Multiplies every request rate limit. 2 doubles them; 0 turns rate
   *  limiting off. For an emergency, without a code change. Empty means 1. */
  RATE_LIMIT_SCALE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().nonnegative().default(1),
  ),
});

const parsed = envSchema.parse(process.env);

export const env = {
  ...parsed,
  CORS_ORIGINS: parsed.CORS_ORIGINS.split(",").map((s) => s.trim()),
};
