import { GraphQLError } from "graphql";
import { isPlatformAdmin } from "./auth-guard.js";

/**
 * API key scopes (ADR-0027).
 *
 * What a key may do is what its owner's role allows AND what its scopes
 * allow. A scope removes power; it never adds any.
 *
 * A session has no scopes: `KeyScopes` is `null` for a person in the app, and
 * every check here lets `null` through.
 */

/** The key behaves as keys did before scopes: the owner's full role. */
export const SCOPE_FULL = "full";

/** The key reads and cannot write. */
export const SCOPE_READ = "read";

/** The key may call the `feedbacks` list query. Needs an `admin` owner. */
export const SCOPE_FEEDBACK_READ = "feedback:read";

/** Every scope a key can hold. */
export const KNOWN_SCOPES: readonly string[] = [SCOPE_FULL, SCOPE_READ, SCOPE_FEEDBACK_READ];

/** Resource scopes that only a key of an `admin` account can hold. */
const ADMIN_ONLY_SCOPES: ReadonlySet<string> = new Set([SCOPE_FEEDBACK_READ]);

/** What a key gets when the caller names no scopes. */
export const DEFAULT_SCOPES: readonly string[] = [SCOPE_FULL];

/** The scopes of the key on this request; `null` when there is no key. */
export type KeyScopes = readonly string[] | null;

/** May this request write? A session may; a key needs `full`. */
export function keyCanWrite(scopes: KeyScopes): boolean {
  return scopes == null || scopes.includes(SCOPE_FULL);
}

/** Does this request hold `scope`? A session and a full key hold every scope. */
export function keyHasScope(scopes: KeyScopes, scope: string): boolean {
  return scopes == null || scopes.includes(SCOPE_FULL) || scopes.includes(scope);
}

export const READ_ONLY_KEY_MESSAGE =
  "This API key is read-only. Use a key with the 'full' scope to make changes.";

/** Throw FORBIDDEN when the request's key may not write. */
export function requireWritableKey(scopes: KeyScopes): void {
  if (keyCanWrite(scopes)) return;
  throw new GraphQLError(READ_ONLY_KEY_MESSAGE, {
    extensions: { code: "FORBIDDEN", subCode: "READ_ONLY_KEY" },
  });
}

/**
 * Check the scopes asked for on a new key and return them in a fixed order.
 *
 * - no list: `["full"]`;
 * - `full` stands alone, because it already holds every other scope;
 * - any other list must hold `read`;
 * - an admin-only scope needs an `admin` owner.
 */
export function resolveNewKeyScopes(
  requested: readonly string[] | null | undefined,
  owner: { role?: string | null },
): string[] {
  if (requested === null || requested === undefined) return [...DEFAULT_SCOPES];

  const unique = [...new Set(requested)];
  const unknown = unique.filter((s) => !KNOWN_SCOPES.includes(s));
  if (unknown.length > 0) {
    throw badInput(`Unknown scope: ${unknown.join(", ")}. Use one of: ${KNOWN_SCOPES.join(", ")}.`);
  }
  if (unique.length === 0) {
    throw badInput("Give at least one scope, or leave scopes out for a full key.");
  }
  if (unique.includes(SCOPE_FULL)) {
    if (unique.length > 1) {
      throw badInput("'full' already holds every scope. Use it alone.");
    }
    return [SCOPE_FULL];
  }
  if (!unique.includes(SCOPE_READ)) {
    throw badInput("A key without 'full' must hold 'read'.");
  }
  const adminOnly = unique.filter((s) => ADMIN_ONLY_SCOPES.has(s));
  if (adminOnly.length > 0 && !isPlatformAdmin(owner)) {
    throw new GraphQLError(`Only an admin account can hold: ${adminOnly.join(", ")}.`, {
      extensions: { code: "FORBIDDEN" },
    });
  }
  return KNOWN_SCOPES.filter((s) => unique.includes(s));
}

function badInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: "BAD_USER_INPUT" } });
}

/**
 * Throw FORBIDDEN when the request's key does not hold `scope`.
 *
 * Call it after the role check: the role is the ceiling, and the scope only
 * narrows it. A session and a full key pass.
 */
export function requireKeyScope(scopes: KeyScopes, scope: string): void {
  if (keyHasScope(scopes, scope)) return;
  throw new GraphQLError(`This API key needs the '${scope}' scope.`, {
    extensions: { code: "FORBIDDEN", subCode: "MISSING_SCOPE", scope },
  });
}
