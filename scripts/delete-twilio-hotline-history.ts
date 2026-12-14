/**
 * One-off: delete the hotline messages Twilio held before the webhook started
 * deleting them (#1991).
 *
 * It walks TWILIO's list, not ours, because Twilio may hold messages we never
 * stored — one that arrived while the webhook was down, or before the ground
 * source was registered. A sweep driven by our rows would leave exactly the
 * copies nobody has reviewed.
 *
 * Deletion at Twilio is NOT reversible, hence dry-run by default and an
 * explicit hotline number with no default. It refuses three kinds of message:
 * one newer than the sweeper's grace period or with no readable send date (its
 * webhook may be fetching media right now), one whose stored row is still owed
 * its media, and one we never stored at all — for that last kind Twilio holds
 * the only copy of the report, so it needs `--include-unstored`.
 *
 * Usage:
 *   bun run scripts/delete-twilio-hotline-history.ts +14155238886
 *   bun run scripts/delete-twilio-hotline-history.ts +14155238886 --apply
 *
 * Needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN; DATABASE_URL only to mark
 * the rows it matches.
 */
import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";
import { deleteTwilioMessage } from "../src/services/twilio-message-delete.js";
import { hotlineExternalId } from "../src/services/hotline-ingest.js";
import { TRANSPORT_DELETE_GRACE_MS } from "../src/services/hotline-transport-delete.js";

/** Host only: `next_page_uri` is an absolute path including the API version. */
const TWILIO_HOST = "https://api.twilio.com";
const PAGE_SIZE = 200;

const hotlineNumber = process.argv[2];
const apply = process.argv.includes("--apply");
const includeUnstored = process.argv.includes("--include-unstored");

if (!hotlineNumber || !/^\+\d{6,15}$/.test(hotlineNumber)) {
  console.error(
    "usage: bun run scripts/delete-twilio-hotline-history.ts <+E164 hotline number> " +
      "[--apply] [--include-unstored]",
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

/** Parameters, not closure reads: the guards above narrow only at the top
 * level, so a closure read would be `string | undefined`. */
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
  let notDatable = 0;
  let mediaPending = 0;
  let notStored = 0;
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

      // Fail closed: `date_sent` is nullable for inbound messages, and an
      // unknown date cannot be shown to be outside the ingest window.
      const sentAt = message.date_sent ? new Date(message.date_sent) : null;
      if (!sentAt || Number.isNaN(sentAt.getTime()) || sentAt > cutoff) {
        notDatable += 1;
        console.log(
          `  skipping ${sid}: send date ${message.date_sent ?? "unknown"} is inside the ingest ` +
            "window or unreadable",
        );
        continue;
      }

      const row = await prisma.groundMessages.findFirst({
        where: { externalId: hotlineExternalId(hotlineNumber, sid) },
        select: { id: true, mediaKeys: true, mediaRefs: true },
      });
      if (row && row.mediaRefs.length > 0 && row.mediaKeys.length === 0) {
        mediaPending += 1;
        console.log(
          `  skipping ${sid}: row ${row.id} is still owed its media — deleting Twilio's copy ` +
            "would destroy the attachment",
        );
        continue;
      }
      if (!row) {
        notStored += 1;
        if (!includeUnstored) {
          console.log(`  skipping ${sid}: NOT STORED — Twilio holds the only copy of this report`);
          continue;
        }
        console.log(`  ${sid}: NOT STORED, deleting anyway (--include-unstored)`);
      }

      if (!apply) {
        console.log(`  would delete ${sid} (sent ${message.date_sent ?? "unknown"})`);
        continue;
      }
      try {
        await deleteTwilioMessage({ accountSid, authToken, messageSid: sid });
        deleted += 1;
        // updateMany: most of these have no row at all.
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

  const skipped = notDatable + mediaPending + (includeUnstored ? 0 : notStored);
  const held = skipped
    ? ` Held back: ${notDatable} too recent or undated, ${mediaPending} awaiting media` +
      `, ${includeUnstored ? 0 : notStored} not stored.`
    : "";
  console.log(
    apply
      ? `Done: ${seen} message(s) at Twilio, ${deleted} deleted, ${failed} failed, ` +
          `${marked} local row(s) marked.${held}`
      : `Done: ${seen} message(s) at Twilio, ${seen - skipped} would be deleted. ` +
          `Re-run with --apply.${held}`,
  );
  if (notStored > 0 && !includeUnstored) {
    console.log(
      `  ${notStored} message(s) are at Twilio with no row here. Twilio holds the only copy of ` +
        "those reports; pass --include-unstored to delete them too.",
    );
  }
  if (failed > 0) process.exitCode = 1;
}

main({ accountSid, authToken, hotlineNumber })
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
