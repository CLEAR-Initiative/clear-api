/**
 * `eventsPendingAlert`'s two age bounds, against the real schema.
 *
 * The filter-shape tests in `pipeline-drain.resolver.test.ts` prove the Prisma
 * `where` is built correctly; they cannot prove which events it actually
 * returns, because the bounds are evaluated by Postgres. This suite does that,
 * replaying the shape of the 2026-11-28 incident: of 48 alerts raised in one
 * run, 24 had an onset older than 48h and one had an onset 424 days old,
 * because a fresh post about an old incident is indistinguishable from
 * breaking news to a gate that only looks at when we heard (clear #1732).
 *
 * Self-seeding and scoped to its own rows; run with `bun run test:db`.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "../../src/lib/prisma.js";
import { eventResolvers } from "../../src/resolvers/event.resolver.js";
import { describeIfDb } from "../helpers/db.js";
import type { Context } from "../../src/context.js";

const RUN = `epa-onset-${Date.now()}`;
const LOCATION = `${RUN}-loc`;
const GLIDE = "rs"; // conflict / remote violence, as the incident's events were
const DISASTER_TYPE = `${RUN}-dt`;
const eventIds: string[] = [];

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

/** An event in the queue's sights: severe enough, NRC-relevant, no alert yet. */
async function pendingEvent(opts: {
  label: string;
  /** Hours since the newest member signal was published — "when we heard". */
  heardHoursAgo: number;
  /** Hours since the event began; null = no resolvable onset. */
  onsetHoursAgo: number | null;
}) {
  const e = await prisma.events.create({
    data: {
      title: opts.label,
      types: [GLIDE],
      severity: 4,
      rank: 0,
      locationId: LOCATION,
      isDummy: false,
      firstSignalCreatedAt: ago(opts.heardHoursAgo),
      lastSignalCreatedAt: ago(opts.heardHoursAgo),
      startedAt: opts.onsetHoursAgo === null ? null : ago(opts.onsetHoursAgo),
    },
  });
  eventIds.push(e.id);
  return e.id;
}

const pipelineCtx = () =>
  ({
    prisma,
    user: { id: `${RUN}-user`, role: "pipeline" },
    session: null,
    authMethod: "api_key",
  }) as unknown as Context;

async function queue(maxAgeHours?: number): Promise<string[]> {
  const rows = (await eventResolvers.Query.eventsPendingAlert(
    {},
    { first: 500, minSeverity: 4, ...(maxAgeHours === undefined ? {} : { maxAgeHours }) },
    pipelineCtx(),
  )) as Array<{ id: string; title: string | null }>;
  // Other suites' events may share the database; keep to our own.
  return rows.filter((r) => eventIds.includes(r.id)).map((r) => r.title ?? r.id);
}

describeIfDb("eventsPendingAlert — onset bound", () => {
  beforeAll(async () => {
    await prisma.$executeRaw`INSERT INTO "locations" ("id", "name", "level", "ancestor_ids", "geometry")
      VALUES (${LOCATION}, 'Onsetland', 0, ARRAY[]::text[], ST_GeomFromText('POINT(0 0)', 4326))`;
    // The queue drops events whose types are all NRC-irrelevant, so the glide
    // code these events carry has to be relevant or nothing would surface and
    // every assertion below would pass for the wrong reason.
    await prisma.disasterTypes.create({
      data: {
        // Explicit id: with a generated one assigned to a `let`, a beforeAll
        // that failed before the assignment left afterAll deleting with
        // `id: undefined`, which Prisma treats as no filter at all — it would
        // delete every disaster type in the database.
        id: DISASTER_TYPE,
        disasterType: `${RUN}-remote-violence`,
        disasterClass: "conflict",
        glideNumber: GLIDE,
        nrcRelevant: true,
      },
    });

    // Seeded here, not in the test bodies: every `it` below asserts against
    // the whole queue, so running one in isolation (`-t`) must still see the
    // fixtures it reasons about.
    await Promise.all([
      pendingEvent({ label: "fresh onset", heardHoursAgo: 2, onsetHoursAgo: 3 }),
      pendingEvent({ label: "onset unknown", heardHoursAgo: 2, onsetHoursAgo: null }),
      pendingEvent({ label: "onset 4 days", heardHoursAgo: 2, onsetHoursAgo: 96 }),
      pendingEvent({ label: "onset 424 days", heardHoursAgo: 31, onsetHoursAgo: 424 * 24 }),
      pendingEvent({ label: "heard 5 days ago", heardHoursAgo: 120, onsetHoursAgo: 1 }),
      pendingEvent({ label: "heard 5 days ago, no onset", heardHoursAgo: 120, onsetHoursAgo: null }),
      pendingEvent({ label: "onset 9h", heardHoursAgo: 1, onsetHoursAgo: 9 }),
      pendingEvent({ label: "heard 11h", heardHoursAgo: 11, onsetHoursAgo: 1 }),
    ]);
  });

  afterAll(async () => {
    await prisma.events.deleteMany({ where: { id: { in: eventIds } } });
    await prisma.locations.deleteMany({ where: { id: LOCATION } });
    await prisma.disasterTypes.deleteMany({ where: { id: DISASTER_TYPE } });
  });

  it("suppresses a recently-reported event whose onset is old, and keeps the rest", async () => {
    // All four were heard inside the window, so bound 1 passes for each and
    // only the onset decides.
    const titles = await queue();

    expect(titles).toContain("fresh onset");
    // A null onset still alerts: for a breaking-news feed an unresolvable
    // onset is the normal case, so suppressing it would silence real alerts.
    expect(titles).toContain("onset unknown");
    // The two the incident was about.
    expect(titles).not.toContain("onset 4 days");
    expect(titles).not.toContain("onset 424 days");
  });

  it("still suppresses an old-signal event, onset or no onset", async () => {
    // Bound 1 on its own, unchanged: backdated backfill must not alert even
    // when its onset is recent.
    const titles = await queue();

    expect(titles).not.toContain("heard 5 days ago");
    expect(titles).not.toContain("heard 5 days ago, no onset");
  });

  it("applies a custom maxAgeHours to BOTH axes, not just the signal one", async () => {
    // Deliberately not a claim about the exact `gte` boundary: the resolver
    // takes its own `Date.now()` milliseconds after these rows were written,
    // so a row placed exactly at the cutoff lands just outside it and the
    // assertion would be a coin toss. What is checked is that a narrower
    // window really is applied, and to the onset as well as the signal.
    const titles = await queue(10);

    expect(titles).toContain("onset 9h"); // inside on both axes
    expect(titles).not.toContain("onset 4 days"); // onset axis excludes it
    expect(titles).not.toContain("heard 11h"); // signal axis excludes it
  });

  it("maxAgeHours=0 disables BOTH bounds, exposing the whole backlog", async () => {
    // The escape hatch for a deliberate replay: nothing is held back. Reads
    // only fixtures from beforeAll, so it passes when run on its own too.
    const titles = await queue(0);

    expect(titles).toContain("onset 424 days");
    expect(titles).toContain("heard 5 days ago");
  });
});
