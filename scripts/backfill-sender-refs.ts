/**
 * Backfill: re-key the group paths' sender refs (Exponential #1995).
 *
 * Rewrites every unkeyed "s_<12 hex>" ref to its keyed "g_<12 hex>" form.
 * The sender identity behind a live-captured ref was never persisted, so
 * the new ref cannot be re-derived from the sender — it is computed from
 * the stored ref itself, which is exactly what deriveSenderRef's inner
 * sha256 exists for. One sender keeps one ref across the rewrite.
 *
 * Idempotent: a re-keyed row starts "g_" and is no longer selected, so a
 * second run is a no-op. Hotline refs ("h_") were already keyed and are
 * never touched.
 *
 * Runs per distinct ref, not per row: the mapping is a pure function of the
 * old ref, so all of one sender's messages move in a single updateMany.
 *
 * Usage
 *   bunx tsx scripts/backfill-sender-refs.ts            # dry-run summary
 *   bunx tsx scripts/backfill-sender-refs.ts --apply    # actually write
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";
import { keySenderRef } from "../src/services/whatsapp-export.js";

const apply = process.argv.slice(2).includes("--apply");

const LEGACY_REF = /^s_[0-9a-f]{12}$/;

async function main(): Promise<void> {
  const secret = process.env.HOTLINE_PSEUDONYM_SECRET;
  if (!secret) {
    console.error(
      "HOTLINE_PSEUDONYM_SECRET is not set. It must be the SAME value the " +
        "target environment runs with, or the rewritten refs will not match " +
        "the ones ingestion produces.",
    );
    process.exit(1);
  }

  const groups = await prisma.groundMessages.groupBy({
    by: ["senderRef"],
    where: { senderRef: { startsWith: "s_" } },
    _count: { _all: true },
  });

  const malformed = groups.filter((g) => !LEGACY_REF.test(g.senderRef));
  const targets = groups.filter((g) => LEGACY_REF.test(g.senderRef));
  const rowCount = targets.reduce((n, g) => n + g._count._all, 0);

  console.log(
    `${targets.length} distinct legacy ref(s) across ${rowCount} message(s).`,
  );
  if (malformed.length > 0) {
    console.warn(
      `${malformed.length} ref(s) start "s_" but are not 12 hex — skipped: ` +
        malformed.map((g) => g.senderRef).join(", "),
    );
  }
  if (targets.length === 0) {
    console.log("Nothing to do.");
    return;
  }

  for (const g of targets.slice(0, 5)) {
    console.log(`  e.g. ${g.senderRef} -> ${keySenderRef(secret, g.senderRef.slice(2))}`);
  }

  if (!apply) {
    console.log("\nDry run. Re-run with --apply to write.");
    return;
  }

  let updated = 0;
  for (const g of targets) {
    const next = keySenderRef(secret, g.senderRef.slice(2));
    const result = await prisma.groundMessages.updateMany({
      where: { senderRef: g.senderRef },
      data: { senderRef: next },
    });
    updated += result.count;
  }
  console.log(`Re-keyed ${updated} message(s) across ${targets.length} sender(s).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
