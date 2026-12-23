import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "../../src/lib/prisma.js";
import { paginationResolvers } from "../../src/resolvers/pagination.resolver.js";
import type { SignalScope } from "../../src/utils/signal-access.js";
import { describeIfDb } from "../helpers/db.js";
import type { Context } from "../../src/context.js";

const RUN = `source-filter-${Date.now()}`;
const LOCATION = `${RUN}-loc`;
const WANTED = `${RUN}-wanted`;
const OTHER = `${RUN}-other`;

const { eventsPage, alertsPage } = paginationResolvers.Query;

const sourceIds: Record<string, string> = {};
const eventIds: Record<string, string> = {};
const alertIds: Record<string, string> = {};

function contextWith(signalScope: SignalScope): Context {
  return {
    prisma,
    user: { id: RUN, role: "member" },
    session: null,
    authMethod: "session",
    signalScope,
  } as unknown as Context;
}

async function pagesFor(sourceNames: string[], signalScope: SignalScope = { kind: "full" }) {
  const args = { input: { locationId: LOCATION, limit: 1, sourceNames } };
  const context = contextWith(signalScope);
  const [events, alerts] = await Promise.all([
    eventsPage(null, args, context),
    alertsPage(null, args, context),
  ]);
  return {
    events: { ids: events.items.map((e) => e.id), totalCount: events.totalCount },
    alerts: { ids: alerts.items.map((a) => a.id), totalCount: alerts.totalCount },
  };
}

async function seedEvent(
  key: string,
  day: number,
  signals: Array<{ source: string; retracted?: boolean }>,
) {
  const at = new Date(Date.UTC(2026, 1, day));
  const event = await prisma.events.create({
    data: {
      types: ["FL"],
      isDummy: false,
      firstSignalCreatedAt: at,
      lastSignalCreatedAt: at,
      rank: 0,
      locationId: LOCATION,
    },
  });
  eventIds[key] = event.id;
  const alert = await prisma.alerts.create({ data: { eventId: event.id, status: "published" } });
  alertIds[key] = alert.id;
  for (const { source, retracted = false } of signals) {
    await prisma.signals.create({
      data: {
        sourceId: sourceIds[source]!,
        rawData: {},
        publishedAt: at,
        isDummy: false,
        retracted,
        originId: LOCATION,
        signalEvents: { create: { eventId: event.id, collectedAt: at } },
      },
    });
  }
}

describeIfDb("source filter on eventsPage and alertsPage", () => {
  beforeAll(async () => {
    await prisma.$executeRaw`INSERT INTO "locations" (id, name, level, ancestor_ids, geometry)
      VALUES (${LOCATION}, ${`${RUN} place`}, 0, '{}', ST_SetSRID(ST_MakePoint(0, 0), 4326))`;
    for (const name of [WANTED, OTHER]) {
      const source = await prisma.dataSources.create({ data: { name, type: "test", isActive: true } });
      sourceIds[name] = source.id;
    }
    await seedEvent("mixedOldest", 1, [{ source: WANTED }, { source: OTHER }]);
    await seedEvent("otherOnly", 2, [{ source: OTHER }]);
    await seedEvent("retractedWanted", 3, [{ source: WANTED, retracted: true }, { source: OTHER }]);
  });

  afterAll(async () => {
    await prisma.alerts.deleteMany({ where: { id: { in: Object.values(alertIds) } } });
    await prisma.signals.deleteMany({ where: { sourceId: { in: Object.values(sourceIds) } } });
    await prisma.events.deleteMany({ where: { id: { in: Object.values(eventIds) } } });
    await prisma.dataSources.deleteMany({ where: { id: { in: Object.values(sourceIds) } } });
    await prisma.locations.deleteMany({ where: { id: LOCATION } });
  });

  it("puts the only match on page 1 and counts only live matches", async () => {
    expect(await pagesFor([WANTED])).toEqual({
      events: { ids: [eventIds.mixedOldest], totalCount: 1 },
      alerts: { ids: [alertIds.mixedOldest], totalCount: 1 },
    });
  });

  it("does not reveal matches from a source the caller cannot read", async () => {
    const scope: SignalScope = { kind: "restricted", sourceIds: [sourceIds[OTHER]!] };
    expect(await pagesFor([WANTED], scope)).toEqual({
      events: { ids: [], totalCount: 0 },
      alerts: { ids: [], totalCount: 0 },
    });
  });

  it("treats an empty list as no filter", async () => {
    const { events, alerts } = await pagesFor([]);
    expect([events.totalCount, alerts.totalCount]).toEqual([3, 3]);
  });
});
