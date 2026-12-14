/**
 * Delete Twilio's own copy of a hotline message (Exponential ticket #1991).
 *
 * WHY THIS EXISTS. Twilio keeps a full copy of every inbound hotline
 * message — the sender's real phone number next to the text and the media —
 * until we delete it through its API. Our ingest copies the media to S3 and
 * persists a pseudonymised row (services/hotline-ingest.ts never stores the
 * handle), so after ingest Twilio is the ONLY place that holds a reporter's
 * real number beside what they reported. Found in the hotline privacy review
 * of 5 Nov 2026.
 *
 * ONE CALL, NOT TWO. Deleting a Message also deletes its Media: Twilio
 * changed this in October 2020 ("Message media deletion along with message
 * deletion"), and the Message resource docs state that a delete removes the
 * Media and MessageFeedback subresources with it. The one documented
 * exception is a media file shared with another Message on the account,
 * which an inbound hotline attachment never is — each arrives on exactly one
 * message. So the ticket's suggested "delete each media, then the message"
 * is one request, not 1 + N + 1, and the retry sweeper needs no media
 * listing to do the same work.
 *
 * WHAT DELETION DOES NOT DO. Twilio's own documentation says message bodies
 * may persist for up to 30 days in its database backups after a delete. This
 * removes the live copy and stops it being readable through the console or
 * the API; it is not an instant erasure, and the console's retention setting
 * is the other half (a human task on the ticket).
 *
 * NO PHONE NUMBERS IN ERRORS. Every failure here is described by MessageSid
 * and HTTP status only. The sender's handle is deliberately not a parameter:
 * it cannot leak into a log line from code that never receives it.
 *
 * Raw fetch, no `twilio` SDK — the same choice services/twilio-signature.ts
 * made and for the same reason: this one request would be its only use.
 */

/** Per-request budget. The inline caller runs inside Twilio's ~15s webhook
 * window after it has already answered, and the sweeper runs a batch, so a
 * stalled delete must fail rather than hold either one open. */
export const TWILIO_DELETE_TIMEOUT_MS = 8_000;

const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";

/** Twilio message SIDs are "MM"/"SM" + 32 hex. Checked before the request so a
 * malformed id cannot build a path that reaches another resource.
 *
 * Hex is case-INSENSITIVE because Twilio documents the pattern as
 * `[0-9a-fA-F]{32}`. Being stricter than the documented contract buys no
 * safety — traversal is already impossible without `/` or `.` — and costs the
 * thing this module exists for: an uppercase SID would be read as another
 * transport's id, marked foreign, and its copy left at Twilio forever. */
const MESSAGE_SID_RE = /^[A-Z]{2}[0-9a-fA-F]{32}$/;

export type TwilioDeleteOutcome =
  /** 204 — the copy is gone. */
  | { status: "deleted" }
  /** 404 — already gone (a replayed delete, or deleted in the console).
   * Idempotent: the caller records the same marker as for a delete. */
  | { status: "already_absent" };

export interface TwilioMessageDeleteOptions {
  accountSid: string;
  authToken: string;
  /** Twilio MessageSid. Recoverable from a stored hotline row's externalId
   * (`whatsapp:{transportId}:{MessageSid}`), which is how the retry sweeper
   * gets it without keeping a second copy of the id. */
  messageSid: string;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Delete one message (and, by cascade, its media) at Twilio.
 *
 * Resolves on 204 and on 404 — both mean Twilio no longer holds the copy,
 * and the caller treats them identically. Throws on anything else so the
 * caller records the failure and tries again later; the thrown message
 * carries the MessageSid and the status, never the reporter's number.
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

/**
 * The MessageSid inside a hotline `externalId`
 * (`whatsapp:{transportId}:{MessageSid}`), or null when the id does not have
 * that shape. Split from the RIGHT: the transportId is a phone number and
 * never contains ":", but reading the last segment is correct even if a
 * future transport's id does.
 */
export function messageSidFromExternalId(externalId: string): string | null {
  const sid = externalId.slice(externalId.lastIndexOf(":") + 1);
  return MESSAGE_SID_RE.test(sid) ? sid : null;
}
