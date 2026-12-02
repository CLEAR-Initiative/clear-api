/**
 * CLEAR-branded signup acknowledgement. Sent from this API so the
 * message is not "The Exponential team". CRM sync to prospects still
 * runs separately — disable Exponential's collection-join automation
 * or signups receive two acks.
 */

import { env } from "../utils/env.js";
import { getEmailProvider, templates } from "./messaging/index.js";
import { piiRef, redactEmails } from "../utils/log-redact.js";

/** `env.BETTER_AUTH_URL` is normalised to a bare origin on load, so this
 *  concatenation can't inherit a stray path and 404. A signed-out visitor
 *  is bounced through /portal/login and lands back here. */
export function portalWelcomeUrl(): string {
  return `${env.BETTER_AUTH_URL}/portal/welcome`;
}

export async function sendSignupAcknowledgement(input: {
  email: string;
  name: string | null | undefined;
}): Promise<void> {
  const content = templates.signupAcknowledgement(
    input.name ?? "",
    portalWelcomeUrl(),
  );

  try {
    const provider = await getEmailProvider();
    await provider.send({
      to: input.email,
      subject: content.subject,
      textBody: content.textBody,
      htmlBody: content.htmlBody,
    });
  } catch (error) {
    console.error(
      `[auth.signup] acknowledgement email failed for ${piiRef(input.email)}:`,
      redactEmails(error instanceof Error ? error.message : String(error), input.email),
    );
  }
}
