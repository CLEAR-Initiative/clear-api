/**
 * A read-only API key's write surface, pinned across the whole schema
 * (ADR-0027).
 *
 * A key without the `full` scope may sit in an agent's config file, so it
 * must never write. This walks every Mutation field in the executable schema
 * and calls its resolver as an `admin` whose key holds only `read`: each one
 * must reject with FORBIDDEN / READ_ONLY_KEY before it reads the caller or
 * touches the database. `admin` is the strongest role, so nothing weaker gets
 * through either.
 *
 * The refusal is one wrapper in `src/resolvers/index.ts`, so a new mutation
 * passes here with no work. This test fails if a mutation is ever registered
 * around that wrapper.
 *
 * DB-FREE: `context.prisma` is a proxy that records and throws on any access.
 */
import { makeExecutableSchema } from "@graphql-tools/schema";
import { GraphQLError, type GraphQLField } from "graphql";
import { describe, expect, it } from "vitest";
import { typeDefs } from "../../src/schema/index.js";
import { resolvers } from "../../src/resolvers/index.js";
import type { Context } from "../../src/context.js";
import type { KeyScopes } from "../../src/utils/api-key-scopes.js";

const schema = makeExecutableSchema({ typeDefs, resolvers });
const mutationFields = schema.getMutationType()!.getFields();

const ADMIN = { id: "u-admin", role: "admin" };

async function call(field: GraphQLField<unknown, Context>, keyScopes: KeyScopes) {
  const touched: string[] = [];
  let readIdentity = false;
  const context = {
    prisma: new Proxy({}, {
      get(_target, model) {
        touched.push(String(model));
        throw new Error(`prisma.${String(model)} touched`);
      },
    }),
    session: null,
    authMethod: "api-key",
    keyScopes,
    viaAgent: false,
    locale: "en",
    signalScope: { kind: "full" },
  } as unknown as Context;
  Object.defineProperty(context, "user", {
    enumerable: true,
    get() {
      readIdentity = true;
      return ADMIN;
    },
  });
  try {
    // No arguments: the refusal must come before the resolver reads them.
    await field.resolve!(null, {}, context, {} as never);
    return { error: null as unknown, touched, readIdentity };
  } catch (error) {
    return { error, touched, readIdentity };
  }
}

const isReadOnlyRefusal = (error: unknown) =>
  error instanceof GraphQLError && error.extensions.subCode === "READ_ONLY_KEY";

describe("read-only API key write scope", () => {
  it("the schema has mutations to check", () => {
    expect(Object.keys(mutationFields).length).toBeGreaterThan(50);
  });

  it.each(Object.keys(mutationFields))("%s refuses a read-only key before anything else", async (name) => {
    const { error, touched, readIdentity } = await call(mutationFields[name]!, ["read"]);
    expect(error).toBeInstanceOf(GraphQLError);
    expect((error as GraphQLError).extensions).toMatchObject({
      code: "FORBIDDEN",
      subCode: "READ_ONLY_KEY",
    });
    expect(touched).toEqual([]);
    expect(readIdentity).toBe(false);
  });

  it("a resource scope does not make a key writable", async () => {
    const { error } = await call(mutationFields.createApiKey!, ["read", "feedback:read"]);
    expect(isReadOnlyRefusal(error)).toBe(true);
  });

  it.each([
    ["a full key", ["full"] as KeyScopes],
    ["a session (no key)", null as KeyScopes],
  ])("%s is not refused by the scope check", async (_label, keyScopes) => {
    // It gets past the guard and fails later, on the fake database.
    const { error, readIdentity } = await call(mutationFields.createApiKey!, keyScopes);
    expect(isReadOnlyRefusal(error)).toBe(false);
    expect(readIdentity).toBe(true);
  });
});
