/**
 * The severity filter the paginated feeds and the stats query share — a RANGE
 * or an explicit LIST, never both.
 *
 * One module decides the semantics for all four inputs (`AlertsPageInput`,
 * `EventsPageInput`, `SignalsPageInput`, `EntityStatsInput`) and for both ways
 * they are executed: Prisma `where` objects for the feeds, and raw SQL for
 * `entityStats` (Prisma's `groupBy` cannot unnest an array or `date_trunc`, so
 * that path hand-writes the same conditions). Those two renderings drifting
 * apart is the failure this module exists to prevent — a filter that means one
 * thing on the map and another in the facet counts beside it.
 *
 * ## Unknown severity
 *
 * Severity is nullable and `null` means *unknown*, not zero (ADR-0010). The
 * two modes treat it differently, on purpose:
 *
 * - a **range** keeps unknown rows. Asking for 3–5 is not a claim that the
 *   unknown ones fall outside it, and dropping them would silently hide rows.
 *   This is the long-standing behaviour every existing map query depends on.
 * - a **list** is literal. Naming severity 4 and 5 should return severity 4 and
 *   5; an unknown row is neither.
 *
 * `includeUnknownSeverity` overrides either way, so a caller can have a strict
 * range or a list that also surfaces unknowns.
 */

import { GraphQLError } from "graphql";

/** Severity is a 1-5 scale; clear-mvp already enforces this client-side. */
export const SEVERITY_MIN = 1;
export const SEVERITY_MAX = 5;

export interface SeverityFilterArgs {
  severityMin?: number | null;
  severityMax?: number | null;
  severities?: number[] | null;
  includeUnknownSeverity?: boolean | null;
}

/** What the caller asked for, once validated and with the mode resolved. */
export type SeveritySelection =
  | { kind: "none" }
  | { kind: "range"; min: number | null; max: number | null; includeUnknown: boolean }
  | { kind: "list"; values: number[]; includeUnknown: boolean };

function badInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: "BAD_USER_INPUT" } });
}

/**
 * Validate a severity filter and resolve which mode it is.
 *
 * Throws `BAD_USER_INPUT` when a caller passes both a range and a list — that
 * is a client bug, and picking one by precedence would answer a question
 * nobody asked. Also throws for a list value outside integer 1-5, which can
 * only ever match nothing.
 *
 * An empty list is no filter, matching `locationIds` / `eventTypes` /
 * `sourceNames` on the same inputs.
 *
 * The RANGE bounds are deliberately NOT validated: they never have been, an
 * inverted range quietly matches nothing today, and tightening that is a
 * behaviour change for existing callers rather than part of adding a list.
 */
export function resolveSeverityFilter(args: SeverityFilterArgs): SeveritySelection {
  const hasRange = args.severityMin != null || args.severityMax != null;
  const list = args.severities ?? null;
  const hasList = list != null && list.length > 0;

  if (hasRange && hasList) {
    throw badInput(
      "Pass either a severity range (severityMin/severityMax) or a list (severities), not both.",
    );
  }

  if (hasList) {
    for (const v of list) {
      if (!Number.isInteger(v) || v < SEVERITY_MIN || v > SEVERITY_MAX) {
        throw badInput(
          `severities must contain integers ${SEVERITY_MIN}-${SEVERITY_MAX}; got ${v}.`,
        );
      }
    }
    return {
      kind: "list",
      // Deduplicated and sorted so the SQL and Prisma renderings are
      // byte-identical for equivalent input, which makes them comparable in
      // tests and in a query log.
      values: [...new Set(list)].sort((a, b) => a - b),
      // Literal by default: see the module comment.
      includeUnknown: args.includeUnknownSeverity ?? false,
    };
  }

  if (hasRange) {
    return {
      kind: "range",
      min: args.severityMin ?? null,
      max: args.severityMax ?? null,
      // Null-inclusive by default, which is what every existing map query
      // already relies on.
      includeUnknown: args.includeUnknownSeverity ?? true,
    };
  }

  // No severity filter at all. `includeUnknownSeverity` on its own is not a
  // filter either — there is nothing for it to widen or narrow.
  return { kind: "none" };
}

/** The `severity` condition, as Prisma expects it. */
type SeverityCondition = { gte?: number; lte?: number; in?: number[] };

/**
 * `where` fragment for a Prisma query, or undefined when nothing is filtered.
 *
 * The shape is valid for both `events` and `signals` (each has a nullable
 * `severity`), so the three feed builders share it.
 */
export function severityPrismaWhere(
  selection: SeveritySelection,
):
  | { severity: SeverityCondition }
  | { OR: [{ severity: SeverityCondition }, { severity: null }] }
  | undefined {
  if (selection.kind === "none") return undefined;

  const condition: SeverityCondition = {};
  if (selection.kind === "range") {
    if (selection.min != null) condition.gte = selection.min;
    if (selection.max != null) condition.lte = selection.max;
  } else {
    condition.in = selection.values;
  }

  return selection.includeUnknown
    ? { OR: [{ severity: condition }, { severity: null }] }
    : { severity: condition };
}

/**
 * The same selection as a SQL predicate, for the `entityStats` group-by path.
 *
 * `column` is the qualified severity column (e.g. `events.severity`), and
 * `sql` / `join` are passed in so this module does not import Prisma's client
 * — it is pure filter semantics, and the caller owns the query builder.
 */
export function severitySqlCondition<TSql>(
  selection: SeveritySelection,
  column: TSql,
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => TSql,
  join: (parts: TSql[], separator: string) => TSql,
): TSql | undefined {
  if (selection.kind === "none") return undefined;

  let condition: TSql;
  if (selection.kind === "range") {
    const bounds: TSql[] = [];
    if (selection.min != null) bounds.push(sql`${column} >= ${selection.min}`);
    if (selection.max != null) bounds.push(sql`${column} <= ${selection.max}`);
    // `hasRange` guaranteed at least one bound, so `bounds` is never empty.
    condition = join(bounds, " AND ");
  } else {
    condition = sql`${column} = ANY(${selection.values}::int[])`;
  }

  return selection.includeUnknown
    ? sql`(${column} IS NULL OR (${condition}))`
    : sql`(${condition})`;
}
