/**
 * Unit tests for the hotline transport-delete sweeper (clear #1991) — the
 * durable half of "delete Twilio's copy of each message". The webhook's
 * inline attempt is best-effort; everything that makes the deletion
 * guaranteed rather than attempted is asserted here.
 *
 * Hermetic: a structural Prisma stub and an injected deleter, no network and
 * no database.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PrismaClient } from "../../src/generated/prisma/client.js";
import {
  sweepHotlineTransportDeletes,
  recordTransportDeleteOutcome,
  TRANSPORT_DELETE_GRACE_MS,
} from "../../src/services/hotline-transport-delete.js";

const ACCOUNT_SID = "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const AUTH_TOKEN = "test-auth-token";
const SID_A = "MM0123456789abcdef0123456789abcdef";
const SID_B = "SMfedcba9876543210fedcba9876543210";
const NOW = new Date("2026-12-14T12:00:00.000Z");

interface StubRow {
  id: string;
  externalId: string;
}

/** Prisma stub that records the where-clause it was asked for, so the tests
 * can assert WHICH rows the sweeper claims as well as what it does to them. */
function prismaStub(rows: StubRow[]) {
  const updates: Array<{ id: string; data: Record<string, unknown> }> = [];
  let lastFindArgs: Record<string, unknown> | null = null;
  const prisma = {
    groundMessages: {
      findMany: async (args: Record<string, unknown>) => {
        lastFindArgs = args;
        return rows;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        updates.push({ id: where.id, data });
        return {};
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        updates.push({ id: where.id, data });
        return { count: 1 };
      },
    },
  };
  return {
    prisma: prisma as unknown as PrismaClient,
    updates,
    findArgs: () => lastFindArgs,
  };
}

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  errorSpy.mockRestore();
});

describe("sweepHotlineTransportDeletes", () => {
  it("claims only hotline messages whose transport copy is still there, oldest first, past the grace period", async () => {
    const { prisma, findArgs } = prismaStub([]);
    await sweepHotlineTransportDeletes({ prisma, accountSid: ACCOUNT_SID, authToken: AUTH_TOKEN, now: NOW });

    expect(findArgs()).toMatchObject({
      where: {
        transportDeletedAt: null,
        createdAt: { lt: new Date(NOW.getTime() - TRANSPORT_DELETE_GRACE_MS) },
        source: { kind: "hotline" },
      },
      orderBy: { createdAt: "asc" },
    });
  });

  it("marks a message deleted and clears any earlier error", async () => {
    const { prisma, updates } = prismaStub([
      { id: "gm_1", externalId: `whatsapp:+14155238886:${SID_A}` },
    ]);
    const deleter = vi.fn(async () => ({ status: "deleted" }) as const);

    const result = await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
      deleter,
    });

    expect(deleter).toHaveBeenCalledWith(SID_A);
    expect(result).toEqual({ deleted: 1, failed: 0, foreign: 0 });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.id).toBe("gm_1");
    expect(updates[0]!.data.transportDeletedAt).toBeInstanceOf(Date);
    expect(updates[0]!.data.transportDeleteError).toBeNull();
  });

  it("records the failure and leaves the marker unset, so the next sweep retries", async () => {
    const { prisma, updates } = prismaStub([
      { id: "gm_1", externalId: `whatsapp:+14155238886:${SID_A}` },
    ]);
    const deleter = vi.fn(async () => {
      throw new Error(`Twilio delete failed for message ${SID_A}: HTTP 500`);
    });

    const result = await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
      deleter,
    });

    expect(result).toEqual({ deleted: 0, failed: 1, foreign: 0 });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.data.transportDeleteError).toContain("HTTP 500");
    expect(updates[0]!.data).not.toHaveProperty("transportDeletedAt");
  });

  it("keeps going after one message fails, so a bad message cannot block the queue", async () => {
    const { prisma, updates } = prismaStub([
      { id: "gm_bad", externalId: `whatsapp:+14155238886:${SID_A}` },
      { id: "gm_good", externalId: `whatsapp:+14155238886:${SID_B}` },
    ]);
    const deleter = vi.fn(async (sid: string) => {
      if (sid === SID_A) throw new Error("HTTP 500");
      return { status: "deleted" } as const;
    });

    const result = await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
      deleter,
    });

    expect(result).toEqual({ deleted: 1, failed: 1, foreign: 0 });
    expect(updates.map((u) => u.id)).toEqual(["gm_bad", "gm_good"]);
  });

  it("counts a non-Twilio id as foreign — neither deleted nor marked", async () => {
    const { prisma, updates } = prismaStub([
      { id: "gm_meta", externalId: "whatsapp:+14155238886:wamid.HBgLMjQ5OTEyMzQ1Ng" },
    ]);
    const deleter = vi.fn(async () => ({ status: "deleted" }) as const);

    const result = await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
      deleter,
    });

    expect(result).toEqual({ deleted: 0, failed: 0, foreign: 1 });
    expect(deleter).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it("treats an already-absent copy as done", async () => {
    const { prisma, updates } = prismaStub([
      { id: "gm_1", externalId: `whatsapp:+14155238886:${SID_A}` },
    ]);

    const result = await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
      deleter: async () => ({ status: "already_absent" }) as const,
    });

    expect(result).toEqual({ deleted: 1, failed: 0, foreign: 0 });
    expect(updates[0]!.data.transportDeletedAt).toBeInstanceOf(Date);
  });
});

describe("recordTransportDeleteOutcome", () => {
  it("redacts a phone number the transport echoed back into the error", async () => {
    const { prisma, updates } = prismaStub([]);

    await recordTransportDeleteOutcome({
      prisma,
      messageId: "gm_1",
      outcome: { error: new Error("rejected for +14155238886") },
    });

    expect(updates).toHaveLength(1);
    const stored = updates[0]!.data.transportDeleteError as string;
    expect(stored).not.toContain("14155238886");
  });

  it("uses updateMany so a row deleted since ingest is a no-op, not a throw", async () => {
    const updateMany = vi.fn(async () => ({ count: 0 }));
    const prisma = { groundMessages: { updateMany } } as unknown as PrismaClient;

    await expect(
      recordTransportDeleteOutcome({ prisma, messageId: "gone", outcome: "deleted" }),
    ).resolves.toBeUndefined();
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});
