/**
 * The severity list filter against the real, migrated schema (clear #1784).
 *
 * `tests/utils/severity-filter.test.ts` owns the semantics. This proves they
 * survive contact with Postgres, which matters for two reasons the unit tests
 * cannot cover:
 *
 *   - the stats path hand-writes raw SQL (`= ANY($1::int[])`), so a wrong cast
 *     or operator is invisible to Prisma's type system — the same class of bug
 *     as the `is_dummy` / `"isDummy"` one that broke every count;
 *   - the Prisma feeds and that SQL must agree. A filter that means one thing
 *     on the map and another in the facet counts beside it is the failure this
 *     suite is here to catch, so every assertion below checks both.
 *
 * Fixtures include a NULL-severity row, which is the case the two modes treat
 * differently and which the existing stats suite has none of. Self-seeding and
 * scoped to its own location; run with `bun run test:db`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../../src/lib/prisma.js";
import { paginationResolvers } from "../../src/resolvers/pagination.resolver.js";
import { describeIfDb } from "../helpers/db.js";
import type { Context } from "../../src/context.js";

const { entityStats, eventsPage, signalsPage, alertsPage } = paginationResolvers.Query;

const ctx = {
  prisma,
  user: { id: "severity-filter-test", role: "member" },
  session: null,
  authMethod: "session",
  // `signalsPage` calls assertSignalReadable(context.signalScope), which reads
  // `scope.kind` straight away. The signal-access helpers never default a
  // missing scope to full — a fail-open default is the bug that feature
  // prevents — so a fake context has to state it or the resolver throws before
  // the filter is reached.
  signalScope: { kind: "full" },
} as unknown as Context;

const RUN = `sev-filter-${Date.now()}`;
const LOCATION = `${RUN}-loc`;
const SOURCE_NAME = `${RUN}-source`;
const AT = new Date("2026-02-01T12:00:00Z");

let sourceId: string;
const eventIds: string[] = [];
const signalIds: string[] = [];
const alertIds: string[] = [];

/** Severities of the events a filter returns, sorted; null shown as 0. */
async function eventSeverities(extra: Record<string, unknown>): Promise<number[]> {
  const res = await eventsPage(
    null,
    { input: { locationId: LOCATION, limit: 50, ...extra } as never },
    ctx,
  );
  return (res.items as Array<{ severity: number | null }>)
    .map((e) => e.severity ?? 0)
    .sort((a, b) => a - b);
}

/** The same question through the raw-SQL grouped path. */
async function statsSeverities(extra: Record<string, unknown>): Promise<number[]> {
  const res = await entityStats(
    null,
    { input: { entity: "event", groupBy: "severity", locationId: LOCATION, ...extra } as never },
    ctx,
  );
  const out: number[] = [];
  for (const b of res.buckets as Array<{ key: string; count: number }>) {
    // A null severity comes back as the literal "(unknown)" bucket, not as a
    // number — `Number(b.key)` on it would be NaN and silently compare equal
    // to nothing. Mapped to 0 here, the same stand-in `eventSeverities` uses.
    const severity = b.key === "(unknown)" ? 0 : Number(b.key);
    for (let i = 0; i < b.count; i++) out.push(severity);
  }
  return out.sort((a, b) => a - b);
}

/** Total through the Prisma reference path (groupBy: none). */
async function statsTotal(extra: Record<string, unknown>): Promise<number> {
  const res = await entityStats(
    null,
    { input: { entity: "event", groupBy: "none", locationId: LOCATION, ...extra } as never },
    ctx,
  );
  return res.total;
}

describeIfDb("severity list filter against the real schema", () => {
  beforeAll(async () => {
    await prisma.$executeRaw`INSERT INTO "locations" (id, name, level, ancestor_ids, geometry)
      VALUES (${LOCATION}, ${`${RUN} place`}, 0, '{}', ST_SetSRID(ST_MakePoint(0, 0), 4326))`;
    const source = await prisma.dataSources.create({
      data: { name: SOURCE_NAME, type: "test", isActive: true },
    });
    sourceId = source.id;

    // One event per severity 1-5, plus one with UNKNOWN severity.
    for (const severity of [1, 2, 3, 4, 5, null]) {
      const row = await prisma.events.create({
        data: {
          types: ["FL"],
          severity,
          isDummy: false,
          firstSignalCreatedAt: AT,
          lastSignalCreatedAt: AT,
          rank: 0,
          locationId: LOCATION,
        },
      });
      eventIds.push(row.id);
      alertIds.push(
        (await prisma.alerts.create({ data: { eventId: row.id, status: "published" } })).id,
      );
      const sig = await prisma.signals.create({
        data: { sourceId, rawData: {}, publishedAt: AT, severity, isDummy: false, originId: LOCATION },
      });
      signalIds.push(sig.id);
    }
  });

  afterAll(async () => {
    await prisma.alerts.deleteMany({ where: { id: { in: alertIds } } });
    await prisma.signals.deleteMany({ where: { id: { in: signalIds } } });
    await prisma.events.deleteMany({ where: { id: { in: eventIds } } });
    await prisma.dataSources.deleteMany({ where: { id: sourceId } });
    await prisma.locations.deleteMany({ where: { id: LOCATION } });
  });

  describe("a list is literal", () => {
    it("returns exactly the named severities, excluding unknown", async () => {
      expect(await eventSeverities({ severities: [1, 5] })).toEqual([1, 5]);
    });

    it("agrees with the raw-SQL stats path", async () => {
      expect(await statsSeverities({ severities: [1, 5] })).toEqual([1, 5]);
      expect(await statsTotal({ severities: [1, 5] })).toBe(2);
    });

    it("includes unknown when the caller asks", async () => {
      // 0 stands for the null-severity row.
      expect(await eventSeverities({ severities: [5], includeUnknownSeverity: true })).toEqual([
        0, 5,
      ]);
      expect(await statsTotal({ severities: [5], includeUnknownSeverity: true })).toBe(2);
      // And through the GROUPED path, which is the raw SQL. `statsTotal` uses
      // groupBy: "none", which is Prisma — so without this the null-inclusive
      // SQL branch had no coverage at all and a SQL-only mistake would pass.
      expect(await statsSeverities({ severities: [5], includeUnknownSeverity: true })).toEqual([
        0, 5,
      ]);
    });

    it("selecting every severity still excludes unknown", async () => {
      // The consequence of "literal", stated out loud: this is NOT the same as
      // no filter, which is why includeUnknownSeverity exists.
      expect(await eventSeverities({ severities: [1, 2, 3, 4, 5] })).toEqual([1, 2, 3, 4, 5]);
      expect(await eventSeverities({})).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it("treats an empty list as no filter", async () => {
      expect(await eventSeverities({ severities: [] })).toEqual([0, 1, 2, 3, 4, 5]);
      expect(await statsSeverities({ severities: [] })).toEqual([0, 1, 2, 3, 4, 5]);
    });
  });

  describe("a range is unchanged", () => {
    it("keeps unknown-severity rows, as it always has", async () => {
      // Every existing /map and /map-v2 query sends a range. If this breaks,
      // they all break.
      expect(await eventSeverities({ severityMin: 4 })).toEqual([0, 4, 5]);
      expect(await eventSeverities({ severityMin: 2, severityMax: 3 })).toEqual([0, 2, 3]);
      expect(await statsTotal({ severityMin: 4 })).toBe(3);
      // The grouped (raw SQL) path agrees, including on the unknown row.
      expect(await statsSeverities({ severityMin: 4 })).toEqual([0, 4, 5]);
      expect(await statsSeverities({ severityMin: 2, severityMax: 3 })).toEqual([0, 2, 3]);
    });

    it("can be made strict", async () => {
      expect(await eventSeverities({ severityMin: 4, includeUnknownSeverity: false })).toEqual([
        4, 5,
      ]);
      expect(await statsTotal({ severityMin: 4, includeUnknownSeverity: false })).toBe(2);
      expect(await statsSeverities({ severityMin: 4, includeUnknownSeverity: false })).toEqual([
        4, 5,
      ]);
    });
  });

  describe("every feed honours it", () => {
    it("signalsPage", async () => {
      const res = await signalsPage(
        null,
        { input: { locationId: LOCATION, limit: 50, severities: [2, 4] } as never },
        ctx,
      );
      expect(
        (res.items as Array<{ severity: number | null }>).map((s) => s.severity).sort(),
      ).toEqual([2, 4]);
    });

    it("alertsPage, filtering on the alert's event severity", async () => {
      // Asserted by count, not by reading `item.event.severity`: the alerts
      // feed only deep-includes the event when the locale needs translation
      // rows, so `event` is absent on the default-locale path this context
      // uses. The counts are what prove the filter reached `event.severity`.
      const one = await alertsPage(
        null,
        { input: { locationId: LOCATION, limit: 50, severities: [3] } as never },
        ctx,
      );
      expect(one.items).toHaveLength(1);

      const two = await alertsPage(
        null,
        { input: { locationId: LOCATION, limit: 50, severities: [1, 2] } as never },
        ctx,
      );
      expect(two.items).toHaveLength(2);

      // The unknown-severity event's alert is excluded by a literal list and
      // included by a range, exactly as for events.
      const range = await alertsPage(
        null,
        { input: { locationId: LOCATION, limit: 50, severityMin: 5 } as never },
        ctx,
      );
      expect(range.items).toHaveLength(2); // severity 5 + unknown
    });

    it("entityStats for signals and alerts", async () => {
      for (const entity of ["signal", "alert"] as const) {
        const res = await entityStats(
          null,
          { input: { entity, groupBy: "none", locationId: LOCATION, severities: [1, 2] } as never },
          ctx,
        );
        expect(res.total).toBe(2);
      }
    });
  });

  describe("rejections reach the caller", () => {
    it("refuses a range and a list together", async () => {
      await expect(
        eventSeverities({ severityMin: 2, severities: [4] }),
      ).rejects.toThrow(/either a severity range .* or a list/);
    });

    it("refuses an out-of-scale value", async () => {
      await expect(eventSeverities({ severities: [0] })).rejects.toThrow(/got 0/);
      await expect(statsTotal({ severities: [6] })).rejects.toThrow(/got 6/);
    });
  });
});
