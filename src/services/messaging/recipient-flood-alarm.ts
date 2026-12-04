/**
 * Alarm when one person is being buried in CLEAR email, whatever sent it.
 *
 * On 2026-11-28 a Dagster run raised 48 alerts in 3.7 seconds and each fanned
 * out its own email to every matching subscriber. The first anyone knew was a
 * person looking at their inbox (clear #1731 fixed that path; clear #1744 is
 * this alarm). Nothing watched how much mail one address was receiving.
 *
 * It counts per RECIPIENT, not in total. Total volume is the wrong signal and
 * is deliberately not measured: a large legitimate Brief to a long recipient
 * list is fine, and a thousand messages spread one each over a thousand people
 * is fine. What hurts is one inbox filling up, and that threshold is stable no
 * matter how many subscribers exist or how much the system sends.
 *
 * It wraps the provider the registry hands out, so every sender is covered —
 * 16 call sites across 14 files today, and anything added later without being
 * told about this. Instrumenting the call sites would cover today's and miss
 * tomorrow's.
 *
 * It never drops, delays or blocks a message. Silently losing mail is a worse
 * failure than sending too much, and reducing volume is clear #1731's job.
 */

import * as Sentry from "@sentry/node";
import { env } from "../../utils/env.js";
import type { EmailProvider, SendEmailOptions } from "./types.js";
import { piiRef } from "../../utils/log-redact.js";

/** Send times for one recipient, newest last, trimmed to the window. */
type Hits = number[];

export interface FloodAlarmOptions {
  /** More than this many messages to one address in the window ⇒ alarm. */
  threshold?: number;
  windowMinutes?: number;
  /** An alarmed recipient is not alarmed again until this expires. */
  cooldownMinutes?: number;
  /**
   * Most alarms raised per cooldown, however many recipients cross. A burst
   * that floods 200 people must not raise 200 alerts — the alarm channel is
   * the thing an operator reads to find out what is wrong with the mail.
   */
  maxAlarmsPerCooldown?: number;
  /** Injectable for tests. */
  now?: () => number;
  /** Injectable for tests; defaults to GlitchTip via Sentry + a log line. */
  raise?: (alarm: RecipientFloodAlarm) => void;
}

export interface RecipientFloodAlarm {
  /** The address that crossed the threshold. */
  recipient: string;
  /** Messages it received inside the window, including the one just sent. */
  count: number;
  windowMinutes: number;
  threshold: number;
  /** Best guess at the code that sent this message. */
  sentBy: string;
  /** Recipients suppressed by `maxAlarmsPerCooldown` since the last alarm. */
  alsoAffected: number;
}

/** Frames inside the messaging layer say nothing about who asked for the send. */
const INTERNAL_FRAME = /\/services\/messaging\//;
/** Runtime and dependency frames are not the caller either. */
const NOT_APP_FRAME = /node_modules|\bat node:|\(node:/;

/**
 * Best guess at the code that triggered a send, from the stack.
 *
 * Derived rather than passed in, because the alternative is a parameter on
 * `send`/`sendBulk` that all 16 existing call sites would have to pass and
 * every future one would have to remember. An alarm that cannot say what sent
 * the mail tells an operator someone is being flooded without saying what to
 * turn off.
 */
export function callerFromStack(stack: string | undefined): string {
  if (!stack) return "unknown";
  for (const line of stack.split("\n").slice(1)) {
    if (INTERNAL_FRAME.test(line) || NOT_APP_FRAME.test(line)) continue;
    // "    at fanOut (/app/src/resolvers/alert.resolver.ts:312:9)" →
    // "alert.resolver.ts:312 (fanOut)"
    //
    // The function name is optional AND must be followed by a space, so the
    // nameless form ("at async /app/src/services/brief.ts:44:3") does not
    // capture its own path as the name.
    const m = /\bat (?:async )?(?:([^\s(]+) )?\(?([^()\s]+):(\d+):\d+\)?/.exec(line);
    if (!m) continue;
    const file = (m[2] ?? "").split("/").pop();
    if (!file) continue;
    return m[1] ? `${file}:${m[3]} (${m[1]})` : `${file}:${m[3]}`;
  }
  return "unknown";
}

function defaultRaise(alarm: RecipientFloodAlarm): void {
  const also =
    alarm.alsoAffected > 0 ? ` (+${alarm.alsoAffected} more recipient(s) over threshold)` : "";
  const message =
    `[MAIL FLOOD] ${piiRef(alarm.recipient)} received ${alarm.count} emails in ` +
    `${alarm.windowMinutes}m (threshold ${alarm.threshold}), most recently from ` +
    `${alarm.sentBy}${also}`;

  // Logged as well as reported: an operator reading OpenObserve should see it
  // even when GlitchTip is unreachable or SENTRY_DSN is unset.
  console.error(message);

  // `captureException` with a synthetic Error rather than `captureMessage`, so
  // it groups and renders like the handled errors this service already reports.
  //
  // ERROR level, not warning: someone being buried in mail is a fault to act
  // on, and GlitchTip's notification routing is what carries it to whoever is
  // on call. A warning-level issue still lands in GlitchTip but reads as
  // informational, which is how a flood goes unnoticed for a day — the thing
  // this alarm exists to prevent (clear #1744).
  const err = new Error(message);
  err.name = "RecipientMailFlood";
  Sentry.captureException(err, {
    level: "error",
    tags: { alarm: "recipient_mail_flood", sent_by: alarm.sentBy },
    extra: {
      // Hashed, not the address — see piiRef for how to find the user.
      recipient: piiRef(alarm.recipient),
      count: alarm.count,
      windowMinutes: alarm.windowMinutes,
      threshold: alarm.threshold,
      alsoAffected: alarm.alsoAffected,
    },
  });
}

/**
 * Wrap `inner` so every message it sends is counted against its recipient.
 *
 * The wrapper is transparent: it returns exactly what `inner` returns and
 * swallows nothing. Counting happens before the send, so a message that the
 * provider then refuses still counts — the question being asked is "how much
 * mail are we aiming at this person", and a refusal is not something the
 * recipient benefits from.
 *
 * Accounting failures are swallowed on purpose. A bug in the alarm must never
 * stop an email: the catch around it is the whole reason this can be wrapped
 * around every sender safely.
 */
export function withRecipientFloodAlarm(
  inner: EmailProvider,
  options: FloodAlarmOptions = {},
): EmailProvider {
  const threshold = options.threshold ?? env.MAIL_FLOOD_ALARM_THRESHOLD;
  const windowMinutes = options.windowMinutes ?? env.MAIL_FLOOD_ALARM_WINDOW_MINUTES;
  const cooldownMinutes = options.cooldownMinutes ?? env.MAIL_FLOOD_ALARM_COOLDOWN_MINUTES;
  const maxAlarms = options.maxAlarmsPerCooldown ?? env.MAIL_FLOOD_ALARM_MAX_PER_COOLDOWN;
  const now = options.now ?? Date.now;
  const raise = options.raise ?? defaultRaise;

  const windowMs = windowMinutes * 60_000;
  const cooldownMs = cooldownMinutes * 60_000;

  const hits = new Map<string, Hits>();
  /** Recipient → when they were last alarmed for. */
  const alarmedAt = new Map<string, number>();
  /** Alarms raised in the current cooldown, and who we had to leave out. */
  let alarmsThisCooldown = 0;
  let cooldownStartedAt = 0;
  let suppressed = 0;

  function record(to: string | undefined, sentBy: string): void {
    const recipient = (to ?? "").trim().toLowerCase();
    if (!recipient) return;

    const at = now();
    const cutoff = at - windowMs;

    const seen = (hits.get(recipient) ?? []).filter((t) => t > cutoff);
    seen.push(at);
    hits.set(recipient, seen);

    // Keep the map from growing without bound on a long-lived process: a
    // recipient with nothing inside the window is no longer interesting.
    if (hits.size > 10_000) {
      for (const [addr, times] of hits) {
        if (times.every((t) => t <= cutoff)) hits.delete(addr);
      }
    }

    if (seen.length <= threshold) return;

    const lastAlarm = alarmedAt.get(recipient);
    if (lastAlarm !== undefined && at - lastAlarm < cooldownMs) return; // one person, one alarm

    if (at - cooldownStartedAt >= cooldownMs) {
      cooldownStartedAt = at;
      alarmsThisCooldown = 0;
    }
    if (alarmsThisCooldown >= maxAlarms) {
      // A mass event: count the rest rather than raising an alarm each. The
      // next alarm carries the tally so the scale is still visible.
      suppressed += 1;
      alarmedAt.set(recipient, at);
      return;
    }

    alarmsThisCooldown += 1;
    alarmedAt.set(recipient, at);
    const alsoAffected = suppressed;
    suppressed = 0;
    raise({
      recipient,
      count: seen.length,
      windowMinutes,
      threshold,
      sentBy,
      alsoAffected,
    });
  }

  function recordAll(messages: SendEmailOptions[]): void {
    try {
      const sentBy = callerFromStack(new Error().stack);
      for (const m of messages) record(m.to, sentBy);
    } catch (e) {
      // Never let the alarm break the mail.
      console.error("[MAIL FLOOD] accounting failed (email unaffected):", e);
    }
  }

  return {
    async send(opts: SendEmailOptions): Promise<boolean> {
      recordAll([opts]);
      return inner.send(opts);
    },
    async sendBulk(messages: SendEmailOptions[]): Promise<boolean[]> {
      recordAll(messages);
      return inner.sendBulk(messages);
    },
  };
}
