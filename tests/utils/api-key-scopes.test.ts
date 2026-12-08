/**
 * API key scopes (ADR-0027): what a key may do, and which scope lists a new
 * key may hold. Pure functions, no database.
 */
import { describe, it, expect } from "vitest";
import { GraphQLError } from "graphql";
import {
  keyCanWrite,
  keyHasScope,
  requireWritableKey,
  resolveNewKeyScopes,
} from "../../src/utils/api-key-scopes.js";

const ADMIN = { role: "admin" };
const MEMBER = { role: "member" };

function codeOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err instanceof GraphQLError ? err.extensions.code : err;
  }
  return null;
}

describe("keyCanWrite", () => {
  it("lets a session write (no key, so no scopes)", () => {
    expect(keyCanWrite(null)).toBe(true);
  });
  it("lets a full key write", () => {
    expect(keyCanWrite(["full"])).toBe(true);
  });
  it("refuses a key without full", () => {
    expect(keyCanWrite(["read"])).toBe(false);
    expect(keyCanWrite(["read", "feedback:read"])).toBe(false);
    expect(keyCanWrite([])).toBe(false);
  });
});

describe("keyHasScope", () => {
  it("a session and a full key hold every scope", () => {
    expect(keyHasScope(null, "feedback:read")).toBe(true);
    expect(keyHasScope(["full"], "feedback:read")).toBe(true);
  });
  it("another key holds only the scopes it names", () => {
    expect(keyHasScope(["read", "feedback:read"], "feedback:read")).toBe(true);
    expect(keyHasScope(["read"], "feedback:read")).toBe(false);
  });
});

describe("requireWritableKey", () => {
  it("throws FORBIDDEN / READ_ONLY_KEY for a read-only key", () => {
    try {
      requireWritableKey(["read"]);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).extensions).toMatchObject({
        code: "FORBIDDEN",
        subCode: "READ_ONLY_KEY",
      });
    }
  });
  it("passes a session and a full key", () => {
    expect(() => requireWritableKey(null)).not.toThrow();
    expect(() => requireWritableKey(["full"])).not.toThrow();
  });
});

describe("resolveNewKeyScopes", () => {
  it("defaults to a full key", () => {
    expect(resolveNewKeyScopes(undefined, MEMBER)).toEqual(["full"]);
    expect(resolveNewKeyScopes(null, MEMBER)).toEqual(["full"]);
  });
  it("accepts a read-only key for any owner", () => {
    expect(resolveNewKeyScopes(["read"], MEMBER)).toEqual(["read"]);
  });
  it("removes duplicates and returns a fixed order", () => {
    expect(resolveNewKeyScopes(["feedback:read", "read", "read"], ADMIN)).toEqual([
      "read",
      "feedback:read",
    ]);
  });
  it("rejects an unknown scope, an empty list, and full with company", () => {
    expect(codeOf(() => resolveNewKeyScopes(["signals:write"], ADMIN))).toBe("BAD_USER_INPUT");
    expect(codeOf(() => resolveNewKeyScopes([], ADMIN))).toBe("BAD_USER_INPUT");
    expect(codeOf(() => resolveNewKeyScopes(["full", "read"], ADMIN))).toBe("BAD_USER_INPUT");
  });
  it("rejects a narrowed key without read", () => {
    expect(codeOf(() => resolveNewKeyScopes(["feedback:read"], ADMIN))).toBe("BAD_USER_INPUT");
  });
  it("gives feedback:read to an admin owner only: a scope never adds power", () => {
    expect(resolveNewKeyScopes(["read", "feedback:read"], ADMIN)).toEqual(["read", "feedback:read"]);
    expect(codeOf(() => resolveNewKeyScopes(["read", "feedback:read"], MEMBER))).toBe("FORBIDDEN");
  });
});

describe("requireKeyScope", () => {
  it("passes a session, a full key and a key that holds the scope", async () => {
    const { requireKeyScope } = await import("../../src/utils/api-key-scopes.js");
    expect(() => requireKeyScope(null, "feedback:read")).not.toThrow();
    expect(() => requireKeyScope(["full"], "feedback:read")).not.toThrow();
    expect(() => requireKeyScope(["read", "feedback:read"], "feedback:read")).not.toThrow();
  });

  it("throws FORBIDDEN / MISSING_SCOPE and names the scope", async () => {
    const { requireKeyScope } = await import("../../src/utils/api-key-scopes.js");
    try {
      requireKeyScope(["read"], "feedback:read");
      expect.unreachable();
    } catch (err) {
      expect((err as GraphQLError).extensions).toMatchObject({
        code: "FORBIDDEN",
        subCode: "MISSING_SCOPE",
        scope: "feedback:read",
      });
      expect((err as GraphQLError).message).toContain("feedback:read");
    }
  });
});
