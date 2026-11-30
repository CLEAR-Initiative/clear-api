/**
 * The shared severity filter: a range or an explicit list, never both.
 *
 * These tests own the SEMANTICS; `tests/resolvers/*` prove the feeds and the
 * stats query both go through this module. The property worth guarding hardest
 * is backward compatibility: a bare range must behave exactly as it did before
 * the list existed, because every `/map` and `/map-v2` query already sends one
 * (clear #1784).
 */

import { describe, it, expect } from "vitest";
import { GraphQLError } from "graphql";
import {
  resolveSeverityFilter,
  severityPrismaWhere,
  severitySqlCondition,
  SEVERITY_MIN,
  SEVERITY_MAX,
} from "../../src/utils/severity-filter.js";

describe("resolveSeverityFilter — mode", () => {
  it("is 'none' with nothing set", () => {
    expect(resolveSeverityFilter({})).toEqual({ kind: "none" });
  });

  it("reads a range, keeping unknown severity by default", () => {
    expect(resolveSeverityFilter({ severityMin: 3, severityMax: 5 })).toEqual({
      kind: "range",
      min: 3,
      max: 5,
      includeUnknown: true,
    });
  });

  it("reads a one-sided range", () => {
    expect(resolveSeverityFilter({ severityMin: 4 })).toMatchObject({ min: 4, max: null });
    expect(resolveSeverityFilter({ severityMax: 2 })).toMatchObject({ min: null, max: 2 });
  });

  it("reads a list, excluding unknown severity by default", () => {
    expect(resolveSeverityFilter({ severities: [1, 5] })).toEqual({
      kind: "list",
      values: [1, 5],
      includeUnknown: false,
    });
  });

  it("deduplicates and sorts a list", () => {
    // So the Prisma and SQL renderings are identical for equivalent input.
    expect(resolveSeverityFilter({ severities: [5, 1, 5, 3] })).toMatchObject({
      values: [1, 3, 5],
    });
  });

  it("treats an empty list as no filter, like the other list filters", () => {
    expect(resolveSeverityFilter({ severities: [] })).toEqual({ kind: "none" });
  });

  it("lets the caller override the unknown-severity default either way", () => {
    expect(
      resolveSeverityFilter({ severityMin: 3, includeUnknownSeverity: false }),
    ).toMatchObject({ kind: "range", includeUnknown: false });
    expect(
      resolveSeverityFilter({ severities: [3], includeUnknownSeverity: true }),
    ).toMatchObject({ kind: "list", includeUnknown: true });
  });

  it("ignores includeUnknownSeverity on its own — it is not a filter", () => {
    expect(resolveSeverityFilter({ includeUnknownSeverity: false })).toEqual({ kind: "none" });
    expect(resolveSeverityFilter({ includeUnknownSeverity: true })).toEqual({ kind: "none" });
  });
});

describe("resolveSeverityFilter — rejections", () => {
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as GraphQLError).extensions?.code;
    }
    return undefined;
  };

  it("rejects a range AND a list rather than picking one", () => {
    // Precedence would answer a question nobody asked.
    expect(code(() => resolveSeverityFilter({ severityMin: 2, severities: [4] }))).toBe(
      "BAD_USER_INPUT",
    );
    expect(code(() => resolveSeverityFilter({ severityMax: 2, severities: [4] }))).toBe(
      "BAD_USER_INPUT",
    );
    expect(() => resolveSeverityFilter({ severityMin: 2, severities: [4] })).toThrow(
      /either a severity range .* or a list/,
    );
  });

  it("allows a range alongside an EMPTY list, which is not a list", () => {
    expect(resolveSeverityFilter({ severityMin: 2, severities: [] })).toMatchObject({
      kind: "range",
      min: 2,
    });
  });

  it.each([0, 6, -1, 99, 2.5, Number.NaN])("rejects %s in a list", (bad) => {
    expect(code(() => resolveSeverityFilter({ severities: [bad] }))).toBe("BAD_USER_INPUT");
  });

  it("names the offending value", () => {
    expect(() => resolveSeverityFilter({ severities: [4, 9] })).toThrow(/got 9/);
  });

  it("accepts the whole valid scale", () => {
    const all = Array.from({ length: SEVERITY_MAX - SEVERITY_MIN + 1 }, (_, i) => i + SEVERITY_MIN);
    expect(resolveSeverityFilter({ severities: all })).toMatchObject({ values: all });
  });

  it("does NOT validate the range bounds", () => {
    // Never has, and an inverted range quietly matching nothing is existing
    // behaviour — tightening it is a separate change, not part of adding a list.
    expect(resolveSeverityFilter({ severityMin: 5, severityMax: 2 })).toMatchObject({
      kind: "range",
      min: 5,
      max: 2,
    });
    expect(resolveSeverityFilter({ severityMin: 0 })).toMatchObject({ min: 0 });
  });
});

describe("severityPrismaWhere", () => {
  it("is undefined with no filter", () => {
    expect(severityPrismaWhere({ kind: "none" })).toBeUndefined();
  });

  it("renders a range exactly as it did before the list existed", () => {
    // The shape every existing map query already produces. If this changes,
    // every feed on both map pages changes with it.
    expect(severityPrismaWhere(resolveSeverityFilter({ severityMin: 3, severityMax: 5 }))).toEqual({
      OR: [{ severity: { gte: 3, lte: 5 } }, { severity: null }],
    });
  });

  it("renders a strict range without the null branch", () => {
    expect(
      severityPrismaWhere(
        resolveSeverityFilter({ severityMin: 3, includeUnknownSeverity: false }),
      ),
    ).toEqual({ severity: { gte: 3 } });
  });

  it("renders a list as an `in`, with no null branch", () => {
    expect(severityPrismaWhere(resolveSeverityFilter({ severities: [1, 5] }))).toEqual({
      severity: { in: [1, 5] },
    });
  });

  it("adds the null branch to a list when asked", () => {
    expect(
      severityPrismaWhere(resolveSeverityFilter({ severities: [5], includeUnknownSeverity: true })),
    ).toEqual({ OR: [{ severity: { in: [5] } }, { severity: null }] });
  });
});

describe("severitySqlCondition", () => {
  // A tiny stand-in for Prisma's tagged template, so the predicate's SHAPE can
  // be asserted without a database: values are interpolated inline.
  const sql = (strings: TemplateStringsArray, ...values: unknown[]): string =>
    strings.reduce((out, part, i) => out + part + (i < values.length ? String(values[i]) : ""), "");
  const join = (parts: string[], sep: string) => parts.join(sep);
  const render = (args: Parameters<typeof resolveSeverityFilter>[0]) =>
    severitySqlCondition(resolveSeverityFilter(args), "events.severity", sql, join);

  it("is undefined with no filter", () => {
    expect(render({})).toBeUndefined();
  });

  it("renders a range null-inclusively, as the stats path did before", () => {
    expect(render({ severityMin: 3, severityMax: 5 })).toBe(
      "(events.severity IS NULL OR (events.severity >= 3 AND events.severity <= 5))",
    );
  });

  it("renders a one-sided range", () => {
    expect(render({ severityMin: 4 })).toBe(
      "(events.severity IS NULL OR (events.severity >= 4))",
    );
  });

  it("renders a list with ANY, excluding null", () => {
    expect(render({ severities: [1, 5] })).toBe("(events.severity = ANY(1,5::int[]))");
  });

  it("adds the null branch to a list when asked", () => {
    expect(render({ severities: [5], includeUnknownSeverity: true })).toBe(
      "(events.severity IS NULL OR (events.severity = ANY(5::int[])))",
    );
  });

  it("drops the null branch from a strict range", () => {
    expect(render({ severityMin: 3, includeUnknownSeverity: false })).toBe(
      "(events.severity >= 3)",
    );
  });
});
