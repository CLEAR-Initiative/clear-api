/**
 * `rotateDevUserApiKey` against the real schema: two rotations at the same
 * moment must not turn a read-only key into a full one (ADR-0027).
 *
 * Without the row lock, the second rotation can run between the first one's
 * revocation and its new key, find no active key, and take the column's
 * default scope, `full`.
 *
 * Self-seeding: two users and their keys, deleted in afterAll.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

vi.mock("../../src/services/messaging/index.js", () => ({
  getEmailProvider: vi.fn(async () => ({ send: vi.fn(async () => undefined) })),
  templates: {
    welcomeDevUser: vi.fn(() => ({ subject: "s", textBody: "t", htmlBody: "<p>" })),
  },
}));
vi.mock("../../src/utils/activity-log.js", () => ({ logActivity: vi.fn(async () => undefined) }));

import { prisma } from "../../src/lib/prisma.js";
import { devUserResolvers } from "../../src/resolvers/devUser.resolver.js";
import type { Context } from "../../src/context.js";
import { describeIfDb } from "../helpers/db.js";

const RUN = `rotate-race-${Date.now()}`;
const ADMIN_ID = `${RUN}-admin`;
const DEV_ID = `${RUN}-dev`;

const { rotateDevUserApiKey } = devUserResolvers.Mutation;

function adminContext(): Context {
  return {
    prisma,
    user: { id: ADMIN_ID, role: "admin" } as Context["user"],
    session: null,
    authMethod: "session",
    keyScopes: null,
  } as Context;
}

describeIfDb("rotateDevUserApiKey: overlapping rotations", () => {
  beforeAll(async () => {
    for (const [id, role] of [
      [ADMIN_ID, "admin"],
      [DEV_ID, "member"],
    ] as const) {
      await prisma.user.create({ data: { id, name: id, email: `${id}@example.test`, role } });
    }
    await prisma.apiKeys.create({
      data: {
        userId: DEV_ID,
        name: "read-only",
        prefix: "sk_live_race",
        keyHash: `${RUN}-hash`,
        scopes: ["read"],
      },
    });
  });

  afterAll(async () => {
    await prisma.apiKeys.deleteMany({ where: { userId: { in: [ADMIN_ID, DEV_ID] } } });
    await prisma.user.deleteMany({ where: { id: { in: [ADMIN_ID, DEV_ID] } } });
  });

  it("leaves one active key, and it is still read-only", async () => {
    await Promise.all(
      Array.from({ length: 8 }, () => rotateDevUserApiKey(null, { userId: DEV_ID }, adminContext())),
    );

    const active = await prisma.apiKeys.findMany({
      where: { userId: DEV_ID, revokedAt: null },
      select: { scopes: true },
    });
    expect(active).toEqual([{ scopes: ["read"] }]);

    const everFull = await prisma.apiKeys.count({
      where: { userId: DEV_ID, scopes: { has: "full" } },
    });
    expect(everFull).toBe(0);
  });
});

describe("devUser-rotation.db.test", () => {
  it("is a DB-backed suite (skipped without a database)", () => {
    expect(typeof rotateDevUserApiKey).toBe("function");
  });
});
