/**
 * Durable retry for "delete Twilio's copy of each hotline message" (#1991).
 *
 * The webhook deletes inline after it has answered Twilio, best-effort: a 5xx
 * there would ask Twilio to redeliver a message we have already stored. This
 * sweeper is what makes the deletion durable.
 *
 * Two things the query encodes that the code cannot state on its own:
 *
 *   - hotline-ingest persists the row BEFORE fetching media, so `mediaRefs`
 *     set with `mediaKeys` empty means a backfill is still owed. Deleting the
 *     Twilio message deletes its media too, which would destroy the only
 *     remaining copy of that attachment.
 *   - A row this sweeper can never delete would otherwise hold a batch slot
 *     forever and leave a newer reporter's number at Twilio. Hence the foreign
 *     marker, and the least-recently-tried ordering.
 *
 * Single replica, like the webhook retry and activity-log trim workers. Two
 * would race to delete the same message; the loser gets a 404, which
 * `deleteTwilioMessage` reports as success.
 */

import type { PrismaClient } from "../generated/prisma/client.js";
import { failureErrorText } from "./ground-failure-text.js";
import {
  deleteTwilioMessage,
  messageSidFromExternalId,
  type TwilioDeleteOutcome,
} from "./twilio-message-delete.js";

/** Leaves the webhook's inline attempt alone. */
export const TRANSPORT_DELETE_GRACE_MS = 2 * 60 * 1000;
export const TRANSPORT_DELETE_BATCH = 50;

/** Says why the sweeper passed a row over, without claiming the copy is gone. */
export const FOREIGN_ID_MARKER = "not a Twilio message id — another transport owns this copy";

const INTERVAL_MS = 5 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 90_000;

export interface HotlineTransportDeleteResult {
  deleted: number;
  failed: number;
  /** Another transport's id — its own adapter owns deleting those copies. */
  foreign: number;
  /** Held back: media still owed. Not deleted, not failed. */
  awaitingMedia: number;
}

export type TransportDeleter = (messageSid: string) => Promise<TwilioDeleteOutcome>;

/** Never throws for a single message: the failure goes on its row and the
 * sweep continues, so one bad message cannot block the queue behind it. */
export async function sweepHotlineTransportDeletes(options: {
  prisma: PrismaClient;
  accountSid: string;
  authToken: string;
  now?: Date;
  limit?: number;
  graceMs?: number;
  deleter?: TransportDeleter;
}): Promise<HotlineTransportDeleteResult> {
  const { prisma, accountSid, authToken } = options;
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - (options.graceMs ?? TRANSPORT_DELETE_GRACE_MS));
  const deleter: TransportDeleter =
    options.deleter ??
    ((messageSid) => deleteTwilioMessage({ accountSid, authToken, messageSid }));

  const eligible = {
    transportDeletedAt: null,
    createdAt: { lt: cutoff },
    source: { kind: "hotline" },
    AND: [
      // Positive OR, not a NOT: `NOT (col = x)` does not match NULL in Postgres.
      { OR: [{ mediaRefs: { isEmpty: true } }, { mediaKeys: { isEmpty: false } }] },
      {
        OR: [
          { transportDeleteError: null },
          { transportDeleteError: { not: FOREIGN_ID_MARKER } },
        ],
      },
    ],
  };

  const rows = await prisma.groundMessages.findMany({
    where: eligible,
    select: { id: true, externalId: true },
    // Least-recently-tried first, so failing rows rotate through the batch.
    orderBy: [
      { transportDeleteAttemptedAt: { sort: "asc", nulls: "first" } },
      { createdAt: "asc" },
    ],
    take: options.limit ?? TRANSPORT_DELETE_BATCH,
  });

  const awaitingMedia = await prisma.groundMessages.count({
    where: {
      transportDeletedAt: null,
      createdAt: { lt: cutoff },
      source: { kind: "hotline" },
      mediaKeys: { isEmpty: true },
      mediaRefs: { isEmpty: false },
    },
  });

  const result: HotlineTransportDeleteResult = {
    deleted: 0,
    failed: 0,
    foreign: 0,
    awaitingMedia,
  };
  for (const row of rows) {
    const messageSid = messageSidFromExternalId(row.externalId);
    if (!messageSid) {
      result.foreign += 1;
      await prisma.groundMessages
        .update({
          where: { id: row.id },
          data: { transportDeleteError: FOREIGN_ID_MARKER, transportDeleteAttemptedAt: new Date() },
        })
        .catch((writeErr: unknown) => {
          console.error(
            `[hotline-transport-delete] could not mark row ${row.id} as a foreign id:`,
            writeErr,
          );
        });
      continue;
    }
    try {
      await deleter(messageSid);
      await prisma.groundMessages.update({
        where: { id: row.id },
        data: {
          transportDeletedAt: new Date(),
          transportDeleteError: null,
          transportDeleteAttemptedAt: new Date(),
        },
      });
      result.deleted += 1;
    } catch (err) {
      result.failed += 1;
      const error = failureErrorText(err instanceof Error ? err.message : String(err));
      console.error(`[hotline-transport-delete] message ${messageSid} not deleted: ${error}`);
      await prisma.groundMessages
        .update({
          where: { id: row.id },
          data: { transportDeleteError: error, transportDeleteAttemptedAt: new Date() },
        })
        .catch((writeErr: unknown) => {
          console.error(
            `[hotline-transport-delete] could not record the failure on row ${row.id}:`,
            writeErr,
          );
        });
    }
  }
  return result;
}

/** Records the webhook's inline attempt. updateMany, not update: a row deleted
 * between ingest and this write is a no-op rather than a P2025. */
export async function recordTransportDeleteOutcome(options: {
  prisma: Pick<PrismaClient, "groundMessages">;
  messageId: string;
  outcome: "deleted" | { error: unknown };
}): Promise<void> {
  const data =
    options.outcome === "deleted"
      ? { transportDeletedAt: new Date(), transportDeleteError: null }
      : {
          transportDeleteError: failureErrorText(
            options.outcome.error instanceof Error
              ? options.outcome.error.message
              : String(options.outcome.error),
          ),
        };
  await options.prisma.groundMessages.updateMany({ where: { id: options.messageId }, data });
}

let timer: ReturnType<typeof setInterval> | null = null;
let firstRun: ReturnType<typeof setTimeout> | null = null;
/** A full batch can outlast the interval; stacked sweeps would select
 * overlapping rows and send the same deletes twice. */
let sweepInFlight = false;

async function runOnce(prisma: PrismaClient, accountSid: string, authToken: string): Promise<void> {
  if (sweepInFlight) {
    console.warn("[hotline-transport-delete] previous sweep still running — skipping this tick");
    return;
  }
  sweepInFlight = true;
  try {
    const { deleted, failed, foreign, awaitingMedia } = await sweepHotlineTransportDeletes({
      prisma,
      accountSid,
      authToken,
    });
    if (deleted > 0 || failed > 0) {
      console.log(
        `[hotline-transport-delete] deleted ${deleted}, still failing ${failed} at Twilio`,
      );
    }
    if (foreign > 0) {
      console.warn(
        `[hotline-transport-delete] ${foreign} hotline message(s) carry a non-Twilio id — ` +
          "their transport's own adapter owns deleting them",
      );
    }
    if (awaitingMedia > 0) {
      console.warn(
        `[hotline-transport-delete] ${awaitingMedia} hotline message(s) still have media ` +
          "pending — their Twilio copy is kept until the attachment is stored",
      );
    }
  } catch (err) {
    console.error("[hotline-transport-delete] sweep failed:", err);
  } finally {
    sweepInFlight = false;
  }
}

/** Idempotent. False when there are no Twilio credentials: an environment with
 * no hotline has nothing to sweep, and a credential error every 5 minutes
 * would bury real ones. */
export function startHotlineTransportDeleteWorker(
  prisma: PrismaClient,
  accountSid: string | undefined,
  authToken: string | undefined,
): boolean {
  if (!accountSid || !authToken) return false;
  if (timer !== null) return true;
  firstRun = setTimeout(() => {
    firstRun = null;
    void runOnce(prisma, accountSid, authToken);
  }, FIRST_RUN_DELAY_MS);
  firstRun.unref?.();
  timer = setInterval(() => void runOnce(prisma, accountSid, authToken), INTERVAL_MS);
  timer.unref?.();
  return true;
}

/** Clears the in-flight guard too, so a restarted worker is not blocked by a
 * sweep that was cut short. */
export function stopHotlineTransportDeleteWorker(): void {
  sweepInFlight = false;
  if (firstRun !== null) {
    clearTimeout(firstRun);
    firstRun = null;
  }
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}
