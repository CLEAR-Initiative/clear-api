/**
 * Delete Twilio's copy of a hotline message (Exponential ticket #1991).
 *
 * Twilio holds the sender's real phone number next to the text and media until
 * we delete it. Deleting a Message deletes its Media with it (Twilio changed
 * this in October 2020), so this is one request rather than 1 + N + 1 — the one
 * documented exception is media shared with another Message, which an inbound
 * hotline attachment never is.
 *
 * Twilio keeps message bodies in its backups for up to 30 days after a delete.
 * This removes the live copy and closes console and API access; it is not
 * erasure.
 *
 * Raw fetch, no `twilio` SDK — the same choice services/twilio-signature.ts
 * made, for the same reason.
 */

export const TWILIO_DELETE_TIMEOUT_MS = 8_000;

const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";

/** Twilio documents the pattern as `[0-9a-fA-F]{32}`. Being stricter would read
 * a valid uppercase SID as another transport's id and leave its copy at Twilio
 * forever; it buys nothing, since traversal needs a slash or a dot. */
const MESSAGE_SID_RE = /^[A-Z]{2}[0-9a-fA-F]{32}$/;

export type TwilioDeleteOutcome =
  | { status: "deleted" }
  /** 404: already gone, so the caller records the same marker as a delete. */
  | { status: "already_absent" };

export interface TwilioMessageDeleteOptions {
  accountSid: string;
  authToken: string;
  /** Recoverable from a stored row's externalId, which is how the sweeper gets
   * it without keeping a second copy of the id. */
  messageSid: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Throws on anything but 204/200/404 so the caller can retry. The thrown
 * message carries the MessageSid and the status; the reporter's handle is not
 * a parameter, so it cannot reach a log line from here.
 */
export async function deleteTwilioMessage(
  options: TwilioMessageDeleteOptions,
): Promise<TwilioDeleteOutcome> {
  const { accountSid, authToken, messageSid } = options;
  if (!MESSAGE_SID_RE.test(messageSid)) {
    throw new Error(`refusing to delete: malformed MessageSid ${JSON.stringify(messageSid)}`);
  }
  const doFetch = options.fetchImpl ?? fetch;
  const credentials = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
  const response = await doFetch(
    `${TWILIO_API_BASE}/Accounts/${encodeURIComponent(accountSid)}/Messages/${messageSid}.json`,
    {
      method: "DELETE",
      headers: { Authorization: `Basic ${credentials}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? TWILIO_DELETE_TIMEOUT_MS),
    },
  );
  if (response.status === 204 || response.status === 200) return { status: "deleted" };
  if (response.status === 404) return { status: "already_absent" };
  throw new Error(`Twilio delete failed for message ${messageSid}: HTTP ${response.status}`);
}

/** The MessageSid inside `whatsapp:{transportId}:{MessageSid}`, or null when the
 * id is not that shape. Split from the right. */
export function messageSidFromExternalId(externalId: string): string | null {
  const sid = externalId.slice(externalId.lastIndexOf(":") + 1);
  return MESSAGE_SID_RE.test(sid) ? sid : null;
}
