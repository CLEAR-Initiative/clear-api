/**
 * Shared normaliser for the durable error text stored on a groundMessages
 * row (`enrichError`, `transcribeError`, `transportDeleteError`).
 *
 * Lives on its own because two callers need the identical treatment and a
 * second copy of it is a privacy bug waiting to happen: the GraphQL
 * mutation `markGroundMessagesFailed` (resolvers/ground.resolver.ts) and the
 * hotline transport-delete sweeper (services/hotline-transport-delete.ts).
 */

import { redactPhoneNumbers } from "./whatsapp-export.js";

/** A stored error is a human-readable breadcrumb, not a log sink — it can
 * arrive as a whole HTTP body or a stack and only needs to tell a reviewer
 * why the stage failed. */
export const FAILURE_ERROR_MAX_CHARS = 500;

/**
 * Exception text can echo message content (a transcript, a rejected input)
 * or, on the hotline, a transport handle, so it gets the same phone
 * redaction as `text` — no phone number is ever stored. Redacted BEFORE
 * truncation so a cut cannot leave a partial number the pattern no longer
 * matches.
 */
export function failureErrorText(error: string): string {
  const redacted = redactPhoneNumbers(error);
  return redacted.length > FAILURE_ERROR_MAX_CHARS
    ? `${redacted.slice(0, FAILURE_ERROR_MAX_CHARS - 1)}…`
    : redacted;
}
