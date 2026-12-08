/**
 * `Query.feedbacks` against the real schema (clear #1949): the filter the
 * resolver builds is one Postgres accepts, system audit rows (rating 0) never
 * come back, and rows are newest first.
 *
 * Self-seeding: two users, one crisis and four feedback rows, all deleted in
 * afterAll.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma.js";
import { feedbackResolvers } from "../../src/resolvers/feedback.resolver.js";
import type { Context } from "../../src/context.js";
import { describeIfDb } from "../helpers/db.js";

const RUN = `feedbacks-query-${Date.now()}`;
const ADMIN_ID = `${RUN}-admin`;
const MEMBER_ID = `${RUN}-member`;
const OLD = new Date("2026-09-01T12:00:00Z");
const MID = new Date("2026-09-10T12:00:00Z");
const NEW = new Date("2026-09-20T12:00:00Z");

let crisisId = "";

const { feedbacks } = feedbackResolvers.Query;
const { targetType, targetId } = feedbackResolvers.UserFeedback;

function adminContext(keyScopes: Context["keyScopes"] = null): Context {
  return {
    prisma,
    user: { id: ADMIN_ID, role: "admin" } as Context["user"],
    session: null,
    authMethod: keyScopes ? "api-key" : "session",
    keyScopes,
  } as Context;
}

/** Only this run's rows: the scratch database may hold other suites' rows. */
const mine = { userId: MEMBER_ID };

describeIfDb("Query.feedbacks against the real schema", () => {
  beforeAll(async () => {
    for (const [id, role] of [
      [ADMIN_ID, "admin"],
      [MEMBER_ID, "member"],
    ] as const) {
      await prisma.user.create({
        data: { id, name: id, email: `${id}@example.test`, role },
      });
    }
    const crisis = await prisma.crises.create({
      data: { title: `${RUN} crisis`, severity: 3, needs: {} },
    });
    crisisId = crisis.id;
    await prisma.userFeedbacks.createMany({
      data: [
        { id: `${RUN}-old`, userId: MEMBER_ID, crisisId, rating: 1, text: "wrong_location | old", createdAt: OLD },
        { id: `${RUN}-mid`, userId: MEMBER_ID, crisisId, rating: 5, createdAt: MID },
        { id: `${RUN}-new`, userId: MEMBER_ID, crisisId, rating: 1, text: "duplicate", createdAt: NEW },
        // A system audit row: never part of the list.
        { id: `${RUN}-audit`, userId: MEMBER_ID, crisisId, rating: 0, text: "audit", createdAt: NEW },
      ],
    });
  });

  afterAll(async () => {
    await prisma.userFeedbacks.deleteMany({ where: { id: { startsWith: `${RUN}-` } } });
    await prisma.crises.deleteMany({ where: { title: `${RUN} crisis` } });
    await prisma.user.deleteMany({ where: { id: { in: [ADMIN_ID, MEMBER_ID] } } });
  });

  it("returns real feedback newest first and leaves audit rows out", async () => {
    const page = await feedbacks(null, { input: mine }, adminContext());
    expect(page.items.map((f) => f.id)).toEqual([`${RUN}-new`, `${RUN}-mid`, `${RUN}-old`]);
    expect(page.totalCount).toBe(3);
    expect(page.hasMore).toBe(false);
  });

  it("an audit row stays out even when the caller asks for rating 0", async () => {
    await expect(
      feedbacks(null, { input: { ...mine, ratingMin: 0 } }, adminContext()),
    ).rejects.toMatchObject({ extensions: { code: "BAD_USER_INPUT" } });
  });

  it("filters by rating, date and target type together", async () => {
    const page = await feedbacks(
      null,
      {
        input: {
          ...mine,
          ratingMax: 1,
          from: new Date("2026-09-05T00:00:00Z"),
          to: new Date("2026-09-30T00:00:00Z"),
          targetType: "crisis",
        },
      },
      adminContext(),
    );
    expect(page.items.map((f) => f.id)).toEqual([`${RUN}-new`]);

    const none = await feedbacks(
      null,
      { input: { ...mine, targetType: "event" } },
      adminContext(),
    );
    expect(none.totalCount).toBe(0);
  });

  it("pages with limit and offset", async () => {
    const first = await feedbacks(null, { input: { ...mine, limit: 2 } }, adminContext());
    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);

    const second = await feedbacks(
      null,
      { input: { ...mine, limit: 2, offset: 2 } },
      adminContext(),
    );
    expect(second.items.map((f) => f.id)).toEqual([`${RUN}-old`]);
    expect(second.hasMore).toBe(false);
  });

  it("says what each row is about", async () => {
    const page = await feedbacks(null, { input: { ...mine, limit: 1 } }, adminContext());
    const row = page.items[0]!;
    expect(targetType(row)).toBe("crisis");
    expect(targetId(row)).toBe(crisisId);
  });

  it("a key with feedback:read reads it; a read-only key does not", async () => {
    const ok = await feedbacks(null, { input: mine }, adminContext(["read", "feedback:read"]));
    expect(ok.totalCount).toBe(3);
    await expect(
      feedbacks(null, { input: mine }, adminContext(["read"])),
    ).rejects.toMatchObject({ extensions: { code: "FORBIDDEN", subCode: "MISSING_SCOPE" } });
  });
});

describe("feedbacks-query.db.test", () => {
  it("is a DB-backed suite (skipped without a database)", () => {
    expect(typeof feedbacks).toBe("function");
  });
});
