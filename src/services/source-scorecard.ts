/**
 * Source scorecard v1 (#1615): whether each data feed arrives, and on time,
 * read-only from the Signals already stored.
 *
 * Per source, over a range of UTC days (default: the last 30 days):
 * - volume: ingested Signals by `collectedAt` (the instant CLEAR received
 *   them), per day zero-filled, and in total;
 * - continuity: the measured days with no ingested Signal. A day is measured
 *   once it has ended, as in source health (ADR-0017);
 * - freshness: the time from the latest `publishedAt` to the end of the
 *   range (or now, if sooner), null for a source never seen;
 * - ingest lag: `collectedAt − publishedAt` of the Signals received in the
 *   range, median and p90, null when none;
 * - schedule: the cadence from `EXPECTED_CADENCE_DAYS` and the on-schedule
 *   days from `summariseSourceHealth`, so it equals `SOURCES_ON_SCHEDULE` day
 *   for day. A source with no cadence entry is listed with a null cadence
 *   (« no cadence set »), never left out.
 *
 * The sources: every expected feed, even one with no row (`registered`
 * false), and every active `data_sources` row of an automated type
 * (`AUTOMATED_SOURCE_TYPES`). Human-entry sources are left out: their
 * Signals are not ingested ones, so they would read as silent every day.
 * Counts only; the caller makes shares.
 */

import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { GraphQLError } from "graphql";
import { ingestedSignal, resolveRange, utcDay } from "./detection-metrics.js";
import { EXPECTED_CADENCE_DAYS, fetchSourceDeliveryRows, summariseSourceHealth } from "./source-health-metrics.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Days in the default range, ending on the day of `to`. */
export const DEFAULT_SCORECARD_DAYS = 30;
/** The longest range scored: a quarter. `collected_at` has no index, so the range bounds the scan. */
export const MAX_SCORECARD_DAYS = 92;
/** `data_sources.type` values of the feeds a pipeline brings in; the others (organisation, manual…) are human entry or report citations. */
export const AUTOMATED_SOURCE_TYPES: readonly string[] = ["api", "email", "news", "webhook"];

export type SourceScorecardStatus = "NEVER_SEEN" | "NO_CADENCE_SET" | "NOT_MEASURED" | "ON_SCHEDULE" | "LATE";

export interface SourceScorecardInput {
  from?: Date | string | null;
  to?: Date | string | null;
  /** The relevance a Signal must reach to count as relevant (0 to 1); none = `relevantSignals` null. */
  relevanceThreshold?: number | null;
}

/** One source's `data_sources` row, or an expected feed with none. */
export interface ScorecardSourceRow {
  source: string;
  type: string | null;
  isActive: boolean | null;
}

/** Ingested Signals of one source received on one UTC day. */
export interface ScorecardDayCountRow {
  source: string;
  /** Whole UTC days since the epoch of `collectedAt`. */
  day: number;
  signals: number;
}

/** One source's latest `publishedAt` and the lag of its Signals received in the range. */
export interface ScorecardStatsRow {
  source: string;
  lastPublishedAt: Date | null;
  /** The latest `collectedAt` of an ingested Signal received in the range, up to `measuredAt`. */
  lastCollectedAt: Date | null;
  lagMedianSeconds: number | null;
  lagP90Seconds: number | null;
  /** Signals received in the range whose `publishedAt` is after their `collectedAt`. */
  negativeLagSignals: number;
  /** PROCESSED Signals received in the range that carry a relevance. */
  scoredSignals: number;
  /** Of those, relevance at or above the threshold; null when no threshold was given. */
  relevantSignals: number | null;
}

export interface SourceScorecardDay {
  source: string;
  /** 00:00 UTC of the day. */
  day: Date;
  signals: number;
  /** Null when the source has no cadence set. */
  onSchedule: boolean | null;
}

export interface SourceScorecardRow {
  source: string;
  /** False for an expected feed that has no `data_sources` row. */
  registered: boolean;
  type: string | null;
  isActive: boolean | null;
  status: SourceScorecardStatus;
  /** From `EXPECTED_CADENCE_DAYS`; null = no cadence set. */
  cadenceDays: number | null;
  signals: number;
  daysMeasured: number;
  daysWithoutSignal: number;
  /** Null when the source has no cadence set. */
  onScheduleDays: number | null;
  lastPublishedAt: Date | null;
  freshnessSeconds: number | null;
  /** The latest `collectedAt` of an ingested Signal received in the range, up to `measuredAt`; null when none. */
  lastCollectedAt: Date | null;
  /** Seconds from `lastCollectedAt` to `measuredAt`; null when none in the range. */
  silenceSeconds: number | null;
  ingestLagMedianSeconds: number | null;
  ingestLagP90Seconds: number | null;
  negativeLagSignals: number;
  /** PROCESSED Signals received in the range that carry a relevance (#1612). */
  scoredSignals: number;
  /** Of those, relevance at or above the threshold; null when no threshold was given. */
  relevantSignals: number | null;
}

export interface SourceScorecard {
  from: Date;
  to: Date;
  /** The instant freshness is measured at: the end of the range, or now if sooner. */
  measuredAt: Date;
  /** Expected feeds first, in `EXPECTED_CADENCE_DAYS` order, then the others by name. */
  sources: SourceScorecardRow[];
  /** Each source of `sources` per measured day, zero-filled, in `sources` order then ascending. */
  series: SourceScorecardDay[];
}

/** The range: `from`/`to` as given, else the `DEFAULT_SCORECARD_DAYS` UTC days ending on `to`'s day. */
export function resolveScorecardRange(input: SourceScorecardInput, now: Date): { from: Date; to: Date } {
  const to = input.to ?? now;
  const toDate = to instanceof Date ? to : new Date(to);
  const range =
    input.from != null || Number.isNaN(toDate.getTime())
      ? resolveRange({ from: input.from, to: input.to }, now)
      : resolveRange({ from: new Date((utcDay(toDate) - (DEFAULT_SCORECARD_DAYS - 1)) * DAY_MS), to: toDate }, now);
  if (utcDay(range.to) - utcDay(range.from) + 1 > MAX_SCORECARD_DAYS) {
    throw new GraphQLError(`The range can span at most ${MAX_SCORECARD_DAYS} UTC days.`, { extensions: { code: "BAD_USER_INPUT" } });
  }
  return range;
}

/** The relevance threshold as given, null when absent; anything outside 0 to 1 is refused. */
export function resolveRelevanceThreshold(input: SourceScorecardInput): number | null {
  const t = input.relevanceThreshold;
  if (t == null) return null;
  if (!Number.isFinite(t) || t < 0 || t > 1) {
    throw new GraphQLError("relevanceThreshold must be between 0 and 1.", { extensions: { code: "BAD_USER_INPUT" } });
  }
  return t;
}

/** The scorecard from the rows read, judging only the days that ended before `now`. */
export function summariseSourceScorecard(
  data: {
    sources: ScorecardSourceRow[];
    dayCounts: ScorecardDayCountRow[];
    stats: ScorecardStatsRow[];
    deliveries: Array<{ source: string; day: number }>;
  },
  range: { from: Date; to: Date },
  now: Date = new Date(),
  relevanceThreshold: number | null = null,
): SourceScorecard {
  const measuredAt = new Date(Math.min(range.to.getTime(), now.getTime()));
  const firstDay = utcDay(range.from);
  const lastDay = Math.min(utcDay(range.to), utcDay(now) - 1);

  const rowByName = new Map(data.sources.map((row) => [row.source, row]));
  const expected = Object.keys(EXPECTED_CADENCE_DAYS);
  const others = [...rowByName.keys()].filter((name) => !(name in EXPECTED_CADENCE_DAYS)).sort();
  const names = [...expected, ...others];

  const health = summariseSourceHealth(
    data.deliveries,
    range,
    expected.map((source) => ({ source, cadenceDays: EXPECTED_CADENCE_DAYS[source]! })),
    "DAY",
    now,
  );
  const onScheduleByDay = new Map<string, boolean>();
  for (const cell of health.series) {
    if (cell.days > 0) onScheduleByDay.set(`${cell.source}|${utcDay(cell.start)}`, cell.onScheduleDays > 0);
  }
  const healthBySource = new Map(health.bySource.map((row) => [row.source, row]));

  const counts = new Map<string, number>();
  for (const row of data.dayCounts) counts.set(`${row.source}|${row.day}`, Number(row.signals));
  const statsBySource = new Map(data.stats.map((row) => [row.source, row]));

  const sources: SourceScorecardRow[] = [];
  const series: SourceScorecardDay[] = [];
  for (const source of names) {
    const row = rowByName.get(source);
    const cadenceDays = EXPECTED_CADENCE_DAYS[source] ?? null;
    let signals = 0;
    let daysMeasured = 0;
    let daysWithoutSignal = 0;
    let lastOnSchedule: boolean | null = null;
    for (let day = firstDay; day <= lastDay; day++) {
      const n = counts.get(`${source}|${day}`) ?? 0;
      const onSchedule = cadenceDays == null ? null : (onScheduleByDay.get(`${source}|${day}`) ?? false);
      series.push({ source, day: new Date(day * DAY_MS), signals: n, onSchedule });
      signals += n;
      daysMeasured++;
      if (n === 0) daysWithoutSignal++;
      lastOnSchedule = onSchedule;
    }
    const stats = statsBySource.get(source);
    const lastPublishedAt = stats?.lastPublishedAt ? new Date(stats.lastPublishedAt) : null;
    const lastCollectedAt = stats?.lastCollectedAt ? new Date(stats.lastCollectedAt) : null;
    const status: SourceScorecardStatus =
      lastPublishedAt == null
        ? "NEVER_SEEN"
        : cadenceDays == null
          ? "NO_CADENCE_SET"
          : lastOnSchedule == null
            ? "NOT_MEASURED"
            : lastOnSchedule
              ? "ON_SCHEDULE"
              : "LATE";
    sources.push({
      source,
      registered: row != null && row.type != null,
      type: row?.type ?? null,
      isActive: row?.isActive ?? null,
      status,
      cadenceDays,
      signals,
      daysMeasured,
      daysWithoutSignal,
      onScheduleDays: cadenceDays == null ? null : (healthBySource.get(source)?.onScheduleDays ?? 0),
      lastPublishedAt,
      freshnessSeconds: lastPublishedAt == null ? null : Math.max(0, (measuredAt.getTime() - lastPublishedAt.getTime()) / 1000),
      lastCollectedAt,
      silenceSeconds: lastCollectedAt == null ? null : Math.max(0, (measuredAt.getTime() - lastCollectedAt.getTime()) / 1000),
      ingestLagMedianSeconds: stats?.lagMedianSeconds == null ? null : Number(stats.lagMedianSeconds),
      ingestLagP90Seconds: stats?.lagP90Seconds == null ? null : Number(stats.lagP90Seconds),
      negativeLagSignals: Number(stats?.negativeLagSignals ?? 0),
      scoredSignals: Number(stats?.scoredSignals ?? 0),
      relevantSignals: relevanceThreshold == null ? null : Number(stats?.relevantSignals ?? 0),
    });
  }
  return { from: range.from, to: range.to, measuredAt, sources, series };
}

/**
 * The `data_sources` rows to score: active rows of an automated type, and the
 * rows of the expected feeds. A report publisher (`organisation`) may share a
 * feed's name (`resolveDataSource` matches publishers only among themselves),
 * so it is never taken for the feed.
 */
export async function fetchScorecardSources(prisma: PrismaClient): Promise<Array<ScorecardSourceRow & { id: string }>> {
  return prisma.$queryRaw<Array<ScorecardSourceRow & { id: string }>>`
    SELECT ds."id" AS "id", ds."name" AS "source", ds."type" AS "type", ds."is_active" AS "isActive"
    FROM "data_sources" ds
    WHERE (ds."is_active" AND ds."type" IN (${Prisma.join([...AUTOMATED_SOURCE_TYPES])}))
       OR (ds."name" IN (${Prisma.join(Object.keys(EXPECTED_CADENCE_DAYS))}) AND ds."type" <> 'organisation')
  `;
}

/** Ingested Signals per source and UTC day of `collectedAt`, over the range's whole days. */
export async function fetchScorecardDayCounts(
  prisma: PrismaClient,
  range: { from: Date; to: Date },
): Promise<ScorecardDayCountRow[]> {
  const from = new Date(utcDay(range.from) * DAY_MS);
  const until = new Date((utcDay(range.to) + 1) * DAY_MS);
  return prisma.$queryRaw<ScorecardDayCountRow[]>`
    SELECT ds."name" AS "source", FLOOR(EXTRACT(EPOCH FROM s."collected_at") / 86400)::int AS "day", COUNT(*)::int AS "signals"
    FROM "signals" s
    JOIN "data_sources" ds ON ds."id" = s."source_id"
    WHERE s."collected_at" >= ${from}
      AND s."collected_at" < ${until}
      AND ${ingestedSignal("s")}
    GROUP BY 1, 2
  `;
}

/**
 * Per listed source (by id): the latest `publishedAt` of an ingested Signal
 * CLEAR had received by `measuredAt` (published and collected by then, so a
 * late arrival does not change a past scorecard), read one source at a time from the newest down (the
 * `published_at` index), and the lag of the ingested Signals received in the
 * range's whole days, in one pass over the range. The same pass counts the
 * PROCESSED ones that carry a relevance (#1612), and those at or above the
 * threshold (none given: compared with NULL, so 0, and reported as null).
 */
export async function fetchScorecardStats(
  prisma: PrismaClient,
  sources: Array<{ id: string; source: string }>,
  range: { from: Date; to: Date },
  measuredAt: Date,
  relevanceThreshold: number | null = null,
): Promise<ScorecardStatsRow[]> {
  if (sources.length === 0) return [];
  const from = new Date(utcDay(range.from) * DAY_MS);
  const until = new Date((utcDay(range.to) + 1) * DAY_MS);
  return prisma.$queryRaw<ScorecardStatsRow[]>`
    WITH lag AS (
      SELECT s."source_id",
        percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM s."collected_at" - s."published_at"))::float8 AS "lagMedianSeconds",
        percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM s."collected_at" - s."published_at"))::float8 AS "lagP90Seconds",
        COUNT(*) FILTER (WHERE s."published_at" > s."collected_at")::int AS "negativeLagSignals",
        MAX(s."collected_at") FILTER (WHERE s."collected_at" <= ${measuredAt}) AS "lastCollectedAt",
        COUNT(*) FILTER (WHERE s."status" = 'PROCESSED' AND s."relevance" IS NOT NULL)::int AS "scoredSignals",
        COUNT(*) FILTER (WHERE s."status" = 'PROCESSED' AND s."relevance" >= ${relevanceThreshold}::float8)::int AS "relevantSignals"
      FROM "signals" s
      WHERE s."collected_at" >= ${from}
        AND s."collected_at" < ${until}
        AND ${ingestedSignal("s")}
      GROUP BY 1
    )
    SELECT ds."name" AS "source", latest."published_at" AS "lastPublishedAt", lag."lastCollectedAt",
      lag."lagMedianSeconds", lag."lagP90Seconds", COALESCE(lag."negativeLagSignals", 0)::int AS "negativeLagSignals",
      COALESCE(lag."scoredSignals", 0)::int AS "scoredSignals", COALESCE(lag."relevantSignals", 0)::int AS "relevantSignals"
    FROM "data_sources" ds
    LEFT JOIN LATERAL (
      SELECT s."published_at"
      FROM "signals" s
      WHERE s."source_id" = ds."id"
        AND s."published_at" <= ${measuredAt}
        AND s."collected_at" <= ${measuredAt}
        AND ${ingestedSignal("s")}
      ORDER BY s."published_at" DESC
      LIMIT 1
    ) latest ON TRUE
    LEFT JOIN lag ON lag."source_id" = ds."id"
    WHERE ds."id" IN (${Prisma.join(sources.map((s) => s.id))})
  `;
}

/** The scorecard over the requested range. */
export async function computeSourceScorecard(
  prisma: PrismaClient,
  input: SourceScorecardInput,
  now: Date = new Date(),
): Promise<SourceScorecard> {
  const range = resolveScorecardRange(input, now);
  const relevanceThreshold = resolveRelevanceThreshold(input);
  const measuredAt = new Date(Math.min(range.to.getTime(), now.getTime()));
  const expected = Object.entries(EXPECTED_CADENCE_DAYS).map(([source, cadenceDays]) => ({ source, cadenceDays }));
  const sources = await fetchScorecardSources(prisma);
  const [dayCounts, stats, deliveries] = await Promise.all([
    fetchScorecardDayCounts(prisma, range),
    fetchScorecardStats(prisma, sources, range, measuredAt, relevanceThreshold),
    fetchSourceDeliveryRows(prisma, range, expected),
  ]);
  return summariseSourceScorecard({ sources, dayCounts, stats, deliveries }, range, now, relevanceThreshold);
}
