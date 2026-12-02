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

/** Plain (`ana@x.org`) and quoted (`"ana b"@x.org`) local parts. */
const EMAIL_IN_TEXT = /(?:"[^"\r\n]+"|[A-Za-z0-9._%+-]+)@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replace every email address inside free text (a provider error message, a
 * response body) with its `piiRef`. Mail providers echo the recipient in
 * their errors ("550 5.1.1 <ana@example.org>: Recipient address rejected"),
 * and those messages end up in logs.
 *
 * Pass the addresses you know are involved (the recipient) as `known`: they
 * are replaced first, whatever their shape, so an address the pattern does
 * not recognise still cannot leak.
 */
export function redactEmails(text: string, ...known: Array<string | null | undefined>): string {
  let out = text;
  for (const address of known) {
    if (!address) continue;
    out = out.replace(new RegExp(escapeRegExp(address.trim()), "gi"), piiRef(address));
  }
  return out.replace(EMAIL_IN_TEXT, (m) => piiRef(m));
}
