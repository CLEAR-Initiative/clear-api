/**
 * GraphQL query depth and size limits, as a validation rule.
 *
 * A query is refused before it runs when, for any operation in it:
 *
 *   - depth: the deepest field nesting is over `maxDepth`. A root field is
 *     depth 1; each nested selection set adds 1. Fragments (spread or inline)
 *     add no depth of their own; their fields count where they are used.
 *   - fields: the number of fields it selects is over `maxFields`, counting a
 *     fragment's fields every time it is spread, and every alias. This is the
 *     size, or "complexity", limit: it stops alias floods and fragment fan-out.
 *
 * A bare `__typename` is not counted (clients add it everywhere), and neither
 * are the introspection fields `__schema` / `__type` and what is under them
 * (codegen and the docs build introspect; introspection is off in production
 * anyway). With an alias, each of them counts like any other field, so
 * `t0: __typename t1: __typename …` cannot get past the field limit.
 *
 * The limits are set from every query in clear-mvp, clear-pipeline and
 * clear-mcp (see `QUERY_LIMITS`).
 */

import {
  GraphQLError,
  Kind,
  type ASTVisitor,
  type FragmentDefinitionNode,
  type SelectionSetNode,
  type ValidationContext,
} from "graphql";

export interface QueryLimits {
  maxDepth: number;
  maxFields: number;
}

export interface QueryMeasure {
  depth: number;
  fields: number;
}

const INTROSPECTION_FIELDS = new Set(["__schema", "__type"]);

/**
 * Depth and field count of one selection set, with fragments expanded.
 * Each fragment is measured once and reused; a fragment cycle (which
 * graphql's own NoFragmentCycles rule also rejects) counts as empty.
 */
export function measureSelectionSet(
  selectionSet: SelectionSetNode,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
): QueryMeasure {
  const memo = new Map<string, QueryMeasure>();
  const inProgress = new Set<string>();

  function measure(set: SelectionSetNode): QueryMeasure {
    let depth = 0;
    let fields = 0;
    for (const sel of set.selections) {
      if (sel.kind === Kind.FIELD) {
        const name = sel.name.value;
        // Free only without an alias: repeats of a bare `__typename` merge
        // into one response key, but `t0: __typename`, `t1: __typename`, …
        // are a response entry each, so an aliased one counts like any field.
        if (!sel.alias && (name === "__typename" || INTROSPECTION_FIELDS.has(name))) continue;
        const child = sel.selectionSet ? measure(sel.selectionSet) : { depth: 0, fields: 0 };
        depth = Math.max(depth, 1 + child.depth);
        fields += 1 + child.fields;
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        const child = measure(sel.selectionSet);
        depth = Math.max(depth, child.depth);
        fields += child.fields;
      } else {
        const child = measureFragment(sel.name.value);
        depth = Math.max(depth, child.depth);
        fields += child.fields;
      }
    }
    return { depth, fields };
  }

  function measureFragment(name: string): QueryMeasure {
    const known = memo.get(name);
    if (known) return known;
    const fragment = fragments.get(name);
    if (!fragment || inProgress.has(name)) return { depth: 0, fields: 0 };
    inProgress.add(name);
    const result = measure(fragment.selectionSet);
    inProgress.delete(name);
    memo.set(name, result);
    return result;
  }

  return measure(selectionSet);
}

/** A validation rule that enforces `limits` on every operation. */
export function queryLimitRule(limits: QueryLimits) {
  return function QueryLimitRule(context: ValidationContext): ASTVisitor {
    return {
      Document(doc) {
        const fragments = new Map<string, FragmentDefinitionNode>();
        for (const def of doc.definitions) {
          if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def);
        }
        for (const def of doc.definitions) {
          if (def.kind !== Kind.OPERATION_DEFINITION) continue;
          const { depth, fields } = measureSelectionSet(def.selectionSet, fragments);
          const name = def.name ? `Operation "${def.name.value}"` : "The operation";
          if (depth > limits.maxDepth) {
            context.reportError(
              new GraphQLError(`${name} is nested ${depth} levels deep; the limit is ${limits.maxDepth}.`, {
                nodes: [def],
                extensions: { code: "QUERY_TOO_DEEP", depth, maxDepth: limits.maxDepth },
              }),
            );
          }
          if (fields > limits.maxFields) {
            context.reportError(
              new GraphQLError(`${name} selects ${fields} fields; the limit is ${limits.maxFields}.`, {
                nodes: [def],
                extensions: { code: "QUERY_TOO_COMPLEX", fields, maxFields: limits.maxFields },
              }),
            );
          }
        }
        return false; // measured the whole document; nothing to visit below it
      },
    };
  };
}

/**
 * The limits clear-api enforces. Raise them here, with the query that needs
 * it, rather than working around them in a client.
 *
 * Measured on 2 Dec 2026 over every operation in clear-mvp (dev), clear-mcp
 * (main), clear-pipeline (dev) and CLEAR-AutomatedAnalysis (main):
 *
 *   - depth: the deepest is 7 (clear-mvp `Crises`); clear-mcp 5, pipeline 4.
 *     10 leaves room for one more level of nesting, and is still well short
 *     of what a recursive abuse query needs (Location.ancestors, Event.signals
 *     ↔ Signal.events).
 *   - fields: static queries reach 119 (clear-mvp `Alerts`). clear-mvp also
 *     builds aliased queries in loops: `MyTaskEvents` up to 500 aliases ×
 *     3 fields = 1,500; `CitedEvents` 100 × 22 = 2,200, uncapped when an
 *     analysis is hydrated. 5,000 fits those with room, and still refuses a
 *     fragment fan-out, which multiplies past it within a few hundred bytes.
 *
 * tests/utils/query-limits.fixtures.ts holds the largest of those queries.
 */
export const QUERY_LIMITS: QueryLimits = {
  maxDepth: 10,
  maxFields: 5000,
};
