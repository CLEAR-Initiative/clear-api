/**
 * Shared normaliser for the error text stored on a groundMessages row
 * (`enrichError`, `transcribeError`, `transportDeleteError`). Shared because a
 * second copy of a redaction helper is a privacy bug waiting to happen.
 */

import { redactPhoneNumbers } from "./whatsapp-export.js";

export const FAILURE_ERROR_MAX_CHARS = 500;

/** Redacted BEFORE truncation, so a cut cannot leave a partial number the
 * pattern no longer matches. */
export function failureErrorText(error: string): string {
  const redacted = redactPhoneNumbers(error);
  return redacted.length > FAILURE_ERROR_MAX_CHARS
    ? `${redacted.slice(0, FAILURE_ERROR_MAX_CHARS - 1)}…`
    : redacted;
}
