import { GraphQLError } from "graphql";
import type { Context } from "../context.js";
import type { InputJsonValue } from "../generated/prisma/internal/prismaNamespace.js";
import { isPlatformAdmin, requireContentReader, requireRole, requireTeamContentWriter, requireAdminOrTeamAnalystForLocations, PIPELINE_ROLE, isPipelineRole } from "../utils/auth-guard.js";
import { logActivity } from "../utils/activity-log.js";
import { isAllowedContentType, normaliseMimeType } from "../utils/upload-policy.js";
import { isUniqueViolation } from "../utils/prisma-errors.js";
import { createPointLocation, getLocationIdsWithDescendants } from "../utils/geo-resolve.js";
import { buildLocationFilterForTeam } from "../utils/location-scope.js";
import { assertSignalReadable, canReadSignal, withSignalScope } from "../utils/signal-access.js";
import { OPEN_CHALLENGE_STATUS } from "./signalLocationChallenge.resolver.js";
import { uploadFileToS3 } from "../services/s3.js";
import { logRefusedWrite, writeSignalLocation, writeSignalSeverity } from "../services/signal-decided-fields.js";
import { recordDecisionIfPerson } from "../services/decision-records.js";
import { isPipelineCaller } from "../utils/pipeline-caller.js";
import { arrivalOutcome, writeProcessedOutcomes, writeRelocatedOutcome, type RunKind } from "../services/signal-location-outcomes.js";

/** One other site to store on a Signal (`setSignalOtherSites`, ADR-0025). */
type SignalSiteInput = { locationId: string; name?: string | null; kind?: "NAMED_SITE" | null };
/** A `signal_sites` row with its location loaded. */
type SiteRow = { locationId: string; location: unknown; name: string | null; kind: string };
type SignalLocationIds = { locationId?: string | null; originId?: string | null; destinationId?: string | null };
/** The locations a Signal shows on its own: general, origin, destination. */
function signalLocationIds(signal: SignalLocationIds): Set<string> {
  return new Set([signal.locationId, signal.originId, signal.destinationId].filter((x): x is string => Boolean(x)));
}

/** The only `data_sources` names `createManualSignal` accepts. Exported so the
 *  migration that creates those rows can be checked against this list rather
 *  than a second copy of it: adding a name here without adding it to
 *  `20261121140000_ensure_trusted_manual_data_sources` fails
 *  tests/db/trusted-manual-data-sources.db.test.ts (clear #1568). */
export const TRUSTED_SOURCE_NAMES = new Set(["field_officer", "partner", "government"]);

/** A lowercase UUIDv5, the only Signal id a caller may supply. The same shape
 *  is one branch of the `signals_id_format` CHECK. */
const PIPELINE_SIGNAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A Signal a person entered: its payload carries `rawData.manual`. */
const isManualPayload = (rawData: unknown): boolean =>
  (rawData as { manual?: unknown } | null)?.manual === true;

/** Refuses a supplied id unless the pipeline or a platform admin sends it as a
 *  lowercase UUIDv5 on a non-manual payload with an externalId, so callers
 *  can't inject arbitrary ids. */
function assertSuppliedSignalId(input: CreateSignalInput, context: Context): void {
  if (input.id == null) return;
  // The pipeline mints Signal ids, so PIPELINE_ROLE is named here alongside
  // the global admin. It used to gate on `isPlatformAdmin` alone — four lines
  // after the caller had already been admitted by `isPipelineRole` above —
  // which refused every push from an environment whose key is provisioned as
  // `pipeline` rather than `admin` (#430, clear #1846).
  //
  // Named here rather than folded into `isPlatformAdmin`: that predicate is
  // the org/team scope bypass at ~49 sites, a third of which guard a person's
  // decision or another user's PII and must keep excluding service roles.
  // Widening it is a deliberate auth change, tracked separately.
  //
  // A team analyst could otherwise take the v5 id of a future pipeline record
  // under another externalId, and that record's push would then fail with
  // CONFLICT for good (ADR-0023).
  if (!isPipelineRole(context.user) && !isPlatformAdmin(context.user)) {
    throw new GraphQLError("Only the pipeline or a platform admin can supply a Signal id", {
      extensions: { code: "FORBIDDEN" },
    });
  }
  if (!PIPELINE_SIGNAL_ID.test(input.id) || !input.externalId || isManualPayload(input.rawData)) {
    throw new GraphQLError(
      "createSignal accepts an id only as a lowercase UUIDv5, with an externalId, on a non-manual payload",
      { extensions: { code: "BAD_USER_INPUT" } },
    );
  }
}

interface FileUpload {
  filename: string;
  mimetype: string;
  encoding: string;
  createReadStream: () => NodeJS.ReadableStream;
}

interface CreateManualSignalInput {
  sourceId: string;
  title: string;
  description: string;
  severity?: number;
  url?: string;
  /** Media URLs (pre-uploaded via /api/upload endpoint) */
  mediaUrls?: string[];
  /** Media files (direct upload via graphql-upload) */
  media?: Promise<FileUpload>[];
  locationId?: string;
  originId?: string;
  destinationId?: string;
  lat?: number;
  lng?: number;
  metadata?: Record<string, unknown>;
  /**
   * Team the signal is filed under. Used only for authorisation — when
   * present, a caller with any team membership on this team is admitted
   * even without a global `admin` role. The signal itself has no team
   * column; team scope is derived from location.
   */
  teamId?: string;
}

type DateAccuracy = "DAY" | "WEEK" | "MONTH" | "YEAR";

interface CreateSignalInput {
  /** Pipeline-minted Signal id: a lowercase UUIDv5, accepted only with an
   *  externalId and never on a manual payload. Absent → Prisma mints a cuid. */
  id?: string | null;
  sourceId: string;
  /** Stable upstream id for idempotent ingestion. If set and a row with
   *  the same (sourceId, externalId) exists, the existing row is returned. */
  externalId?: string;
  /** Fingerprint of rawData for a revisable source (e.g. IDMC). Optional —
   *  seeding it at creation makes an immediate follow-up
   *  updateSignalContent call (same hash) a correct no-op. */
  contentHash?: string;
  rawData: Record<string, unknown>;
  /** Pointer to the raw payload blob in the S3 data lake (Dagster ingest). */
  rawS3Key?: string;
  publishedAt: string;
  collectedAt?: string;
  url?: string;
  title?: string;
  description?: string;
  severity?: number;
  /** Reported casualties (e.g. ACLED `fatalities`, parsed from Dataminr text). */
  casualties?: number;
  /** Structured event attributes from the shared event-classification LLM. */
  startDate?: string;
  startDateAccuracy?: DateAccuracy;
  endDate?: string;
  endDateAccuracy?: DateAccuracy;
  magnitude?: number;
  magnitudeUnit?: string;
  actors?: string[];
  /** Admin-0 location ids the extracted event touches (countries relation). */
  countryIds?: string[];
  /** Media URLs from source (stored directly, no S3 upload) */
  media?: string[];
  originId?: string;
  destinationId?: string;
  locationId?: string;
  lat?: number;
  lng?: number;
  /** Output of clear-pipeline's text-based geoparser, stored verbatim. */
  geoparsedData?: Record<string, unknown>;
  /** Optional human-readable name for the L4 point that gets created
   *  when lat/lng are supplied but locationId is not. The pipeline fills
   *  this with the geoparser's top candidate suffixed " (unresolved)"
   *  when Nominatim missed. Falls back to a coord-based label when
   *  omitted; the signal `title` is never used here so headline-style
   *  paragraphs don't leak into the locations table. */
  pointName?: string;
  /** The admin-0 location id the source says the point is in. A lat/lng just
   *  outside that country is moved inside it before the L4 point's parent is
   *  resolved — see `createPointLocation` (clear #2236). */
  countryLocationId?: string;
  /** The clear-pipeline git SHA and Dagster run id, kept on the Signal's
   *  location Outcome (ADR-0020). */
  pipelineVersion?: string | null;
  runId?: string | null;
}

/** In-place change to an existing signal, identified by `id` or by
 *  (sourceId, externalId). `contentHash` gates the content write and
 *  `retracted` the flag write; a no-op re-send leaves the row untouched. */
interface UpdateSignalContentInput {
  id?: string | null;
  sourceId?: string | null;
  externalId?: string | null;
  contentHash: string;
  /** Null or absent leaves the stored flag unchanged. */
  retracted?: boolean | null;
  /** Null or absent leaves it unchanged. A change alone is metadata-only. */
  rawS3Key?: string | null;
  rawData: Record<string, unknown>;
  url?: string;
  title?: string;
  description?: string | null;
  severity?: number;
  casualties?: number;
  /** Structured event attributes from the event-extraction LLM. Absent
   *  (undefined) leaves the stored value unchanged; an explicit null clears a
   *  nullable field; countryIds replaces the set ([] clears it). */
  startDate?: string | null;
  startDateAccuracy?: DateAccuracy | null;
  endDate?: string | null;
  endDateAccuracy?: DateAccuracy | null;
  magnitude?: number | null;
  magnitudeUnit?: string | null;
  actors?: string[];
  countryIds?: string[];
  originId?: string;
  destinationId?: string;
  locationId?: string;
  lat?: number;
  lng?: number;
  geoparsedData?: Record<string, unknown>;
  pointName?: string;
  /** Same meaning as on CreateSignalInput. */
  countryLocationId?: string;
}

/** Date column from an ISO string, keeping absent (undefined) and cleared
 *  (null) distinct — an explicit null clears, an omitted field is untouched. */
function dateOrKeep(value: string | null | undefined): Date | null | undefined {
  if (value === undefined || value === null) return value;
  return new Date(value);
}

/** `countryIds` must reference admin-0 (country) locations; throws BAD_USER_INPUT
 *  otherwise so a state/city/point can't be attached as a "country". */
async function assertCountryLocations(
  prisma: Context["prisma"],
  ids: string[] | null | undefined,
): Promise<void> {
  if (!ids || ids.length === 0) return;
  const unique = [...new Set(ids)];
  const rows = await prisma.locations.findMany({
    where: { id: { in: unique } },
    select: { id: true, level: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r.level]));
  const bad = unique.filter((id) => byId.get(id) !== 0);
  if (bad.length > 0) {
    throw new GraphQLError(
      `countryIds must be admin-0 (country) locations; not a country (or not found): ${bad.join(", ")}`,
      { extensions: { code: "BAD_USER_INPUT" } },
    );
  }
}

/** Resolve a signal's locationId: pass through an explicit id, or fall back
 *  to creating an L4 point location from lat/lng. Shared by createSignal and
 *  updateSignalContent so a revision resolves location the same way a
 *  fresh signal does. */
async function resolveLocationId(
  context: Context,
  { locationId, lat, lng, pointName, countryLocationId }: {
    locationId?: string;
    lat?: number;
    lng?: number;
    pointName?: string;
    countryLocationId?: string;
  },
): Promise<string | undefined> {
  if (locationId) return locationId;
  if (lat != null && lng != null) {
    const pointLoc = await createPointLocation(
      context.prisma, lat, lng, pointName ?? undefined, countryLocationId ?? undefined,
    );
    return pointLoc.id;
  }
  return undefined;
}

type SignalStatusValue = "NEW" | "PROCESSED" | "FAILED" | "NEEDS_RECOMPUTE";

/** Status after an effective change. "Already grouped" is decided by the
 *  signal_to_events link, not by status: a NEW row the drain linked but has
 *  not yet marked still needs its events recomputed. FAILED is terminal. */
export function statusAfterChange(current: SignalStatusValue, linked: boolean): SignalStatusValue {
  if (current === "FAILED") return "FAILED";
  // Unlinked = never grouped, or dropped as irrelevant (still PROCESSED): no events to
  // recompute. NEW sends a revision that makes it relevant back through classification.
  if (!linked) return "NEW";
  return "NEEDS_RECOMPUTE";
}

const CONTENT_UPDATE_MAX_ATTEMPTS = 4;
/** Batch cap for requeueSignals - one updateMany per call. */
const MAX_REQUEUE_IDS = 500;

function signalKeyWhere(input: UpdateSignalContentInput) {
  if (input.id) return { id: input.id };
  if (input.sourceId && input.externalId) {
    return { sourceId_externalId: { sourceId: input.sourceId, externalId: input.externalId } };
  }
  throw new GraphQLError(
    "updateSignalContent needs either id or both sourceId and externalId",
    { extensions: { code: "BAD_USER_INPUT" } },
  );
}

/** ACLED's `geo_precision` (1 exact place, 2 town/area centroid, 3 district
 * or region centroid) from a stored ACLED payload; null for any other source
 * or value. Only this one number leaves `rawData`, never the payload. */
export function acledGeoPrecision(externalId: string | null | undefined, rawData: unknown): number | null {
  if (!externalId?.startsWith("acled:")) return null;
  // ACLED sends a number or a numeric string. Anything else (true, [1]) is
  // unknown, not "exact": Number() would turn those into 1.
  const raw = (rawData as { geo_precision?: unknown } | null)?.geo_precision;
  const value = typeof raw === "number" ? raw : typeof raw === "string" && /^[123]$/.test(raw.trim()) ? Number(raw) : NaN;
  return value === 1 || value === 2 || value === 3 ? value : null;
}

const COORDINATE = /^-?\d{1,3}(\.\d+)?$/;

/** ACLED's own `latitude` or `longitude` from a stored ACLED payload, in
 * decimal degrees; null for any other source, a missing value or one out of
 * range. Only this number leaves `rawData`. */
export function acledCoordinate(
  externalId: string | null | undefined,
  rawData: unknown,
  axis: "latitude" | "longitude",
): number | null {
  if (!externalId?.startsWith("acled:")) return null;
  const raw = (rawData as Record<string, unknown> | null)?.[axis];
  const value =
    typeof raw === "number" ? raw : typeof raw === "string" && COORDINATE.test(raw.trim()) ? Number(raw) : NaN;
  const limit = axis === "latitude" ? 90 : 180;
  return Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
}

type AcledParent = { id: string; externalId?: string | null; rawData?: unknown };

/** The two columns the ACLED source fields read, or null when the parent is
 * known not to be ACLED. A findMany without `select` already carries both; a
 * narrower parent reads only these two. */
async function acledPayload(
  parent: AcledParent,
  prisma: Context["prisma"],
): Promise<{ externalId: string | null; rawData: unknown } | null> {
  if (parent.externalId !== undefined && !parent.externalId?.startsWith("acled:")) return null;
  if (parent.rawData !== undefined && parent.externalId !== undefined) {
    return { externalId: parent.externalId, rawData: parent.rawData };
  }
  return prisma.signals.findUnique({
    where: { id: parent.id },
    select: { externalId: true, rawData: true },
  });
}

export const signalResolvers = {
  Query: {
    signals: async (_parent: unknown, args: { teamId?: string; includeDummy?: boolean }, context: Context) => {
      requireContentReader(context);
      // An API-only developer sees Signals only from the data sources an admin
      // granted them. Errors rather than returning [] here, so "you may not see
      // this" never reads as "there is no data" on an explicit Signal query.
      assertSignalReadable(context.signalScope);
      const dummyFilter = args.includeDummy ? {} : { isDummy: false };
      // No teamId: any authenticated user gets the global feed, narrowed to
      // whatever the caller's signal scope allows.
      if (!args.teamId) {
        return context.prisma.signals.findMany({
          where: withSignalScope(context.signalScope, dummyFilter),
        });
      }
      // teamId provided: apply that team's location filter without
      // requiring the caller to be a member — the team scope is just a
      // view filter now, not an access gate.
      const filter = await buildLocationFilterForTeam(context.prisma, args.teamId);
      return context.prisma.signals.findMany({
        where: withSignalScope(context.signalScope, { ...filter, ...dummyFilter }),
      });
    },
    signalsByLocation: async (_parent: unknown, args: { locationId: string }, context: Context) => {
      requireContentReader(context);
      assertSignalReadable(context.signalScope);
      const locationIds = await getLocationIdsWithDescendants(context.prisma, args.locationId);
      return context.prisma.signals.findMany({
        where: withSignalScope(context.signalScope, {
          OR: [
            { originId: { in: locationIds } },
            { destinationId: { in: locationIds } },
            { locationId: { in: locationIds } },
          ],
        }),
      });
    },
    signal: async (_parent: unknown, args: { id: string }, context: Context) => {
      requireContentReader(context);
      const { DEFAULT_LOCALE } = await import("../utils/locales.js");
      const tr =
        context.locale === DEFAULT_LOCALE
          ? undefined
          : { translations: { where: { locale: context.locale } } };
      const locInclude = tr ? { include: tr } : undefined;
      // Preload signal-detail's outer chain: source, 3 signal-locations
      // (with translations at non-canonical locale), and signalEvents +
      // related events (with translations). Event.signals fires its
      // own per-event findMany for each related event — that's
      // acceptable at the observed related-event counts (~10) but
      // can't be folded any deeper without blowing the SSH tunnel's
      // effective throughput (a previous version included the events'
      // own signalEvents.signal chain and wedged at 2+ minutes).
      const include = {
        source: true,
        signalEvents: {
          include: {
            event: locInclude ? { include: tr } : true,
          },
          take: 25,
        },
        ...(locInclude
          ? {
              generalLocation: locInclude,
              originLocation: locInclude,
              destinationLocation: locInclude,
            }
          : {}),
      };
      const found = await context.prisma.signals.findUnique({
        where: { id: args.id },
        include,
      });
      // Out-of-scope reads as "not found": a restricted caller must not be able
      // to probe which Signal ids exist by distinguishing 403 from null.
      return canReadSignal(context.signalScope, found) ? found : null;
    },

    // The Dagster event-driven drain: signals awaiting downstream processing
    // (status = NEW), oldest-first so ingestion order is preserved. `source`
    // filters by DataSource name (e.g. "dataminr") so a per-source consumer can
    // drain just its own backlog. Admin/pipeline only.
    pendingSignals: async (
      _parent: unknown,
      args: { first?: number | null; source?: string | null },
      context: Context,
    ) => {
      requireRole(context, ["admin", "pipeline"]);
      const take = Math.min(Math.max(args.first ?? 100, 1), 500);
      return context.prisma.signals.findMany({
        where: {
          status: "NEW",
          // Retracted or already-linked rows are not first groupings
          // (linked ones are served by pendingRecomputes).
          retracted: false,
          signalEvents: { none: {} },
          isDummy: false,
          ...(args.source ? { source: { name: args.source } } : {}),
        },
        orderBy: { publishedAt: "asc" },
        take,
      });
    },

    // Signals whose events must be re-aggregated. A NEW row that is already
    // linked had a change land mid-grouping. Retracted rows are included:
    // removing them from event totals is the work.
    pendingRecomputes: async (
      _parent: unknown,
      args: { first?: number | null },
      context: Context,
    ) => {
      requireRole(context, ["admin", "pipeline"]);
      const take = Math.min(Math.max(args.first ?? 100, 1), 500);
      return context.prisma.signals.findMany({
        where: {
          isDummy: false,
          OR: [
            { status: "NEEDS_RECOMPUTE" },
            { status: "NEW", signalEvents: { some: {} } },
          ],
        },
        orderBy: [{ publishedAt: "asc" }, { id: "asc" }],
        take,
      });
    },

    eventMembers: async (
      _parent: unknown,
      args: { eventId: string; first?: number | null },
      context: Context,
    ) => {
      requireRole(context, ["admin", "pipeline"]);
      return context.prisma.signals.findMany({
        where: { retracted: false, signalEvents: { some: { eventId: args.eventId } } },
        orderBy: [{ publishedAt: "desc" }, { id: "asc" }],
        ...(args.first != null ? { take: Math.max(args.first, 1) } : {}),
      });
    },
  },
  Mutation: {
    createSignal: async (
      _parent: unknown,
      args: { input: CreateSignalInput },
      context: Context,
    ) => {
      const { input } = args;

      const dataSource = await context.prisma.dataSources.findUnique({
        where: { id: input.sourceId },
      });
      if (!dataSource) {
        throw new GraphQLError("DataSource not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      // Elevated gate, scoped to the signal's input locations. The pipeline
      // integrations (Dataminr, ACLED, GDACS) authenticate as a system admin
      // user via API key and pass unconditionally; a human caller must be a
      // team analyst whose location scope covers the signal's input locations.
      // (lat/lng-only signals carry no input location id — those remain
      // admin/pipeline-only via the empty-scope path.)
      // clear-pipeline's service role writes this too (#430).
      if (!isPipelineRole(context.user)) await requireAdminOrTeamAnalystForLocations(context, [
        input.originId,
        input.destinationId,
        input.locationId,
      ]);
      await assertCountryLocations(context.prisma, input.countryIds);
      assertSuppliedSignalId(input, context);

      // Idempotent ingestion: if an externalId is provided and a signal
      // already exists for (sourceId, externalId), return it as-is. This
      // makes the mutation safe to retry and prevents duplicate rows when
      // the upstream poller's Redis seen-set has expired.
      if (input.externalId) {
        const existing = await context.prisma.signals.findUnique({
          where: {
            sourceId_externalId: {
              sourceId: input.sourceId,
              externalId: input.externalId,
            },
          },
        });
        if (existing) return existing;
      }

      // Resolve lat/lng to a level-4 point location if no explicit
      // locationId is provided. We pass `pointName` not `title` —
      // signal titles for some sources (e.g. Dataminr) are full alert
      // paragraphs, so using them as the L4 name pollutes the locations
      // table with non-place strings.
      const locationId = await resolveLocationId(context, {
        locationId: input.locationId,
        lat: input.lat,
        lng: input.lng,
        pointName: input.pointName,
        countryLocationId: input.countryLocationId,
      });

      const collectedAt = input.collectedAt ? new Date(input.collectedAt) : new Date();
      // The Outcome log (ADR-0020): where the Signal arrived, written with it.
      // A Signal a person entered (`rawData.manual`) measures the person.
      const outcome =
        isManualPayload(input.rawData)
          ? null
          : await arrivalOutcome(
              context.prisma,
              { collectedAt, locationId, originId: input.originId, destinationId: input.destinationId },
              { pipelineVersion: input.pipelineVersion, runId: input.runId },
            );

      try {
        return await context.prisma.signals.create({
          data: {
            ...(input.id != null ? { id: input.id } : {}),
            ...(outcome ? { locationOutcomes: { create: outcome } } : {}),
            sourceId: input.sourceId,
            externalId: input.externalId,
            contentHash: input.contentHash,
            rawData: input.rawData as InputJsonValue,
            rawS3Key: input.rawS3Key,
            publishedAt: new Date(input.publishedAt),
            collectedAt,
            url: input.url,
            title: input.title,
            description: input.description,
            severity: input.severity,
            casualties: input.casualties,
            startDate: input.startDate ? new Date(input.startDate) : undefined,
            startDateAccuracy: input.startDateAccuracy ?? undefined,
            endDate: input.endDate ? new Date(input.endDate) : undefined,
            endDateAccuracy: input.endDateAccuracy ?? undefined,
            magnitude: input.magnitude ?? undefined,
            magnitudeUnit: input.magnitudeUnit ?? undefined,
            actors: input.actors ?? undefined,
            ...(input.countryIds && input.countryIds.length > 0
              ? { countries: { connect: input.countryIds.map((cid) => ({ id: cid })) } }
              : {}),
            media: input.media ?? [],
            originId: input.originId,
            destinationId: input.destinationId,
            locationId,
            geoparsedData: input.geoparsedData as InputJsonValue | undefined,
          },
        });
      } catch (err: unknown) {
        if (!isUniqueViolation(err)) throw err;
        // Which constraint clashed is read from the rows, not from the error's
        // metadata, whose shape depends on the Prisma driver adapter.
        //
        // A row already holding the supplied id is a concurrent create of the
        // same Signal only when it has this (sourceId, externalId); any other
        // holder is a real id collision.
        if (input.id != null) {
          const holder = await context.prisma.signals.findUnique({ where: { id: input.id } });
          if (holder?.sourceId === input.sourceId && holder.externalId === input.externalId) return holder;
          if (holder) {
            throw new GraphQLError(
              `Signal id ${input.id} already belongs to (sourceId ${holder.sourceId}, externalId ${holder.externalId}), ` +
                `not (sourceId ${input.sourceId}, externalId ${input.externalId})`,
              { extensions: { code: "CONFLICT" } },
            );
          }
        }
        // Otherwise the clash is on (sourceId, externalId): a concurrent
        // writer got there first, so return that row and stay idempotent.
        if (input.externalId) {
          const existing = await context.prisma.signals.findUnique({
            where: {
              sourceId_externalId: {
                sourceId: input.sourceId,
                externalId: input.externalId,
              },
            },
          });
          if (existing) return existing;
        }
        throw err;
      }
    },

    // Drain completion: the Dagster downstream marks signals PROCESSED (or
    // FAILED on terminal failure) once classify→group→alert has run. Returns
    // the number of rows updated. Admin/pipeline only. Idempotent — re-marking
    // an already-processed signal is a harmless no-op update.
    markSignalsProcessed: async (
      _parent: unknown,
      args: {
        ids?: string[] | null;
        items?: { id: string; revision: number; relevance?: number | null }[] | null;
        status?: SignalStatusValue | null;
        runKind?: RunKind | null;
        pipelineVersion?: string | null;
        runId?: string | null;
      },
      context: Context,
    ) => {
      requireRole(context, ["admin", "pipeline"]);
      const hasIds = args.ids != null;
      const hasItems = args.items != null;
      if (hasIds === hasItems) {
        throw new GraphQLError(
          "markSignalsProcessed needs exactly one of ids or items",
          { extensions: { code: "BAD_USER_INPUT" } },
        );
      }
      // NEW / NEEDS_RECOMPUTE would leave pending work alongside a
      // processedAt, a contradictory row.
      if (args.status === "NEW" || args.status === "NEEDS_RECOMPUTE") {
        throw new GraphQLError(
          "markSignalsProcessed only accepts PROCESSED or FAILED",
          { extensions: { code: "BAD_USER_INPUT" } },
        );
      }
      const status = args.status ?? "PROCESSED";
      const processedAt = new Date();
      // Each mark runs in one transaction with the Signals' location Outcomes
      // (ADR-0020): the Outcome records where this run left the Signal.
      const run = { runKind: args.runKind, pipelineVersion: args.pipelineVersion, runId: args.runId };

      if (hasIds) {
        if (args.ids!.length === 0) return 0;
        const [marked] = await context.prisma.$transaction([
          context.prisma.signals.updateMany({
            where: { id: { in: args.ids! } },
            data: { status, processedAt },
          }),
          writeProcessedOutcomes(context.prisma, args.ids!, status, processedAt, run),
        ]);
        return marked.count;
      }

      // Compare-and-set: a row whose revision moved since the drain fetched
      // it is skipped and picked up by the next run.
      if (args.items!.length === 0) return 0;
      // Relevance (#1612) is checked before any write: one bad value refuses
      // the whole call rather than marking the batch without it.
      const badRelevance = args.items!.find(
        (item) =>
          item.relevance != null &&
          !(Number.isFinite(item.relevance) && item.relevance >= 0 && item.relevance <= 1),
      );
      if (badRelevance) {
        throw new GraphQLError(
          `relevance must be between 0 and 1 (signal ${badRelevance.id})`,
          { extensions: { code: "BAD_USER_INPUT" } },
        );
      }
      const results = await context.prisma.$transaction([
        ...args.items!.map((item) =>
          context.prisma.signals.updateMany({
            where: { id: item.id, revision: item.revision },
            // Absent or null keeps the stored relevance: a mark without a
            // classification (a drop, a recompute) never erases one.
            data: {
              status,
              processedAt,
              ...(item.relevance != null ? { relevance: item.relevance } : {}),
            },
          }),
        ),
        writeProcessedOutcomes(context.prisma, args.items!.map((item) => item.id), status, processedAt, run),
      ]);
      // The last result is the Outcome insert, not a mark.
      return results.slice(0, -1).reduce<number>((sum, r) => sum + (r as { count: number }).count, 0);
    },

    requeueSignals: async (
      _parent: unknown,
      args: { ids: string[] },
      context: Context,
    ) => {
      requireRole(context, ["admin"]);
      if (args.ids.length > MAX_REQUEUE_IDS) {
        throw new GraphQLError(
          `requeueSignals accepts at most ${MAX_REQUEUE_IDS} ids per call`,
          { extensions: { code: "BAD_USER_INPUT" } },
        );
      }
      if (args.ids.length === 0) return 0;
      // Still-grouped signals are left alone: pendingSignals would skip them
      // anyway, and requeuing one that it didn't skip would group it twice.
      const result = await context.prisma.signals.updateMany({
        where: { id: { in: args.ids }, signalEvents: { none: {} } },
        data: { status: "NEW", processedAt: null },
      });
      return result.count;
    },

    createManualSignal: async (
      _parent: unknown,
      args: { input: CreateManualSignalInput },
      context: Context,
    ) => {
      // Authorisation model — see `requireTeamContentWriter`:
      // global admin may file for any location; any team member may file when
      // they supply the `teamId` they're acting on behalf of. The worker role
      // and non-members are rejected.
      // Downstream guards (TRUSTED_SOURCE_NAMES on dataSource, severity >= 4,
      // staleness gate) still keep low-severity / stale manual entries from
      // fanning out as alerts.
      const { input } = args;
      const { user } = await requireTeamContentWriter(context, input.teamId);

      // Validate source exists and is a trusted type
      const dataSource = await context.prisma.dataSources.findUnique({
        where: { id: input.sourceId },
      });
      if (!dataSource) {
        throw new GraphQLError("DataSource not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }
      if (!TRUSTED_SOURCE_NAMES.has(dataSource.name)) {
        throw new GraphQLError(
          `Manual signals must use a trusted source (${[...TRUSTED_SOURCE_NAMES].join(", ")}), got "${dataSource.name}"`,
          { extensions: { code: "BAD_USER_INPUT" } },
        );
      }

      // Resolve location from lat/lng if needed. Title is omitted on
      // purpose — see createSignal above for rationale. Manual signals
      // fall back to a coord-based L4 label unless the caller starts
      // passing a curated `pointName` later.
      let locationId = input.locationId;
      if (!locationId && input.lat != null && input.lng != null) {
        const pointLoc = await createPointLocation(
          context.prisma, input.lat, input.lng,
        );
        locationId = pointLoc.id;
      }

      // Collect media URLs - from pre-uploaded URLs and/or direct file uploads
      const media: string[] = [...(input.mediaUrls ?? [])];
      if (input.media && input.media.length > 0) {
        const files = await Promise.all(input.media);
        // Same allowlist as /api/upload: the type is stored on the S3 object
        // and served back on every presigned GET.
        const refused = files.find((file) => !isAllowedContentType(file.mimetype));
        if (refused) {
          throw new GraphQLError(
            `File type not allowed: ${normaliseMimeType(refused.mimetype) || "unknown"}`,
            { extensions: { code: "BAD_USER_INPUT" } },
          );
        }
        for (const file of files) {
          const url = await uploadFileToS3(file.createReadStream(), file.filename, file.mimetype);
          media.push(url);
        }
      }

      // Create the signal, and the person's decision to file it (ADR-0024),
      // in one transaction.
      const signal = await context.prisma.$transaction(async (tx) => {
        const created = await tx.signals.create({
          data: {
            sourceId: input.sourceId,
            rawData: {
              manual: true,
              createdBy: user.id,
              title: input.title,
              description: input.description,
              ...(input.metadata && { metadata: input.metadata }),
            } as InputJsonValue,
            publishedAt: new Date(),
            collectedAt: new Date(),
            url: input.url,
            title: input.title,
            description: input.description,
            severity: input.severity,
            media,
            originId: input.originId,
            destinationId: input.destinationId,
            locationId,
          },
        });
        await recordDecisionIfPerson(tx, context, {
          decisionType: "SIGNAL_CREATED",
          subjectType: "signal",
          subjectId: created.id,
          payload: {
            sourceId: input.sourceId,
            severity: input.severity ?? null,
            locationId: locationId ?? null,
            originId: input.originId ?? null,
            destinationId: input.destinationId ?? null,
          },
        });
        return created;
      });

      // No enqueue: the signal is created with status NEW, and the
      // classify_group Dagster asset (clear-pipeline) drains NEW
      // signals from every source — including manual — on its own poll
      // sensor interval.
      void logActivity(context.prisma, {
        userId: user.id,
        action: "signal.create_manual",
        resourceType: "signal",
        resourceId: signal.id,
        metadata: {
          title: input.title,
          sourceName: dataSource.name,
          severity: input.severity ?? null,
        },
      });

      return signal;
    },

    updateSignalSeverity: async (
      _parent: unknown,
      args: { id: string; severity: number },
      context: Context,
    ) => {
      const existing = await context.prisma.signals.findUnique({
        where: { id: args.id },
      });
      if (!existing) {
        throw new GraphQLError("Signal not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      // Elevated gate, scoped to the signal's locations: admin passes, else
      // the caller must be a team analyst whose scope covers the signal.
      // clear-pipeline's service role writes this too (#430).
      if (!isPipelineRole(context.user)) await requireAdminOrTeamAnalystForLocations(context, [
        existing.originId,
        existing.destinationId,
        existing.locationId,
      ]);

      // A person's severity is a decision (ADR-0024): recorded with the
      // change, and kept against later pipeline writes. A pipeline write over
      // it is refused without failing; the returned Signal carries the kept
      // severity and a non-null severityCorrectedAt.
      await context.prisma.$transaction((tx) =>
        writeSignalSeverity(tx, {
          signalId: args.id,
          severity: args.severity,
          caller: isPipelineCaller(context) ? { kind: "pipeline" } : { kind: "person", context },
          via: "updateSignalSeverity",
        }),
      );
      return context.prisma.signals.findUniqueOrThrow({ where: { id: args.id } });
    },

    setSignalGlideCode: async (
      _parent: unknown,
      args: { id: string; glideCode: string },
      context: Context,
    ) => {
      requireRole(context, ["admin", "pipeline"]);

      try {
        return await context.prisma.signals.update({
          where: { id: args.id },
          data: { glideCode: args.glideCode },
        });
      } catch (error: unknown) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error as { code: string }).code === "P2025"
        ) {
          throw new GraphQLError("Signal not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }
        throw error;
      }
    },

    updateSignalGeoparsedData: async (
      _parent: unknown,
      args: { id: string; geoparsedData: Record<string, unknown> },
      context: Context,
    ) => {
      // Admin/pipeline only — invoked by the manual-signal processing task
      // after running the geoparser on the freshly created signal.
      requireRole(context, ["admin", PIPELINE_ROLE]);

      const existing = await context.prisma.signals.findUnique({
        where: { id: args.id },
      });
      if (!existing) {
        throw new GraphQLError("Signal not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      return context.prisma.signals.update({
        where: { id: args.id },
        data: { geoparsedData: args.geoparsedData as InputJsonValue },
      });
    },

    updateSignalLocation: async (
      _parent: unknown,
      args: {
        id: string;
        locationId: string;
        runKind?: RunKind | null;
        pipelineVersion?: string | null;
        runId?: string | null;
      },
      context: Context,
    ) => {
      // Admin/pipeline only — the pipeline drain uses it to place push-feed
      // signals (sudan-war-x) that arrive with no location, before grouping.
      // Sets `generalLocation` (the `location_id` column); leaves
      // origin/destination alone.
      requireRole(context, ["admin", "pipeline"]);

      const existing = await context.prisma.signals.findUnique({
        where: { id: args.id },
        select: { id: true },
      });
      if (!existing) {
        throw new GraphQLError("Signal not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      // Validate the target location exists so a bad locationId returns a
      // clear error instead of a Prisma FK-violation stacktrace.
      const targetLoc = await context.prisma.locations.findUnique({
        where: { id: args.locationId },
        select: { id: true },
      });
      if (!targetLoc) {
        throw new GraphQLError("Location not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      // A person's corrected location is kept (ADR-0024): the write is
      // refused without failing, the returned Signal carries the kept
      // location and locationCorrectedAt, and a REPLAY writes no Outcome.
      //
      // The drain marks the Signal after this call, and the mark writes the
      // Outcome (ADR-0020). A replay job that moves Signals without the drain
      // says so, and its Outcome is written here with the move.
      await context.prisma.$transaction(async (tx) => {
        const result = await writeSignalLocation(tx, {
          signalId: args.id,
          locationId: args.locationId,
          caller: { kind: "pipeline" },
          via: "updateSignalLocation",
        });
        if (result.refused || args.runKind !== "REPLAY") return;
        await writeRelocatedOutcome(tx, args.id, args.locationId, new Date(), {
          pipelineVersion: args.pipelineVersion,
          runId: args.runId,
        });
      });
      return context.prisma.signals.findUniqueOrThrow({ where: { id: args.id } });
    },

    setSignalOtherSites: async (
      _parent: unknown,
      args: { signalId: string; sites: SignalSiteInput[] },
      context: Context,
    ) => {
      // Admin/pipeline only (ADR-0025): the drain stores the other places a
      // Signal's text names. The primary location, origin and destination
      // are not touched, and grouping never reads these rows.
      requireRole(context, ["admin", PIPELINE_ROLE]);

      const existing = await context.prisma.signals.findUnique({
        where: { id: args.signalId },
        select: { id: true, locationId: true, originId: true, destinationId: true },
      });
      if (!existing) {
        throw new GraphQLError("Signal not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      // One row for one location (the first name wins). Never a location the
      // Signal already shows (general, origin, destination): the map draws
      // those already.
      const firstName = new Map<string, SignalSiteInput>();
      for (const site of args.sites) if (!firstName.has(site.locationId)) firstName.set(site.locationId, site);
      const locationIds = [...firstName.keys()];
      const found = await context.prisma.locations.findMany({
        where: { id: { in: locationIds } },
        select: { id: true },
      });
      const missing = locationIds.filter((id) => !found.some((loc) => loc.id === id));
      if (missing.length > 0) {
        throw new GraphQLError(`Location not found: ${missing.join(", ")}`, {
          extensions: { code: "NOT_FOUND" },
        });
      }

      // The call replaces the whole set: a replay of the same call leaves the
      // same set, and a later run with fewer names drops the stale ones.
      const shown = signalLocationIds(existing);
      const rows = locationIds
        .filter((id) => !shown.has(id))
        .map((id) => firstName.get(id)!)
        .map((site) => ({
          signalId: args.signalId,
          locationId: site.locationId,
          name: site.name ?? null,
          kind: site.kind ?? ("NAMED_SITE" as const),
        }));
      // Lock the Signal row first: two overlapping calls would otherwise both
      // delete an empty set and both insert, leaving the union of the two.
      await context.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "signals" WHERE "id" = ${args.signalId} FOR UPDATE`;
        await tx.signalSites.deleteMany({ where: { signalId: args.signalId } });
        await tx.signalSites.createMany({ data: rows });
      });
      return context.prisma.signals.findUniqueOrThrow({ where: { id: args.signalId } });
    },

    updateSignalContent: async (
      _parent: unknown,
      args: { input: UpdateSignalContentInput },
      context: Context,
    ) => {
      requireRole(context, ["admin", "pipeline"]);
      const { input } = args;
      await assertCountryLocations(context.prisma, input.countryIds);
      const where = signalKeyWhere(input);

      // Resolved at most once: a retry must not create a second point location.
      let resolvedLocationId: string | undefined;
      let locationResolved = false;

      for (let attempt = 0; attempt < CONTENT_UPDATE_MAX_ATTEMPTS; attempt++) {
        const existing = await context.prisma.signals.findUnique({
          where,
          include: { _count: { select: { signalEvents: true } } },
        });
        if (!existing) {
          throw new GraphQLError("Signal not found", {
            extensions: { code: "NOT_FOUND" },
          });
        }

        const contentChanged = existing.contentHash !== input.contentHash;
        const retractChanged = input.retracted != null && existing.retracted !== input.retracted;
        const keyChanged = input.rawS3Key != null && existing.rawS3Key !== input.rawS3Key;

        // Unchanged re-send: leave the row untouched.
        if (!contentChanged && !retractChanged && !keyChanged) {
          return existing;
        }

        // A person corrected this signal's location (a decided Location
        // challenge), so the source's location and countries no longer apply.
        const corrected = existing.locationCorrectedAt != null;
        // A person set this signal's severity (ADR-0024): a source revision
        // keeps it. The call does not fail; the returned Signal carries the
        // kept severity and severityCorrectedAt.
        const severityDecided = existing.severityCorrectedAt != null;
        const data: Record<string, unknown> = {};
        if (contentChanged) {
          if (!corrected && !locationResolved) {
            resolvedLocationId = await resolveLocationId(context, {
              locationId: input.locationId,
              lat: input.lat,
              lng: input.lng,
              pointName: input.pointName,
              countryLocationId: input.countryLocationId,
            });
            locationResolved = true;
          }
          Object.assign(data, {
            rawData: input.rawData as InputJsonValue,
            url: input.url,
            title: input.title,
            description: input.description,
            ...(severityDecided ? {} : { severity: input.severity }),
            casualties: input.casualties,
            // Preserve explicit null (clear) vs absent (leave) for each field.
            startDate: dateOrKeep(input.startDate),
            startDateAccuracy: input.startDateAccuracy,
            endDate: dateOrKeep(input.endDate),
            endDateAccuracy: input.endDateAccuracy,
            magnitude: input.magnitude,
            magnitudeUnit: input.magnitudeUnit,
            actors: input.actors ?? undefined,
            ...(corrected
              ? {}
              : {
                  originId: input.originId,
                  destinationId: input.destinationId,
                  locationId: resolvedLocationId,
                }),
            geoparsedData: input.geoparsedData as InputJsonValue | undefined,
            contentHash: input.contentHash,
          });
        }
        if (retractChanged) data.retracted = input.retracted;
        // Metadata-only: a moved blob pointer is not a revision.
        if (keyChanged) data.rawS3Key = input.rawS3Key;

        if (contentChanged || retractChanged) {
          data.revision = { increment: 1 };
          // Seeding a NULL stored hash is not a revision (no baseline); a
          // retraction flip is.
          const isFirstHashSeed = contentChanged && existing.contentHash === null;
          if (retractChanged || (contentChanged && !isFirstHashSeed)) {
            data.lastRevisedAt = new Date();
          }
          const next = statusAfterChange(
            existing.status as SignalStatusValue,
            existing._count.signalEvents > 0,
          );
          if (next !== existing.status) data.status = next;
        }

        // Compare-and-set: if the drain linked or marked the row meanwhile,
        // the computed status is stale, so loop and re-read.
        //
        // Countries is an m2m relation (not settable via updateMany). When the
        // caller sends it, the content updateMany + the countries set run in ONE
        // transaction so an overlapping older update can't land stale countries
        // after a newer revision commits, and a failed country write rolls the
        // content write back (no silent no-op on a hash-matching retry). When no
        // countries are sent (the common path, incl. the drain), the plain
        // updateMany keeps the compare-and-set exactly as before.
        //
        // A source location or countries are only written while no correction
        // is: one landing after the read fails the compare-and-set, and the
        // retry keeps the corrected ones. Countries go with any effective
        // update, a retraction-only or key-only one too.
        const countryIds = corrected ? undefined : input.countryIds;
        const writesLocation = !corrected && (contentChanged || countryIds != null);
        // Likewise a severity decided after the read fails the compare-and-set,
        // and the retry keeps it.
        const writesSeverity = contentChanged && !severityDecided && input.severity !== undefined;
        if (contentChanged && severityDecided && input.severity !== undefined && input.severity !== existing.severity) {
          logRefusedWrite("severity", existing.id, "updateSignalContent");
        }
        const casWhere = {
          id: existing.id,
          revision: existing.revision,
          status: existing.status,
          ...(writesLocation ? { locationCorrectedAt: null } : {}),
          ...(writesSeverity ? { severityCorrectedAt: null } : {}),
        };
        const result =
          countryIds != null
            ? await context.prisma.$transaction(async (tx) => {
                const r = await tx.signals.updateMany({
                  where: casWhere,
                  data,
                });
                if (r.count === 1) {
                  await tx.signals.update({
                    where: { id: existing.id },
                    data: { countries: { set: countryIds.map((cid) => ({ id: cid })) } },
                  });
                }
                return r;
              })
            : await context.prisma.signals.updateMany({
                where: casWhere,
                data,
              });
        if (result.count === 1) {
          return context.prisma.signals.findUnique({ where: { id: existing.id } });
        }
      }

      throw new GraphQLError(
        "Signal changed concurrently; retry the update",
        { extensions: { code: "CONFLICT" } },
      );
    },

    deleteSignal: async (
      _parent: unknown,
      args: { id: string },
      context: Context,
    ) => {
      requireRole(context, ["admin"]);

      const existing = await context.prisma.signals.findUnique({
        where: { id: args.id },
      });
      if (!existing) {
        throw new GraphQLError("Signal not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      await context.prisma.$transaction(async (tx) => {
        await tx.signals.delete({ where: { id: args.id } });
        // The record outlives the Signal: the only trace of who removed it.
        await recordDecisionIfPerson(tx, context, {
          decisionType: "SIGNAL_DELETED",
          subjectType: "signal",
          subjectId: args.id,
          payload: { sourceId: existing.sourceId, externalId: existing.externalId, title: existing.title },
        });
      });
      return true;
    },
  },
  Signal: {
    source: (
      parent: { sourceId: string; source?: unknown },
      _args: unknown,
      { prisma }: Context,
    ) => {
      // Fast path: when the signal was preloaded via Event.signals' deep
      // include (`include.signal.source: true`), the source object is
      // already on the parent. Returning it directly avoids re-running
      // `dataSources.findUnique` per signal — the N+1 that wedged event
      // detail at high signal counts.
      if (parent.source !== undefined) return parent.source;
      return prisma.dataSources.findUnique({ where: { id: parent.sourceId } });
    },
    // Fast path on all three: when the signal was preloaded via a deep
    // Prisma include (e.g. eventsPage's
    // `include.signalEvents.signal.{general,origin,destination}Location`),
    // the location object — translations included — is already on the
    // parent and we just return it. Without this every signal in the
    // list fan-out fires another findUnique per location, exactly the
    // N+1 the include was meant to collapse.
    originLocation: (
      parent: { originId: string | null; originLocation?: unknown },
      _args: unknown,
      { prisma }: Context,
    ) => {
      if (parent.originLocation !== undefined) return parent.originLocation;
      if (!parent.originId) return null;
      return prisma.locations.findUnique({ where: { id: parent.originId } });
    },
    destinationLocation: (
      parent: { destinationId: string | null; destinationLocation?: unknown },
      _args: unknown,
      { prisma }: Context,
    ) => {
      if (parent.destinationLocation !== undefined) return parent.destinationLocation;
      if (!parent.destinationId) return null;
      return prisma.locations.findUnique({ where: { id: parent.destinationId } });
    },
    generalLocation: (
      parent: { locationId: string | null; generalLocation?: unknown },
      _args: unknown,
      { prisma }: Context,
    ) => {
      if (parent.generalLocation !== undefined) return parent.generalLocation;
      if (!parent.locationId) return null;
      return prisma.locations.findUnique({ where: { id: parent.locationId } });
    },
    otherSites: async (
      parent: SignalLocationIds & { id: string; otherSites?: SiteRow[] },
      _args: unknown,
      { prisma }: Context,
    ) => {
      // Fast path when preloaded via a deep include of `otherSites.location`.
      const rows =
        parent.otherSites ??
        (await prisma.signalSites.findMany({
          where: { signalId: parent.id },
          include: { location: true },
          orderBy: [{ createdAt: "asc" }, { locationId: "asc" }],
        }));
      // A site that has since become a location the Signal shows (it was
      // moved onto it) is not an other site any more.
      const shown = signalLocationIds(parent);
      return rows
        .filter((row) => !shown.has(row.locationId))
        .map((row) => ({ location: row.location, name: row.name, kind: row.kind }));
    },
    sourcePrecision: async (parent: AcledParent, _args: unknown, { prisma }: Context) => {
      const row = await acledPayload(parent, prisma);
      return row ? acledGeoPrecision(row.externalId, row.rawData) : null;
    },
    sourceLatitude: async (parent: AcledParent, _args: unknown, { prisma }: Context) => {
      const row = await acledPayload(parent, prisma);
      return row ? acledCoordinate(row.externalId, row.rawData, "latitude") : null;
    },
    sourceLongitude: async (parent: AcledParent, _args: unknown, { prisma }: Context) => {
      const row = await acledPayload(parent, prisma);
      return row ? acledCoordinate(row.externalId, row.rawData, "longitude") : null;
    },
    countries: (
      parent: { id: string; countries?: unknown },
      _args: unknown,
      { prisma }: Context,
    ) => {
      // Fast path: preloaded via a deep include. Otherwise walk the m2m.
      if (parent.countries !== undefined) return parent.countries;
      return prisma.signals.findUnique({ where: { id: parent.id } }).countries();
    },
    events: (
      parent: { id: string; signalEvents?: Array<{ event: unknown }> },
      _args: unknown,
      { prisma }: Context,
    ) => {
      // Fast path: Query.signal deep-includes signalEvents.event so the
      // signal-detail page can skip this fetch and hit the Event.title
      // fast path directly off the pre-loaded translations.
      if (parent.signalEvents) {
        return parent.signalEvents.map((l) => l.event);
      }
      // Hard cap. Each event returned here will fan out one
      // Event.signals findMany per event from the GraphQL detail
      // query — without a cap, a signal linked to hundreds of events
      // wedges the response through the SSH tunnel (~50ms × N tunnel
      // round-trips). 25 is plenty for the UI's related-events panel.
      return prisma.signalEvents.findMany({
        where: { signalId: parent.id },
        include: { event: true },
        take: 25,
      }).then((links) => links.map((l) => l.event));
    },
    // Same visibility split as Crisis/Event feedbacks/comments: admin sees
    // all; member sees only their own; everyone else empty. (analyst is no
    // longer a global role, so it no longer grants a global all-rows view.)
    feedbacks: (parent: { id: string }, _args: unknown, ctx: Context) => {
      const role = ctx.user?.role ?? "";
      if (isPlatformAdmin(ctx.user)) {
        return ctx.prisma.userFeedbacks.findMany({ where: { signalId: parent.id } });
      }
      if (role === "member" && ctx.user) {
        return ctx.prisma.userFeedbacks.findMany({
          where: { signalId: parent.id, userId: ctx.user.id },
        });
      }
      return [];
    },
    comments: (parent: { id: string }, _args: unknown, ctx: Context) => {
      const role = ctx.user?.role ?? "";
      if (isPlatformAdmin(ctx.user)) {
        return ctx.prisma.userComments.findMany({ where: { signalId: parent.id } });
      }
      if (role === "member" && ctx.user) {
        return ctx.prisma.userComments.findMany({
          where: { signalId: parent.id, userId: ctx.user.id },
        });
      }
      return [];
    },
    // Convert S3 keys to presigned URLs at read time.
    // External URLs (http/https) are passed through unchanged.
    media: async (parent: { media: string[] }) => {
      if (!parent.media || parent.media.length === 0) return [];
      const { getPresignedUrl } = await import("../services/s3.js");
      return Promise.all(
        parent.media.map((entry) =>
          entry.startsWith("http") ? entry : getPresignedUrl(entry),
        ),
      );
    },
    locationChallenge: (
      parent: { id: string; locationChallenge?: unknown },
      _args: unknown,
      { prisma }: Context,
    ) => {
      // Fast path when preloaded via a deep include; else load the open row.
      if (parent.locationChallenge !== undefined) return parent.locationChallenge;
      return prisma.signalLocationChallenges.findFirst({
        where: { signalId: parent.id, status: OPEN_CHALLENGE_STATUS },
      });
    },
  },
};
