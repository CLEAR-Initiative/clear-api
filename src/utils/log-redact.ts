import { createHash } from "node:crypto";

/**
 * A stable, non-reversible stand-in for an email address or phone number in
 * logs and error reports. Use it wherever a log line would otherwise print a
 * recipient; prefer a user id when one is to hand.
 *
 * The value is the first 12 hex characters of SHA-256 over the trimmed,
 * lower-cased input, prefixed `sha256:`. To find the user behind a hash:
 *
 *   SELECT id, email FROM "user"
 *   WHERE encode(sha256(convert_to(lower(trim(email)), 'UTF8')), 'hex') LIKE '<12 hex>%';
 */
export function piiRef(value: string | null | undefined): string {
  if (!value) return "sha256:none";
  const digest = createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
  return `sha256:${digest.slice(0, 12)}`;
}

const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Replace every email address inside free text (a provider error message, a
 * response body) with its `piiRef`. Mail providers echo the recipient in
 * their errors ("550 5.1.1 <ana@example.org>: Recipient address rejected"),
 * and those messages end up in logs.
 */
export function redactEmails(text: string): string {
  return text.replace(EMAIL_IN_TEXT, (m) => piiRef(m));
}
