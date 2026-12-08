/**
 * `Query.feedbacks`: the list of every user's feedback (clear #1949).
 *
 * DB-FREE: `context.prisma.userFeedbacks` is a stub per test.
 *
 * Covers who may call it (the `admin` role is the ceiling; an API key must
 * also hold `feedback:read` or be a full key, ADR-0027), the `where` it
 * builds (system audit rows with rating 0 never appear), and paging.
 */
import { describe, it, expect, vi } from "vitest";
import { GraphQLError } from "graphql";

vi.mock("../../src/utils/activity-log.js", () => ({ logActivity: vi.fn() }));

import { buildFeedbacksWhere, feedbackResolvers } from "../../src/resolvers/feedback.resolver.js";
import type { Context } from "../../src/context.js";
import type { KeyScopes } from "../../src/utils/api-key-scopes.js";

const { feedbacks } = feedbackResolvers.Query;
const { targetType, targetId } = feedbackResolvers.UserFeedback;

function ctx(
  user: { id: string; role: string } | null,
  keyScopes: KeyScopes,
  rows: unknown[] = [],
  total = rows.length,
) {
  const findMany = vi.fn().mockResolvedValue(rows);
  const count = vi.fn().mockResolvedValue(total);
  const context = {
    prisma: { userFeedbacks: { findMany, count } } as unknown as Context["prisma"],
    user: user as Context["user"],
    session: null,
    authMethod: keyScopes ? "api-key" : user ? "session" : null,
    keyScopes,
  } as Context;
  return { context, findMany, count };
}

const ADMIN = { id: "a1", role: "admin" };
const MEMBER = { id: "m1", role: "member" };

async function errorOf(p: Promise<unknown>): Promise<GraphQLError> {
  try {
    await p;
  } catch (err) {
    return err as GraphQLError;
  }
  throw new Error("expected a rejection");
}

describe("Query.feedbacks: who may call it", () => {
  it("an admin session gets the page", async () => {
    const { context } = ctx(ADMIN, null, [{ id: "f1" }]);
    await expect(feedbacks(null, {}, context)).resolves.toEqual({
      items: [{ id: "f1" }],
      totalCount: 1,
      hasMore: false,
    });
  });

  it.each([
    ["a full key", ["full"]],
    ["a read-only key with feedback:read", ["read", "feedback:read"]],
  ])("an admin's %s gets the page", async (_label, scopes) => {
    const { context, findMany } = ctx(ADMIN, scopes);
    await feedbacks(null, {}, context);
    expect(findMany).toHaveBeenCalledOnce();
  });

  it("an admin's read-only key without feedback:read is refused, before any query", async () => {
    const { context, findMany, count } = ctx(ADMIN, ["read"]);
    const err = await errorOf(feedbacks(null, {}, context));
    expect(err.extensions).toMatchObject({
      code: "FORBIDDEN",
      subCode: "MISSING_SCOPE",
      scope: "feedback:read",
    });
    expect(findMany).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
  });

  it("a member is refused: the scope cannot add what the role lacks", async () => {
    for (const scopes of [null, ["full"], ["read", "feedback:read"]] as KeyScopes[]) {
      const { context, findMany } = ctx(MEMBER, scopes);
      const err = await errorOf(feedbacks(null, {}, context));
      expect(err.extensions.code).toBe("FORBIDDEN");
      expect(err.extensions.subCode).toBeUndefined();
      expect(findMany).not.toHaveBeenCalled();
    }
  });

  it("an anonymous caller is UNAUTHENTICATED", async () => {
    const { context } = ctx(null, null);
    expect((await errorOf(feedbacks(null, {}, context))).extensions.code).toBe("UNAUTHENTICATED");
  });
});

describe("Query.feedbacks: paging and order", () => {
  it("defaults to 25 rows, newest first, and counts the same set", async () => {
    const { context, findMany, count } = ctx(ADMIN, null);
    await feedbacks(null, {}, context);
    const call = findMany.mock.calls[0]![0];
    expect(call.take).toBe(25);
    expect(call.skip).toBe(0);
    expect(call.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(count.mock.calls[0]![0].where).toEqual(call.where);
  });

  it("clamps the limit to 1..100 and the offset to 0 or more", async () => {
    const big = ctx(ADMIN, null);
    await feedbacks(null, { input: { limit: 5000, offset: -3 } }, big.context);
    expect(big.findMany.mock.calls[0]![0]).toMatchObject({ take: 100, skip: 0 });

    const small = ctx(ADMIN, null);
    await feedbacks(null, { input: { limit: 0 } }, small.context);
    expect(small.findMany.mock.calls[0]![0].take).toBe(1);
  });

  it("reports hasMore from the offset, the page and the total", async () => {
    const { context } = ctx(ADMIN, null, [{ id: "f1" }, { id: "f2" }], 10);
    const page = await feedbacks(null, { input: { limit: 2, offset: 4 } }, context);
    expect(page).toMatchObject({ totalCount: 10, hasMore: true });
  });
});

describe("buildFeedbacksWhere", () => {
  it("always leaves out the system audit rows (rating 0)", () => {
    expect(buildFeedbacksWhere({})).toEqual({ rating: { gte: 1, lte: 5 } });
  });

  it("narrows by rating, date, target type and user", () => {
    const from = new Date("2026-12-01T00:00:00Z");
    const to = new Date("2026-12-08T00:00:00Z");
    expect(
      buildFeedbacksWhere({ ratingMin: 1, ratingMax: 2, from, to, targetType: "event", userId: "u1" }),
    ).toEqual({
      rating: { gte: 1, lte: 2 },
      createdAt: { gte: from, lte: to },
      eventId: { not: null },
      userId: "u1",
    });
    expect(buildFeedbacksWhere({ targetType: "signal" })).toMatchObject({ signalId: { not: null } });
    expect(buildFeedbacksWhere({ targetType: "crisis" })).toMatchObject({ crisisId: { not: null } });
  });

  it.each([
    [{ ratingMin: 0 }],
    [{ ratingMax: 6 }],
    [{ ratingMin: 1.5 }],
    [{ ratingMin: 4, ratingMax: 2 }],
  ])("rejects %o with BAD_USER_INPUT", (input) => {
    try {
      buildFeedbacksWhere(input);
      expect.unreachable();
    } catch (err) {
      expect((err as GraphQLError).extensions.code).toBe("BAD_USER_INPUT");
    }
  });
});

describe("UserFeedback.targetType / targetId", () => {
  const row = (o: Partial<Record<"eventId" | "signalId" | "crisisId", string>>) => ({
    eventId: null,
    signalId: null,
    crisisId: null,
    ...o,
  });

  it("names the target the row points at", () => {
    expect([targetType(row({ eventId: "e1" })), targetId(row({ eventId: "e1" }))]).toEqual(["event", "e1"]);
    expect([targetType(row({ signalId: "s1" })), targetId(row({ signalId: "s1" }))]).toEqual(["signal", "s1"]);
    expect([targetType(row({ crisisId: "c1" })), targetId(row({ crisisId: "c1" }))]).toEqual(["crisis", "c1"]);
  });

  it("is null for a row with no target", () => {
    expect(targetType(row({}))).toBeNull();
    expect(targetId(row({}))).toBeNull();
  });
});
