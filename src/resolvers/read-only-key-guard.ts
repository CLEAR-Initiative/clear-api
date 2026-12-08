import type { IResolvers } from "@graphql-tools/utils";
import type { Context } from "../context.js";
import { requireWritableKey } from "../utils/api-key-scopes.js";

type ResolverFn = (parent: unknown, args: unknown, context: Context, info: unknown) => unknown;

function guard(resolve: ResolverFn): ResolverFn {
  return (parent, args, context, info) => {
    requireWritableKey(context.keyScopes);
    return resolve(parent, args, context, info);
  };
}

/**
 * Refuse every mutation for an API key without the `full` scope (ADR-0027).
 *
 * The check wraps each `Mutation` field once, here, so a new mutation is
 * covered with no work in its resolver. It runs before the resolver, so a
 * read-only key learns nothing about the target and touches no table.
 * tests/schema/read-only-key-write-scope.test.ts walks the whole schema.
 */
export function guardMutationsForReadOnlyKeys(modules: IResolvers[]): IResolvers[] {
  return modules.map((module) => {
    const mutation = (module as { Mutation?: Record<string, unknown> }).Mutation;
    if (!mutation) return module;
    const guarded: Record<string, unknown> = {};
    for (const [name, field] of Object.entries(mutation)) {
      if (typeof field === "function") {
        guarded[name] = guard(field as ResolverFn);
      } else if (field && typeof (field as { resolve?: unknown }).resolve === "function") {
        const withResolve = field as { resolve: ResolverFn };
        guarded[name] = { ...withResolve, resolve: guard(withResolve.resolve) };
      } else {
        guarded[name] = field;
      }
    }
    return { ...module, Mutation: guarded } as IResolvers;
  });
}
