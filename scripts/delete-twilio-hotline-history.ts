/**
 * One-off: delete the hotline messages Twilio is still holding from before
 * the webhook started deleting them (Exponential ticket #1991, DoD "existing
 * messages at Twilio for the hotline number are deleted once").
 *
 * WHAT IT DELETES. Every message Twilio has whose `To` is the hotline
 * number — the inbound side of the conversation, which is what carries a
 * reporter's real phone number next to what they reported. Deleting a
 * Message also deletes its Media (Twilio, October 2020), so this is one
 * DELETE per message.
 *
 * WHY IT WALKS TWILIO, NOT OUR DATABASE. Twilio may hold messages we never
 * stored — a submission that arrived while the webhook was down, or before
 * the ground source was registered, is at Twilio and not in Postgres. A
 * sweep driven by our rows would leave exactly the copies nobody has ever
 * reviewed. So the list comes from Twilio and our rows are only updated when
 * one happens to match (by `externalId`), which keeps the sweeper's marker
 * honest.
 *
 * SAFETY. Dry-run by default: it prints what it would delete and changes
 * nothing. `--apply` is required to delete, and deletion at Twilio is NOT
 * reversible. The hotline number must be passed explicitly — there is no
 * default, so a mistyped environment cannot wipe the wrong account's
 * history.
 *
 * TWO THINGS IT REFUSES TO TOUCH, for the same reason the sweeper does:
 *
 *   - A message newer than the sweeper's grace period. Twilio lists what
 *     arrived seconds ago as readily as what arrived in August, and a message
 *     still being ingested has a webhook fetching its media right now —
 *     deleting it mid-flight takes the attachment with it.
 *   - A message we HAVE stored but whose media has not landed
 *     (`mediaRefs` set, `mediaKeys` empty). hotline-ingest persists the row
 *     before fetching media so a retry can backfill it; deleting Twilio's copy
 *     destroys what that retry needs. These are reported, not skipped in
 *     silence — a stuck attachment wants a person, not a sweep.
 *
 * Usage:
 *   bun run scripts/delete-twilio-hotline-history.ts +14155238886
 *   bun run scripts/delete-twilio-hotline-history.ts +14155238886 --apply
 *
 * Needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN in the environment, and
 * DATABASE_URL only to mark the rows it matches.
 */
import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";
import { deleteTwilioMessage } from "../src/services/twilio-message-delete.js";
import { hotlineExternalId } from "../src/services/hotline-ingest.js";
import { TRANSPORT_DELETE_GRACE_MS } from "../src/services/hotline-transport-delete.js";

/** Host only: Twilio's `next_page_uri` is an absolute PATH including the
 * API version, so the version must not be in the base as well. */
const TWILIO_HOST = "https://api.twilio.com";
const PAGE_SIZE = 200;

const hotlineNumber = process.argv[2];
const apply = process.argv.includes("--apply");

if (!hotlineNumber || !/^\+\d{6,15}$/.test(hotlineNumber)) {
  console.error(
    "usage: bun run scripts/delete-twilio-hotline-history.ts <+E164 hotline number> [--apply]",
  );
  process.exit(1);
}

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
if (!accountSid || !authToken) {
  console.error("TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN must be set");
  process.exit(1);
}

const credentials = Buffer.from(`${accountSid}:${authToken}`).toString("base64");

interface TwilioListPage {
  messages?: Array<{ sid?: string; date_sent?: string | null; num_media?: string }>;
  next_page_uri?: string | null;
}

/** One page of inbound messages to the hotline number. Twilio pages with
 * `next_page_uri`, a path relative to api.twilio.com. */
async function listPage(pageUri: string): Promise<TwilioListPage> {
  const response = await fetch(`${TWILIO_HOST}${pageUri}`, {
    headers: { Authorization: `Basic ${credentials}`, Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Twilio list failed: HTTP ${response.status}`);
  }
  return (await response.json()) as TwilioListPage;
}

/** The credentials and the number arrive as parameters, not as closure
 * reads: `process.env` is `string | undefined`, and the guards above narrow
 * only at the top level, so taking them here keeps the types honest instead
 * of interpolating a possible `undefined` into a Twilio path. */
async function main(options: {
  accountSid: string;
  authToken: string;
  hotlineNumber: string;
}): Promise<void> {
  const { accountSid, authToken, hotlineNumber } = options;
  const to = encodeURIComponent(`whatsapp:${hotlineNumber}`);
  let pageUri: string | null =
    `/2010-04-01/Accounts/${accountSid}/Messages.json?To=${to}&PageSize=${PAGE_SIZE}`;

  let seen = 0;
  let deleted = 0;
  let failed = 0;
  let marked = 0;
  let tooRecent = 0;
  let mediaPending = 0;
  const cutoff = new Date(Date.now() - TRANSPORT_DELETE_GRACE_MS);

  console.log(
    apply
      ? `Deleting Twilio's inbound copies for ${hotlineNumber} — this cannot be undone.`
      : `DRY RUN for ${hotlineNumber}. Nothing will be deleted; pass --apply to delete.`,
  );

  while (pageUri) {
    const page: TwilioListPage = await listPage(pageUri);
    for (const message of page.messages ?? []) {
      const sid = message.sid;
      if (!sid) continue;
      seen += 1;

      // Still arriving: its webhook may be fetching the media right now.
      const sentAt = message.date_sent ? new Date(message.date_sent) : null;
      if (sentAt && !Number.isNaN(sentAt.getTime()) && sentAt > cutoff) {
        tooRecent += 1;
        console.log(`  skipping ${sid}: sent ${message.date_sent}, still inside the ingest window`);
        continue;
      }

      // Stored, but its attachment is not ours yet.
      const awaitingMedia = await prisma.groundMessages.findFirst({
        where: {
          externalId: hotlineExternalId(hotlineNumber, sid),
          mediaKeys: { isEmpty: true },
          mediaRefs: { isEmpty: false },
        },
        select: { id: true },
      });
      if (awaitingMedia) {
        mediaPending += 1;
        console.log(
          `  skipping ${sid}: our row ${awaitingMedia.id} is still waiting for its media — ` +
            "deleting Twilio's copy would destroy the attachment",
        );
        continue;
      }

      if (!apply) {
        console.log(`  would delete ${sid} (sent ${message.date_sent ?? "unknown"})`);
        continue;
      }
      try {
        await deleteTwilioMessage({ accountSid, authToken, messageSid: sid });
        deleted += 1;
        // Keep our marker honest for any row we happen to hold. updateMany,
        // not update: most of these have no row at all.
        const { count } = await prisma.groundMessages.updateMany({
          where: { externalId: hotlineExternalId(hotlineNumber, sid) },
          data: { transportDeletedAt: new Date(), transportDeleteError: null },
        });
        marked += count;
      } catch (err) {
        failed += 1;
        console.error(`  ${sid}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    pageUri = page.next_page_uri ?? null;
  }

  const held =
    tooRecent > 0 || mediaPending > 0
      ? ` Held back: ${tooRecent} too recent, ${mediaPending} awaiting media.`
      : "";
  console.log(
    apply
      ? `Done: ${seen} message(s) at Twilio, ${deleted} deleted, ${failed} failed, ` +
          `${marked} local row(s) marked.${held}`
      : `Done: ${seen} message(s) at Twilio, ${seen - tooRecent - mediaPending} would be ` +
          `deleted. Re-run with --apply.${held}`,
  );
  if (failed > 0) process.exitCode = 1;
}

main({ accountSid, authToken, hotlineNumber })
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
