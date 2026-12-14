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
  FOREIGN_ID_MARKER,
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
function prismaStub(rows: StubRow[], awaitingMediaCount = 0) {
  const updates: Array<{ id: string; data: Record<string, unknown> }> = [];
  let lastFindArgs: Record<string, unknown> | null = null;
  const prisma = {
    groundMessages: {
      findMany: async (args: Record<string, unknown>) => {
        lastFindArgs = args;
        return rows;
      },
      count: async () => awaitingMediaCount,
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
    expect(result).toEqual({ deleted: 1, failed: 0, foreign: 0, awaitingMedia: 0 });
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

    expect(result).toEqual({ deleted: 0, failed: 1, foreign: 0, awaitingMedia: 0 });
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

    expect(result).toEqual({ deleted: 1, failed: 1, foreign: 0, awaitingMedia: 0 });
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

    expect(result).toEqual({ deleted: 0, failed: 0, foreign: 1, awaitingMedia: 0 });
    expect(deleter).not.toHaveBeenCalled();
    // Marked, not deleted: it leaves the queue without claiming the copy is gone.
    expect(updates).toHaveLength(1);
    expect(updates[0]!.id).toBe("gm_meta");
    expect(updates[0]!.data.transportDeleteError).toBe(FOREIGN_ID_MARKER);
    expect(updates[0]!.data).not.toHaveProperty("transportDeletedAt");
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

    expect(result).toEqual({ deleted: 1, failed: 0, foreign: 0, awaitingMedia: 0 });
    expect(updates[0]!.data.transportDeletedAt).toBeInstanceOf(Date);
  });
});

describe("sweepHotlineTransportDeletes — what it refuses to delete", () => {
  it("never claims a row whose own media has not landed yet", async () => {
    const { prisma, findArgs } = prismaStub([]);
    await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
    });

    const and = (findArgs()?.where as { AND: Array<Record<string, unknown>> }).AND;
    // hotline-ingest persists the row before fetching media, so mediaRefs set
    // with mediaKeys empty is a pending backfill. Deleting Twilio's message
    // deletes its media, which would be the only copy left.
    expect(and[0]).toEqual({
      OR: [{ mediaRefs: { isEmpty: true } }, { mediaKeys: { isEmpty: false } }],
    });
  });

  it("reports how many rows it held back for pending media", async () => {
    const { prisma } = prismaStub([], 3);
    const result = await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
    });
    expect(result.awaitingMedia).toBe(3);
  });

  it("excludes rows already marked as a foreign id, so they cannot fill every batch", async () => {
    const { prisma, findArgs } = prismaStub([]);
    await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
    });

    const and = (findArgs()?.where as { AND: Array<Record<string, unknown>> }).AND;
    expect(and[1]).toEqual({
      OR: [
        { transportDeleteError: null },
        { transportDeleteError: { not: FOREIGN_ID_MARKER } },
      ],
    });
  });

  it("rotates by last attempt, so rows that keep failing cannot hold every batch slot", async () => {
    const { prisma, findArgs } = prismaStub([]);
    await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
    });

    // Never-attempted first, then least-recently-tried. Ordering by createdAt
    // alone would let the oldest 50 failures occupy every sweep forever.
    expect(findArgs()?.orderBy).toEqual([
      { transportDeleteAttemptedAt: { sort: "asc", nulls: "first" } },
      { createdAt: "asc" },
    ]);
  });

  it("stamps the attempt time whatever the outcome, so the rotation can order by it", async () => {
    const { prisma, updates } = prismaStub([
      { id: "gm_ok", externalId: `whatsapp:+14155238886:${SID_A}` },
      { id: "gm_bad", externalId: `whatsapp:+14155238886:${SID_B}` },
      { id: "gm_meta", externalId: "whatsapp:+14155238886:wamid.HBgLMjQ5OTEyMzQ1Ng" },
    ]);

    await sweepHotlineTransportDeletes({
      prisma,
      accountSid: ACCOUNT_SID,
      authToken: AUTH_TOKEN,
      now: NOW,
      deleter: async (sid: string) => {
        if (sid === SID_B) throw new Error("HTTP 500");
        return { status: "deleted" } as const;
      },
    });

    expect(updates).toHaveLength(3);
    for (const update of updates) {
      expect(update.data.transportDeleteAttemptedAt).toBeInstanceOf(Date);
    }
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
