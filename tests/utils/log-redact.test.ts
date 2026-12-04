/**
 * Recipient emails must not reach the logs: providers log a hash, and provider
 * errors that echo the address are scrubbed before anyone logs them.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn();
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

const { piiRef, redactEmails } = await import("../../src/utils/log-redact.js");
const { NullEmailProvider } = await import(
  "../../src/services/messaging/providers/null-email.js"
);
const { SMTPEmailProvider } = await import("../../src/services/messaging/providers/smtp.js");

const ADDRESS = "Ana.Example@Example.org";

function logged(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
}

afterEach(() => {
  vi.restoreAllMocks();
  sendMail.mockReset();
});

describe("piiRef", () => {
  it("is a 12-hex SHA-256 prefix of the trimmed, lower-cased value", () => {
    const hex = createHash("sha256").update("ana.example@example.org").digest("hex");
    expect(piiRef(` ${ADDRESS} `)).toBe(`sha256:${hex.slice(0, 12)}`);
  });

  it("does not contain the input", () => {
    expect(piiRef(ADDRESS)).not.toMatch(/ana|example/i);
  });

  it("handles a missing value", () => {
    expect(piiRef(undefined)).toBe("sha256:none");
  });
});

describe("redactEmails", () => {
  it("replaces every address in free text", () => {
    const out = redactEmails(`550 5.1.1 <${ADDRESS}>: rejected; cc bob@x.io`);
    expect(out).toBe(`550 5.1.1 <${piiRef(ADDRESS)}>: rejected; cc ${piiRef("bob@x.io")}`);
  });
});

describe("redactEmails — addresses the plain pattern misses", () => {
  it("scrubs a quoted local part", () => {
    const quoted = '"ana b"@example.org';
    const out = redactEmails(`550 <${quoted}> rejected`);
    expect(out).not.toContain("example.org");
    expect(out).toContain(piiRef(quoted));
  });

  it("scrubs a known recipient whatever its shape", () => {
    const odd = "ana(comment)@example.org";
    const out = redactEmails(`rejected ${odd.toUpperCase()}`, odd);
    expect(out).toBe(`rejected ${piiRef(odd)}`);
  });
});

describe("email providers", () => {
  it("NullEmailProvider logs a hash, not the recipient or an address in the subject", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await new NullEmailProvider().send({
      to: ADDRESS,
      subject: `New developer sign-up: Ana <${ADDRESS}>`,
      textBody: "hi",
    });
    expect(logged(log)).not.toMatch(/ana\.example@/i);
    expect(logged(log)).toContain(piiRef(ADDRESS));
  });

  it("SMTPEmailProvider scrubs the recipient from its logs and from the error it throws", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    sendMail.mockRejectedValue(new Error(`550 5.1.1 <${ADDRESS}>: Recipient address rejected`));

    const thrown = await new SMTPEmailProvider()
      .send({ to: ADDRESS, subject: "Hello", textBody: "hi" })
      .catch((e: unknown) => e as Error);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.message).not.toMatch(/ana\.example@/i);
    expect(thrown.message).toContain(piiRef(ADDRESS));
    expect(logged(log) + logged(err)).not.toMatch(/ana\.example@/i);
  });
});
