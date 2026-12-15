/**
 * Backfill: re-key the group paths' sender refs, "s_" -> "g_"
 * (docs/adr/0028-group-sender-refs-are-keyed.md).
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

  // Grouped, not per row: the mapping is a pure function of the old ref.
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
