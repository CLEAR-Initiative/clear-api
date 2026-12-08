import type { ExpressContextFunctionArgument } from "@as-integrations/express5";
import type { PrismaClient } from "./generated/prisma/client.js";
import { prisma } from "./lib/prisma.js";
import type { Session, User } from "./lib/auth.js";
import { resolveRequestAuthOnce, type AuthMethod } from "./utils/request-auth.js";
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  pickAcceptLanguage,
  type Locale,
} from "./utils/locales.js";
import {
  createTranslationLoader,
  type TranslationLoader,
} from "./utils/translation-loader.js";
import {
  createRepresentativePointLoader,
  type RepresentativePointLoader,
} from "./utils/representative-point-loader.js";
import { enqueueTranslationDurable } from "./services/translation-queue.js";
import { resolveSignalScope, type SignalScope } from "./utils/signal-access.js";
import type { KeyScopes } from "./utils/api-key-scopes.js";

export interface Context {
  prisma: PrismaClient;
  user: User | null;
  session: Session | null;
  authMethod: AuthMethod;
  /**
   * The scopes of the caller's API key (ADR-0027); `null` for a session. A key
   * without `full` is refused on every mutation (resolvers/index.ts). A read
   * that needs a resource scope checks it with `keyHasScope`.
   */
  keyScopes: KeyScopes;
  /**
   * The request came from clear-mvp's CLEAR Agent: it carried the `agent`
   * service user's key in `X-Clear-Agent-Key` on top of the user's session.
   * Only the Agent may write Conversations; `user` is still the end user.
   */
  viaAgent: boolean;
  /**
   * Active locale for this request. Drives translation overlays in
   * resolvers and is fixed for the request's lifetime — switching
   * languages requires a new request.
   */
  locale: Locale;
  /**
   * Per-request batched loader for translation rows. `load()` returns
   * null when no translation exists for the active locale, letting the
   * resolver fall through to canonical English. Short-circuits to a
   * no-op when locale === "en".
   */
  translationLoader: TranslationLoader;
  /**
   * Per-request batched loader for an event's representative marker point
   * (its first signal's location). Keyed by eventId so a page of events
   * costs two queries, not 2·N. Used by Event.representativePoint and
   * Alert.representativePoint.
   */
  representativePointLoader: RepresentativePointLoader;
  /**
   * What Signals this caller may see, decided once per request.
   *
   * `full` for app users and service roles; `restricted` (to a granted set of
   * data sources, possibly empty) for an API-only developer. Every
   * `prisma.signals` read must narrow with `withSignalScope(...)` — see
   * `utils/signal-access.ts`.
   */
  signalScope: SignalScope;
}

/**
 * Resolve the active locale from (in priority order):
 *   1. `NEXT_LOCALE` cookie value (forwarded by clear-mvp's BFF).
 *   2. The authenticated user's stored `language` preference.
 *   3. The request's `Accept-Language` header (first supported match).
 *   4. DEFAULT_LOCALE ("en").
 *
 * Why the cookie wins over `user.language`: Better Auth's cookieCache
 * (5 min TTL) can serve a stale user object after a profile-edit
 * mutation, so reading `user.language` would lag the UI for up to
 * 5 minutes after the user switches language. The frontend updates
 * the NEXT_LOCALE cookie synchronously via /api/locale on every
 * language change, so trusting it gives instant feedback while
 * `user.language` keeps acting as the durable fallback for
 * unauthenticated callers (M2M API-key requests, etc.).
 */
function resolveLocale(
  user: User | null,
  nextLocaleCookie: string | null,
  acceptLanguage: string | null,
): Locale {
  if (isSupportedLocale(nextLocaleCookie)) return nextLocaleCookie;
  const fromUser = user?.language;
  if (isSupportedLocale(fromUser)) return fromUser;
  return pickAcceptLanguage(acceptLanguage) ?? DEFAULT_LOCALE;
}

/**
 * Pull a single cookie's value out of the raw `Cookie:` request header.
 * Kept inline rather than pulling in a parser dep — the format is
 * simple and we only ever look for one cookie at a time.
 */
function readCookie(rawHeader: string | string[] | undefined, name: string): string | null {
  const header = Array.isArray(rawHeader) ? rawHeader.join("; ") : (rawHeader ?? "");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("=") ?? "");
  }
  return null;
}

export async function createContext(
  args: ExpressContextFunctionArgument,
): Promise<Context> {
  const { user, session, authMethod, keyScopes, viaAgent } = await resolveRequestAuthOnce(args.req);

  // Express normalises headers to lowercase string|string[]. Take the
  // first value if multi-valued — every reasonable client sends a
  // single Accept-Language header anyway.
  const rawAccept = args.req.headers["accept-language"];
  const acceptLanguage =
    Array.isArray(rawAccept) ? (rawAccept[0] ?? null) : (rawAccept ?? null);
  // NEXT_LOCALE comes from clear-mvp's BFF (next-intl's cookie). Wins
  // over user.language so a profile-edit takes effect immediately
  // even while Better Auth's 5-min cookieCache still serves the old
  // user object.
  const nextLocaleCookie = readCookie(args.req.headers["cookie"], "NEXT_LOCALE");
  // x-force-locale opt-out: when set, override the normal resolution
  // and pin the request to whatever locale the caller asked for.
  // Used by clear-mvp's signals.get to force canonical English on
  // signal detail (translation overhead at non-English locales was
  // wedging the page through the SSH tunnel; product chose to leave
  // signal detail in English regardless of user locale).
  const forceHeaderRaw = args.req.headers["x-force-locale"];
  const forceLocaleHeader = Array.isArray(forceHeaderRaw)
    ? forceHeaderRaw[0]
    : forceHeaderRaw;
  const locale = isSupportedLocale(forceLocaleHeader)
    ? forceLocaleHeader
    : resolveLocale(user, nextLocaleCookie, acceptLanguage);

  const signalScope = await resolveSignalScope(prisma, user);

  return {
    prisma,
    user,
    session,
    authMethod,
    keyScopes,
    signalScope,
    viaAgent,
    locale,
    translationLoader: createTranslationLoader(
      prisma,
      locale,
      // On a translation miss, drop a row into the durable translation_queue
      // (the Dagster drain path) for the active locale. Fire-and-forget: the
      // current request still returns canonical English immediately. Skipped
      // entirely for the canonical locale — the loader short-circuits for "en"
      // too, but being explicit here saves a closure alloc on every English read.
      locale === DEFAULT_LOCALE
        ? undefined
        : (entityType, entityId) =>
            enqueueTranslationDurable(prisma, entityType, entityId, locale),
    ),
    representativePointLoader: createRepresentativePointLoader(prisma, locale),
  };
}
