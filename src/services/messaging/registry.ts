/**
 * Lazy-loading provider registry for messaging providers.
 *
 * Mirrors Django `messaging/registry.py`.
 * Providers are cached as singletons for the process lifetime.
 */

import type { EmailProvider, SMSProvider } from "./types.js";
import { withRecipientFloodAlarm } from "./recipient-flood-alarm.js";

// The PROMISE is memoised, not the resolved instance. Two callers arriving
// before the first dynamic import settles would both see a null instance and
// both build one, and the second would win — harmless while providers were
// stateless, but the email provider now carries the mail-flood alarm's
// per-recipient counters (clear #1744). Two instances means two sets of
// counters, each seeing part of the mail, and a flood that never crosses
// either threshold. Memoising the promise means one build, ever.
let _emailProvider: Promise<EmailProvider> | null = null;
let _smsProvider: Promise<SMSProvider> | null = null;

/**
 * Get the configured email provider instance.
 *
 * Reads `EMAIL_PROVIDER` env var:
 *   - `"smtp"` (default) → SMTPEmailProvider
 *   - `"postmark"` → PostmarkEmailProvider
 *   - `"none"` → NullEmailProvider (drops every message — the test suite
 *     forces this so no test can send real mail; also disables email on a
 *     deployment that sets it)
 */
export function getEmailProvider(): Promise<EmailProvider> {
  _emailProvider ??= buildEmailProvider();
  return _emailProvider;
}

async function buildEmailProvider(): Promise<EmailProvider> {
  let provider: EmailProvider;
  const providerName = (process.env.EMAIL_PROVIDER ?? "smtp").toLowerCase();

  switch (providerName) {
    case "none": {
      const { NullEmailProvider } = await import("./providers/null-email.js");
      provider = new NullEmailProvider();
      break;
    }
    case "postmark": {
      const { PostmarkEmailProvider } = await import(
        "./providers/postmark.js"
      );
      provider = new PostmarkEmailProvider();
      break;
    }
    case "smtp":
    default: {
      const { SMTPEmailProvider } = await import("./providers/smtp.js");
      provider = new SMTPEmailProvider();
      break;
    }
  }

  // Wrapped here, not at the call sites. Every sender shares this singleton —
  // 16 call sites across 14 files today — so one wrapper covers all of them and
  // anything added later without being told about the alarm. It counts messages
  // per recipient and reports when one person is being flooded (clear #1744);
  // it never drops, delays or blocks a message.
  //
  // The Null provider is left bare: it exists so tests and an email-disabled
  // deployment send nothing, and counting mail that was never sent would raise
  // alarms about a flood nobody received.
  if (providerName !== "none") {
    provider = withRecipientFloodAlarm(provider);
  }

  console.log(`[MESSAGING] Email provider loaded: ${providerName}`);
  return provider;
}

/**
 * Get the configured SMS provider instance.
 *
 * Reads `SMS_PROVIDER` env var:
 *   - `"twilio"` (default) → TwilioSMSProvider
 *   - `"46elks"` → Elks46SMSProvider
 *   - `"none"` → NullSMSProvider (drops every message; forced in tests)
 */
export function getSMSProvider(): Promise<SMSProvider> {
  _smsProvider ??= buildSMSProvider();
  return _smsProvider;
}

async function buildSMSProvider(): Promise<SMSProvider> {
  let provider: SMSProvider;
  const providerName = (process.env.SMS_PROVIDER ?? "twilio").toLowerCase();

  switch (providerName) {
    case "none": {
      const { NullSMSProvider } = await import("./providers/null-sms.js");
      provider = new NullSMSProvider();
      break;
    }
    case "46elks":
    case "elks46":
    case "elks": {
      const { Elks46SMSProvider } = await import(
        "./providers/elks46-sms.js"
      );
      provider = new Elks46SMSProvider();
      break;
    }
    case "twilio":
    default: {
      const { TwilioSMSProvider } = await import(
        "./providers/twilio-sms.js"
      );
      provider = new TwilioSMSProvider();
      break;
    }
  }

  console.log(`[MESSAGING] SMS provider loaded: ${providerName}`);
  return provider;
}

/** Reset cached provider instances. Useful for testing. */
export function resetProviders(): void {
  _emailProvider = null;
  _smsProvider = null;
}
