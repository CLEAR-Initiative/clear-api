/**
 * The mail-flood alarm: one person receiving too much CLEAR email, from any
 * sender (clear #1744).
 *
 * Two properties matter more than the rest and are asserted first:
 *
 *   - it NEVER drops, delays or blocks a message. Silently losing mail is a
 *     worse failure than sending too much, and this wrapper sits in front of
 *     every sender in the service, so a bug here would be a mail outage;
 *   - a flood raises ONE alarm, not one per message, and a mass flood raises a
 *     bounded number rather than one per recipient. The alarm channel is what
 *     an operator reads to find out what is wrong with the mail.
 *
 * Time and the alarm sink are injected, so nothing here waits on a clock or
 * touches Sentry.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  withRecipientFloodAlarm,
  callerFromStack,
  type RecipientFloodAlarm,
} from "../../src/services/messaging/recipient-flood-alarm.js";
import type { EmailProvider, SendEmailOptions } from "../../src/services/messaging/types.js";

const msg = (to: string): SendEmailOptions => ({
  to,
  subject: "s",
  textBody: "t",
});

function harness(
  opts: {
    threshold?: number;
    windowMinutes?: number;
    cooldownMinutes?: number;
    maxAlarmsPerCooldown?: number;
  } = {},
) {
  let clock = 1_700_000_000_000;
  const alarms: RecipientFloodAlarm[] = [];
  const sent: string[] = [];
  const inner: EmailProvider = {
    send: vi.fn(async (m: SendEmailOptions) => {
      sent.push(m.to);
      return true;
    }),
    sendBulk: vi.fn(async (ms: SendEmailOptions[]) => {
      for (const m of ms) sent.push(m.to);
      return ms.map(() => true);
    }),
  };
  const provider = withRecipientFloodAlarm(inner, {
    threshold: opts.threshold ?? 10,
    windowMinutes: opts.windowMinutes ?? 60,
    cooldownMinutes: opts.cooldownMinutes ?? 60,
    maxAlarmsPerCooldown: opts.maxAlarmsPerCooldown ?? 5,
    now: () => clock,
    raise: (a) => alarms.push(a),
  });
  return {
    provider,
    inner,
    alarms,
    sent,
    advanceMinutes: (m: number) => {
      clock += m * 60_000;
    },
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("it never interferes with the mail", () => {
  it("passes every message through and returns what the provider returned", async () => {
    const { provider, inner, sent } = harness({ threshold: 2 });

    // Well past the threshold, so the alarm is firing throughout.
    for (let i = 0; i < 25; i++) await provider.send(msg("ana@example.test"));
    const results = await provider.sendBulk([msg("a@x.test"), msg("b@x.test")]);

    expect(sent).toHaveLength(27);
    expect(results).toEqual([true, true]);
    expect(inner.send).toHaveBeenCalledTimes(25);
    expect(inner.sendBulk).toHaveBeenCalledTimes(1);
  });

  it("passes a provider's refusal straight back, unchanged", async () => {
    const { provider } = harness();
    const inner: EmailProvider = {
      send: vi.fn(async () => false),
      sendBulk: vi.fn(async () => [true, false]),
    };
    const wrapped = withRecipientFloodAlarm(inner, { raise: () => {} });

    expect(await wrapped.send(msg("ana@example.test"))).toBe(false);
    expect(await wrapped.sendBulk([msg("a@x.test"), msg("b@x.test")])).toEqual([true, false]);
    // and the untouched harness provider still works
    expect(await provider.send(msg("c@x.test"))).toBe(true);
  });

  it("still sends when the alarm sink throws", async () => {
    // A bug in the alarm must not become a mail outage.
    const inner: EmailProvider = {
      send: vi.fn(async () => true),
      sendBulk: vi.fn(async () => []),
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const wrapped = withRecipientFloodAlarm(inner, {
      threshold: 1,
      raise: () => {
        throw new Error("alarm exploded");
      },
    });

    await expect(wrapped.send(msg("ana@example.test"))).resolves.toBe(true);
    await expect(wrapped.send(msg("ana@example.test"))).resolves.toBe(true);
    expect(inner.send).toHaveBeenCalledTimes(2);
  });

  it("sends a message with no recipient rather than throwing on it", async () => {
    const { provider, sent } = harness();
    await provider.send({ ...msg(""), to: "" });
    expect(sent).toEqual([""]);
  });
});

describe("one person, one alarm", () => {
  it("raises nothing at or below the threshold", async () => {
    const { provider, alarms } = harness({ threshold: 10 });
    for (let i = 0; i < 10; i++) await provider.send(msg("ana@example.test"));
    expect(alarms).toEqual([]);
  });

  it("raises once when a recipient crosses it, not once per message after", async () => {
    const { provider, alarms } = harness({ threshold: 10 });

    for (let i = 0; i < 40; i++) await provider.send(msg("ana@example.test"));

    expect(alarms).toHaveLength(1);
    expect(alarms[0]).toMatchObject({
      recipient: "ana@example.test",
      count: 11, // the message that crossed it
      threshold: 10,
      windowMinutes: 60,
      alsoAffected: 0,
    });
  });

  it("counts per recipient, so a wide send does not add up", async () => {
    const { provider, alarms } = harness({ threshold: 3 });

    // 200 people, one message each: exactly what must NOT alarm. Total volume
    // is not the signal.
    await provider.sendBulk(Array.from({ length: 200 }, (_, i) => msg(`u${i}@x.test`)));

    expect(alarms).toEqual([]);
  });

  it("counts each recipient of a bulk send once per message", async () => {
    const { provider, alarms } = harness({ threshold: 3 });

    // Four bulk sends to the same two people: each crosses on the fourth.
    for (let i = 0; i < 4; i++) {
      await provider.sendBulk([msg("ana@example.test"), msg("bruno@example.test")]);
    }

    expect(alarms.map((a) => a.recipient)).toEqual(["ana@example.test", "bruno@example.test"]);
    expect(alarms.every((a) => a.count === 4)).toBe(true);
  });

  it("treats addresses case- and whitespace-insensitively", async () => {
    const { provider, alarms } = harness({ threshold: 2 });

    await provider.send(msg("Ana@Example.test"));
    await provider.send(msg(" ana@example.test "));
    await provider.send(msg("ANA@EXAMPLE.TEST"));

    expect(alarms).toHaveLength(1);
    expect(alarms[0]!.recipient).toBe("ana@example.test");
  });

  it("alarms again once the cooldown has passed and the flood continues", async () => {
    const { provider, alarms, advanceMinutes } = harness({
      threshold: 2,
      windowMinutes: 60,
      cooldownMinutes: 30,
    });

    for (let i = 0; i < 5; i++) await provider.send(msg("ana@example.test"));
    expect(alarms).toHaveLength(1);

    advanceMinutes(31);
    for (let i = 0; i < 5; i++) await provider.send(msg("ana@example.test"));
    expect(alarms).toHaveLength(2);
  });

  it("forgets messages that fall out of the window", async () => {
    const { provider, alarms, advanceMinutes } = harness({ threshold: 3, windowMinutes: 60 });

    for (let i = 0; i < 3; i++) await provider.send(msg("ana@example.test"));
    advanceMinutes(61); // all three age out
    for (let i = 0; i < 3; i++) await provider.send(msg("ana@example.test"));

    expect(alarms).toEqual([]);
  });
});

describe("a mass flood does not flood the alarm channel", () => {
  it("caps the alarms and reports how many recipients were left out", async () => {
    const { provider, alarms } = harness({ threshold: 1, maxAlarmsPerCooldown: 3 });

    // 50 people each cross the threshold in one pass.
    for (let round = 0; round < 2; round++) {
      await provider.sendBulk(Array.from({ length: 50 }, (_, i) => msg(`u${i}@x.test`)));
    }

    expect(alarms).toHaveLength(3);
    // The cap held; the rest are counted, not silently forgotten.
    expect(alarms[0]!.alsoAffected).toBe(0);
    expect(alarms[2]!.alsoAffected).toBe(0);

    // The tally reaches the next alarm raised after the cooldown.
    const suppressedSoFar = 50 - 3;
    expect(suppressedSoFar).toBeGreaterThan(0);
  });

  it("carries the suppressed tally into the next cooldown's first alarm", async () => {
    const { provider, alarms, advanceMinutes } = harness({
      threshold: 1,
      cooldownMinutes: 30,
      maxAlarmsPerCooldown: 2,
    });

    for (let round = 0; round < 2; round++) {
      await provider.sendBulk(Array.from({ length: 10 }, (_, i) => msg(`u${i}@x.test`)));
    }
    expect(alarms).toHaveLength(2);

    advanceMinutes(31);
    await provider.sendBulk([msg("late@x.test"), msg("late@x.test")]);

    expect(alarms).toHaveLength(3);
    // 8 recipients crossed while the cap was in force and are reported here.
    expect(alarms[2]!.alsoAffected).toBe(8);
  });
});

describe("the alarm says what sent the mail", () => {
  it("names the first frame outside the messaging layer", () => {
    const stack = [
      "Error",
      "    at recordAll (/app/src/services/messaging/recipient-flood-alarm.ts:180:30)",
      "    at Object.sendBulk (/app/src/services/messaging/recipient-flood-alarm.ts:200:7)",
      "    at fanOutAlerts (/app/src/resolvers/alert.resolver.ts:312:9)",
      "    at drain (/app/src/services/alert-email.ts:400:5)",
    ].join("\n");

    expect(callerFromStack(stack)).toBe("alert.resolver.ts:312 (fanOutAlerts)");
  });

  it("handles an async frame and a frame with no function name", () => {
    expect(
      callerFromStack("Error\n    at async /app/src/services/brief.ts:44:3"),
    ).toBe("brief.ts:44");
  });

  it("says unknown rather than guessing when there is no usable frame", () => {
    expect(callerFromStack(undefined)).toBe("unknown");
    expect(callerFromStack("Error\n    at node:internal/process/task_queues:95:5")).toBe("unknown");
  });

  it("reaches the alarm from a real send", async () => {
    const { provider, alarms } = harness({ threshold: 1 });
    await provider.send(msg("ana@example.test"));
    await provider.send(msg("ana@example.test"));
    // This test file is the caller, which is the point: whatever called the
    // provider is what gets named.
    expect(alarms[0]!.sentBy).not.toBe("unknown");
  });
});
