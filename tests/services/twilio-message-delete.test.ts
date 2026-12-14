/**
 * Unit tests for deleting Twilio's copy of a hotline message (clear #1991).
 *
 * Hermetic: `fetch` is injected, so nothing leaves the process. The two
 * properties that matter for the privacy guarantee are covered explicitly —
 * 404 counts as "the copy is gone", and no error text ever carries the
 * reporter's phone number.
 */

import { describe, it, expect, vi } from "vitest";
import {
  deleteTwilioMessage,
  messageSidFromExternalId,
} from "../../src/services/twilio-message-delete.js";

const ACCOUNT_SID = "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const AUTH_TOKEN = "test-auth-token";
const MESSAGE_SID = "MM0123456789abcdef0123456789abcdef";

function fetchReturning(status: number): typeof fetch {
  return vi.fn(async () => new Response(null, { status })) as unknown as typeof fetch;
}

describe("deleteTwilioMessage", () => {
  it("reports a 204 as deleted and calls the Message resource, not the Media subresource", async () => {
    const fetchImpl = fetchReturning(204);
    const result = await deleteTwilioMessage({
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      messageSid: MESSAGE_SID,
      fetchImpl,
    });

    expect(result).toEqual({ status: "deleted" });
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT_SID}/Messages/${MESSAGE_SID}.json`,
    );
    expect(url).not.toContain("/Media");
    expect(init.method).toBe("DELETE");
    const auth = (init.headers as Record<string, string>).Authorization;
    expect(auth).toBe(`Basic ${Buffer.from(`${ACCOUNT_SID}:${AUTH_TOKEN}`).toString("base64")}`);
  });

  it("treats a 404 as already absent, so a replayed delete is idempotent", async () => {
    const result = await deleteTwilioMessage({
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      messageSid: MESSAGE_SID,
      fetchImpl: fetchReturning(404),
    });
    expect(result).toEqual({ status: "already_absent" });
  });

  it("throws on any other status so the caller can retry", async () => {
    await expect(
      deleteTwilioMessage({
        accountSid: ACCOUNT_SID,
        authToken: AUTH_TOKEN,
        messageSid: MESSAGE_SID,
        fetchImpl: fetchReturning(500),
      }),
    ).rejects.toThrow(/HTTP 500/);
  });

  it("says only the MessageSid and the status — the error is the whole message, so nothing else can leak into it", async () => {
    const error = await deleteTwilioMessage({
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      messageSid: MESSAGE_SID,
      fetchImpl: fetchReturning(503),
    }).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));

    // Exact, not a "does not contain a phone number" pattern: a SID is hex
    // and carries long digit runs of its own, so a loose pattern would both
    // false-positive here and miss a handle appended later. Pinning the whole
    // string is what actually forbids a third field.
    expect(error).toBe(`Twilio delete failed for message ${MESSAGE_SID}: HTTP 503`);
    expect(error).not.toContain(ACCOUNT_SID);
    expect(error).not.toContain(AUTH_TOKEN);
  });

  it("accepts an uppercase-hex SID — Twilio documents [0-9a-fA-F]", async () => {
    const upper = "MM0123456789ABCDEF0123456789ABCDEF";
    const result = await deleteTwilioMessage({
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      messageSid: upper,
      fetchImpl: fetchReturning(204),
    });
    expect(result).toEqual({ status: "deleted" });
    expect(messageSidFromExternalId(`whatsapp:+14155238886:${upper}`)).toBe(upper);
  });

  it("refuses a malformed MessageSid instead of building a path from it", async () => {
    const fetchImpl = fetchReturning(204);
    await expect(
      deleteTwilioMessage({
        accountSid: ACCOUNT_SID,
        authToken: AUTH_TOKEN,
        messageSid: "../Accounts/ACother/Messages/MM1",
        fetchImpl,
      }),
    ).rejects.toThrow(/malformed MessageSid/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("messageSidFromExternalId", () => {
  it("reads the SID out of a hotline externalId", () => {
    expect(messageSidFromExternalId(`whatsapp:+14155238886:${MESSAGE_SID}`)).toBe(MESSAGE_SID);
  });

  it("returns null for another transport's id", () => {
    expect(messageSidFromExternalId("whatsapp:+14155238886:wamid.HBgLMjQ5OTEyMzQ1Ng")).toBeNull();
  });

  it("returns null for a group export's content-hash id", () => {
    expect(messageSidFromExternalId("whatsapp:120363000000000000@g.us:9f86d081884c7d65")).toBeNull();
  });
});
