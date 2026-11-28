/**
 * The registry wraps the email provider in the mail-flood alarm.
 *
 * This is the test that makes the design claim real. The alarm's own tests
 * exercise the wrapper directly; nothing there proves the wrapper is actually
 * in the path that the service's 16 senders use. If this breaks, every alarm
 * test still passes and no alarm is ever raised in production (clear #1744).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const original = { ...process.env };

async function loadRegistry(providerName: string) {
  vi.resetModules();
  process.env.EMAIL_PROVIDER = providerName;
  const registry = await import("../../src/services/messaging/registry.js");
  registry.resetProviders();
  return registry;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  process.env = { ...original };
});

describe("getEmailProvider", () => {
  it("returns a provider wrapped in the flood alarm, not the bare one", async () => {
    const { getEmailProvider } = await loadRegistry("smtp");
    const { SMTPEmailProvider } = await import("../../src/services/messaging/providers/smtp.js");

    const provider = await getEmailProvider();

    // The wrapper is a plain object with send/sendBulk; the bare provider is a
    // class instance. If the wrapping is ever removed this flips.
    expect(provider).not.toBeInstanceOf(SMTPEmailProvider);
    expect(typeof provider.send).toBe("function");
    expect(typeof provider.sendBulk).toBe("function");
  });

  it("leaves the Null provider bare, so a disabled deployment raises no alarms", async () => {
    // It exists to send nothing. Counting mail nobody received would alarm
    // about a flood that did not happen — including in the test suite, which
    // forces this provider.
    const { getEmailProvider } = await loadRegistry("none");
    const { NullEmailProvider } = await import(
      "../../src/services/messaging/providers/null-email.js"
    );

    const provider = await getEmailProvider();

    expect(provider).toBeInstanceOf(NullEmailProvider);
  });

  it("still caches one instance per process", async () => {
    const { getEmailProvider } = await loadRegistry("smtp");
    const [a, b] = await Promise.all([getEmailProvider(), getEmailProvider()]);
    // One shared instance is what makes a single in-process counter see every
    // sender's mail.
    expect(a).toBe(b);
  });

  it("counts through the wrapper when a real send happens", async () => {
    const { getEmailProvider } = await loadRegistry("none");
    // The Null provider is unwrapped, so prove the wrapping end-to-end with a
    // wrapper built over it directly: a send reaches the inner provider and
    // the alarm fires on the burst.
    const { withRecipientFloodAlarm } = await import(
      "../../src/services/messaging/recipient-flood-alarm.js"
    );
    const inner = await getEmailProvider();
    const sendSpy = vi.spyOn(inner, "sendBulk");
    const alarms: unknown[] = [];
    const wrapped = withRecipientFloodAlarm(inner, {
      threshold: 1,
      raise: (a) => alarms.push(a),
    });

    await wrapped.sendBulk([
      { to: "ana@example.test", subject: "s", textBody: "t" },
      { to: "ana@example.test", subject: "s", textBody: "t" },
    ]);

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(alarms).toHaveLength(1);
  });
});
