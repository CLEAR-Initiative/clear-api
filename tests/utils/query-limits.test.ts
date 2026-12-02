/**
 * GraphQL depth and size limits (src/utils/query-limits.ts).
 *
 * The rule is run alone through graphql's `validate`, so the synthetic
 * queries below need not match the schema. The client-query fixtures at the
 * end do: they are run with every standard rule against clear-api's schema,
 * to show the limits let today's real queries through.
 */

import { describe, it, expect } from "vitest";
import {
  Kind,
  buildASTSchema,
  buildSchema,
  concatAST,
  parse,
  specifiedRules,
  validate,
  type DocumentNode,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
} from "graphql";
import { QUERY_LIMITS, measureSelectionSet, queryLimitRule } from "../../src/utils/query-limits.js";
import { typeDefs } from "../../src/schema/index.js";
import { CLIENT_QUERY_FIXTURES } from "./query-limits.fixtures.js";

function measure(source: string) {
  const doc = parse(source);
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const def of doc.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def);
  }
  const op = doc.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION)!;
  return measureSelectionSet(op.selectionSet, fragments);
}

function errors(source: string, limits = { maxDepth: 3, maxFields: 5 }) {
  return validate(
    buildSchema("type Query { a: Int }"),
    parse(source),
    [queryLimitRule(limits)],
  );
}

/** `{ a { a { a ... } } }`, `depth` levels. */
function nested(depth: number): string {
  return "{ " + "a { ".repeat(depth - 1) + "a" + " }".repeat(depth - 1) + " }";
}

describe("measureSelectionSet", () => {
  it("counts depth from 1 at the root, and every field", () => {
    expect(measure("{ a b { c d { e } } }")).toEqual({ depth: 3, fields: 5 });
  });

  it("does not count __typename or introspection", () => {
    expect(measure("{ __typename a { __typename b } __schema { types { name fields { name } } } }")).toEqual({
      depth: 2,
      fields: 2,
    });
  });

  it("counts an aliased __typename or introspection field like any other", () => {
    const aliases = Array.from({ length: 50 }, (_, i) => `t${i}: __typename`).join(" ");
    expect(measure(`{ __typename ${aliases} }`).fields).toBe(50);
    expect(measure("{ s: __schema { types { name } } }")).toEqual({ depth: 3, fields: 3 });
  });

  it("expands fragments and inline fragments without adding depth", () => {
    expect(measure("{ a { ...F ... on T { d } } } fragment F on T { b { c } }")).toEqual({ depth: 3, fields: 4 });
  });

  it("counts a fragment once for every spread (fan-out)", () => {
    // F2 = 2 fields; F1 = F2 + 1 = 3; spread once at the root.
    expect(measure("{ ...F1 } fragment F1 on Q { ...F2 y: a } fragment F2 on Q { a b }").fields).toBe(3);
    const fan = "{ ...A ...A ...A } fragment A on Q { ...B ...B } fragment B on Q { a b }";
    expect(measure(fan).fields).toBe(3 * 2 * 2);
  });

  it("counts every alias as a field", () => {
    const aliases = Array.from({ length: 50 }, (_, i) => `a${i}: a`).join(" ");
    expect(measure(`{ ${aliases} }`).fields).toBe(50);
  });

  it("survives a fragment cycle", () => {
    expect(measure("{ ...A } fragment A on Q { a ...B } fragment B on Q { b ...A }")).toEqual({ depth: 1, fields: 2 });
  });
});

describe("queryLimitRule", () => {
  it("passes a query at the limits", () => {
    expect(errors("{ a { a { a b c } } }")).toEqual([]); // depth 3, 5 fields
  });

  it("refuses a query one level too deep, with QUERY_TOO_DEEP", () => {
    const [err] = errors(nested(4));
    expect(err?.extensions).toMatchObject({ code: "QUERY_TOO_DEEP", depth: 4, maxDepth: 3 });
  });

  it("refuses a query with too many fields, with QUERY_TOO_COMPLEX", () => {
    const [err] = errors("query Big { a b c d e f }");
    expect(err?.message).toContain('Operation "Big"');
    expect(err?.extensions).toMatchObject({ code: "QUERY_TOO_COMPLEX", fields: 6, maxFields: 5 });
  });

  it("refuses a fragment fan-out that is small on the wire", () => {
    // 8 × 8 × 8 × 8 spreads of a 4-field fragment = 16,384 fields.
    const spread = (name: string) => Array(8).fill(`...${name}`).join(" ");
    const bomb =
      `{ ${spread("A")} } fragment A on Q { ${spread("B")} } fragment B on Q { ${spread("C")} } ` +
      `fragment C on Q { ${spread("D")} } fragment D on Q { a b c d }`;
    const [err] = errors(bomb, QUERY_LIMITS);
    expect(bomb.length).toBeLessThan(400);
    expect(err?.extensions).toMatchObject({ code: "QUERY_TOO_COMPLEX" });
  });

  it("refuses an alias flood of __typename", () => {
    const flood = Array.from({ length: QUERY_LIMITS.maxFields + 1 }, (_, i) => `t${i}: __typename`).join(" ");
    const [err] = errors(`{ ${flood} }`, QUERY_LIMITS);
    expect(err?.extensions).toMatchObject({ code: "QUERY_TOO_COMPLEX", fields: QUERY_LIMITS.maxFields + 1 });
  });

  it("checks each operation of a document", () => {
    const errs = errors("query Ok { a } query Deep " + nested(5));
    expect(errs).toHaveLength(1);
    expect(errs[0]?.message).toContain('Operation "Deep"');
  });

  it(`refuses depth ${QUERY_LIMITS.maxDepth + 1} and passes depth ${QUERY_LIMITS.maxDepth} with the production limits`, () => {
    expect(errors(nested(QUERY_LIMITS.maxDepth), QUERY_LIMITS)).toEqual([]);
    expect(errors(nested(QUERY_LIMITS.maxDepth + 1), QUERY_LIMITS)).toHaveLength(1);
  });
});

describe("today's client queries pass", () => {
  // Built from the typeDefs with graphql's own builder: @graphql-tools would
  // load a second copy of graphql that `validate` here refuses.
  const schema = buildASTSchema(
    concatAST(typeDefs.map((d) => (typeof d === "string" ? parse(d) : (d as DocumentNode)))),
  );

  it.each(CLIENT_QUERY_FIXTURES.map((f) => [f.name, f] as const))("%s", (_name, fixture) => {
    const errs = validate(schema, parse(fixture.query), [...specifiedRules, queryLimitRule(QUERY_LIMITS)]);
    expect(errs.map((e) => e.message)).toEqual([]);
  });
});
