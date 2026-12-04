/**
 * How a mail-flood alarm is REPORTED, as opposed to when it fires.
 *
 * The sibling suite injects its own `raise`, so the default reporting path —
 * the one that actually runs in production — had no coverage at all. That is
 * how it shipped at warning level: nothing asserted what reaches GlitchTip
 * (clear #1744).
 *
 * `@sentry/node` is mocked here, so nothing leaves the process.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const captureException = vi.fn();

vi.mock("@sentry/node", () => ({ captureException }));

const { withRecipientFloodAlarm } = await import(
  "../../src/services/messaging/recipient-flood-alarm.js"
);
import type { EmailProvider, SendEmailOptions } from "../../src/services/messaging/types.js";
import { piiRef } from "../../src/utils/log-redact.js";

const msg = (to: string): SendEmailOptions => ({ to, subject: "s", textBody: "t" });

function provider() {
  const inner: EmailProvider = {
    send: vi.fn(async () => true),
    sendBulk: vi.fn(async (ms: SendEmailOptions[]) => ms.map(() => true)),
  };
  // No `raise` override: the real reporting path runs.
  return withRecipientFloodAlarm(inner, { threshold: 2, windowMinutes: 60 });
}

beforeEach(() => {
  captureException.mockClear();
  // Restore first: `vi.spyOn` on an already-spied method hands back the SAME
  // spy, so without this its call history accumulates across tests and the
  // "reports nothing" assertion sees the previous tests' log lines.
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the default alarm report", () => {
  it("reports to GlitchTip at ERROR level", async () => {
    const p = provider();
    for (let i = 0; i < 3; i++) await p.send(msg("ana@example.test"));

    expect(captureException).toHaveBeenCalledTimes(1);
    const [err, opts] = captureException.mock.calls[0]!;
    // The point of this test: a flood is a fault to act on, not an FYI. A
    // warning-level issue lands in GlitchTip but reads as informational, which
    // is how a flood goes unnoticed for a day.
    expect(opts.level).toBe("error");
    expect((err as Error).name).toBe("RecipientMailFlood");
  });

  it("carries the recipient, the count and the sending code", async () => {
    const p = provider();
    for (let i = 0; i < 3; i++) await p.send(msg("ana@example.test"));

    const [err, opts] = captureException.mock.calls[0]!;
    expect(opts.extra).toMatchObject({
      // Hashed: the address itself must not reach GlitchTip or the logs.
      recipient: piiRef("ana@example.test"),
      count: 3,
      threshold: 2,
      windowMinutes: 60,
    });
    // Tagged so GlitchTip can route on it, and so one flood groups as one issue.
    expect(opts.tags.alarm).toBe("recipient_mail_flood");
    expect(opts.tags.sent_by).toBeTruthy();
    // The message names who (as a hash) and how much, for an operator reading the title.
    expect((err as Error).message).toContain(piiRef("ana@example.test"));
    expect((err as Error).message).not.toContain("ana@example.test");
    expect((err as Error).message).toContain("3 emails");
  });

  it("also logs, so it is visible without GlitchTip", async () => {
    // SENTRY_DSN may be unset and GlitchTip may be unreachable; the line still
    // reaches OpenObserve through the container logs.
    const p = provider();
    for (let i = 0; i < 3; i++) await p.send(msg("ana@example.test"));

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(`[MAIL FLOOD] ${piiRef("ana@example.test")} received 3 emails`),
    );
  });

  it("reports nothing below the threshold", async () => {
    const p = provider();
    for (let i = 0; i < 2; i++) await p.send(msg("ana@example.test"));

    expect(captureException).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });
});
