/**
 * SMTP email provider using nodemailer.
 *
 * Mirrors Django `messaging/providers/smtp.py`.
 *
 * Required env vars:
 *   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM
 */

import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import type { EmailProvider, SendEmailOptions } from "../types.js";
import { piiRef, redactEmails } from "../../../utils/log-redact.js";

export class SMTPEmailProvider implements EmailProvider {
  private transporter: Transporter;
  private defaultFrom: string;

  constructor() {
    const host = process.env.SMTP_HOST ?? "";
    const port = parseInt(process.env.SMTP_PORT ?? "587", 10);
    const user = process.env.SMTP_USER ?? "";
    const pass = process.env.SMTP_PASS ?? "";
    this.defaultFrom =
      process.env.SMTP_FROM ?? "noreply@clear-platform.org";

    if (!host) {
      console.warn(
        "[SMTP] SMTP_HOST is not configured. Email sending will fail.",
      );
    }

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: user ? { user, pass } : undefined,
    });

    console.log(
      `[SMTP] Provider initialized: host=${host}, port=${port}, from=${this.defaultFrom}`,
    );
  }

  async send(options: SendEmailOptions): Promise<boolean> {
    const address = options.fromEmail ?? this.defaultFrom;
    // Keep the verified address; optionally dress it with a display name.
    const from = options.fromName
      ? `${options.fromName} <${address}>`
      : address;
    console.log(
      `[SMTP] Sending email: to=${piiRef(options.to)}, from=${from}, subject="${redactEmails(options.subject)}"`,
    );

    try {
      const info = await this.transporter.sendMail({
        from,
        to: options.to,
        replyTo: options.replyTo,
        subject: options.subject,
        text: options.textBody,
        html: options.htmlBody,
      });

      console.log(
        `[SMTP] SUCCESS: Email sent to ${piiRef(options.to)}, messageId=${info.messageId}`,
      );
      return true;
    } catch (error) {
      // SMTP errors echo the recipient ("550 <ana@…> rejected"). Scrub the
      // message before it is logged here or by the caller.
      const message = redactEmails(
        error instanceof Error ? error.message : String(error),
        options.to,
      );
      console.error(`[SMTP] FAILED to ${piiRef(options.to)}:`, message);
      // No `cause`: it would carry the unscrubbed original into any log that
      // prints the error object.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(message);
    }
  }

  async sendBulk(messages: SendEmailOptions[]): Promise<boolean[]> {
    const results: boolean[] = [];
    for (const msg of messages) {
      try {
        const success = await this.send(msg);
        results.push(success);
      } catch {
        results.push(false);
      }
    }
    return results;
  }
}
