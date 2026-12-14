/**
 * Durable retry for "delete Twilio's copy of each hotline message"
 * (Exponential ticket #1991).
 *
 * The webhook deletes the transport's copy inline, straight after it has
 * answered Twilio (routes/hotline-webhook.ts). That is the fast path and it
 * is best-effort by design: an inline delete that failed must never fail the
 * webhook, because a 5xx would ask Twilio to redeliver a message we have
 * already stored. So the inline attempt records its outcome on the row and
 * this sweeper is what makes the deletion durable — it picks up every
 * hotline message whose transport copy is still there and tries again.
 *
 * WHICH ROWS. `transportDeletedAt IS NULL` on a message whose source is of
 * kind "hotline". The kind filter matters: group-export messages have no
 * transport copy to delete, so their marker is null forever and they must
 * not enter this queue. A grace period keeps the sweeper off rows the
 * webhook is still working on, so the two paths do not race for the same
 * message.
 *
 * WHICH TRANSPORT. The MessageSid comes from the row's own externalId
 * (`whatsapp:{transportId}:{MessageSid}`), so nothing stores the id twice.
 * A hotline row whose externalId carries something that is not a Twilio SID
 * is counted and reported, not retried and not marked: that is a different
 * transport (Meta's Cloud API uses a wamid), and its adapter owns deleting
 * its own copies. Marking such a row deleted would be a lie; writing an
 * error to it on every sweep would be noise.
 *
 * NEVER BEFORE OUR OWN COPY IS COMPLETE. hotline-ingest persists the row
 * BEFORE fetching media, so a failed fetch or S3 upload leaves a row with
 * `mediaRefs` set and `mediaKeys` empty, waiting for a retry to backfill it.
 * Deleting Twilio's message deletes its media too, so sweeping such a row
 * would destroy the only remaining source of that attachment. The query
 * therefore skips any row whose media has not landed, and counts them so a
 * stuck attachment is visible rather than silent.
 *
 * NO ROW CAN STARVE ANOTHER. The batch is bounded, so a wall of rows this
 * sweeper cannot delete — a foreign id, a message Twilio keeps refusing —
 * would otherwise fill every batch and leave a newer reporter's number at
 * Twilio indefinitely. Three guards: a foreign id is marked once and then
 * excluded; the order puts never-attempted rows first; and among rows that
 * have been tried, the least-recently-tried goes first, so 51 failing rows
 * rotate through the batch instead of the same 50 holding it forever.
 *
 * ONE SWEEP AT A TIME. A full batch of deletes can outlast the interval, so
 * the schedule skips a tick while a sweep is still running instead of
 * stacking runs that select overlapping rows.
 *
 * SINGLE REPLICA, like the webhook retry worker and the activity-log trim
 * worker. Two replicas would race to delete the same message; the loser gets
 * a 404, which `deleteTwilioMessage` already reports as success — so the
 * race is harmless rather than merely unlikely.
 */

import type { PrismaClient } from "../generated/prisma/client.js";
import { failureErrorText } from "./ground-failure-text.js";
import {
  deleteTwilioMessage,
  messageSidFromExternalId,
  type TwilioDeleteOutcome,
} from "./twilio-message-delete.js";

/** Rows younger than this are left to the webhook's inline attempt, which
 * runs milliseconds after the row is created. */
export const TRANSPORT_DELETE_GRACE_MS = 2 * 60 * 1000;
/** Rows per sweep. Bounded so one sweep cannot spend minutes in Twilio
 * calls; the next sweep continues from the oldest still-undeleted row. */
export const TRANSPORT_DELETE_BATCH = 50;

/** Written to `transportDeleteError` on a hotline row whose externalId is not
 * a Twilio SID, so it leaves the queue instead of filling a batch forever. Its
 * own transport's adapter owns deleting its copies; the marker says why this
 * sweeper passed it over, without claiming the copy is gone. */
export const FOREIGN_ID_MARKER = "not a Twilio message id — another transport owns this copy";

const INTERVAL_MS = 5 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 90_000;

export interface HotlineTransportDeleteResult {
  /** Rows whose transport copy is now gone (204 or 404). */
  deleted: number;
  /** Rows whose delete failed again; the error is on the row. */
  failed: number;
  /** Hotline rows whose externalId is not a Twilio SID — another
   * transport's, so not this sweeper's to delete. Marked once, then excluded
   * from later sweeps. */
  foreign: number;
  /** Hotline rows held back because our own copy is incomplete (media
   * pending). Not deleted, not failed — deliberately skipped. */
  awaitingMedia: number;
}

/** The delete call, injected so tests need no network. */
export type TransportDeleter = (messageSid: string) => Promise<TwilioDeleteOutcome>;

/**
 * One sweep: retry the transport delete for every hotline message that
 * still has a copy at Twilio.
 *
 * Returns what it did. Never throws for a single message — one message's
 * failure is recorded on its row and the sweep continues, so a persistently
 * bad message cannot block the queue behind it.
 */
export async function sweepHotlineTransportDeletes(options: {
  prisma: PrismaClient;
  accountSid: string;
  authToken: string;
  now?: Date;
  limit?: number;
  graceMs?: number;
  /** Overrides the real Twilio call (tests). */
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
      // Our own copy must be complete first: mediaRefs set with mediaKeys
      // empty is a row waiting for its media backfill. Written as a positive
      // OR rather than a NOT so the Postgres NULL semantics are obvious.
      { OR: [{ mediaRefs: { isEmpty: true } }, { mediaKeys: { isEmpty: false } }] },
      // A foreign id is marked once and then skipped. The null branch is
      // explicit because `not` on a nullable column is the kind of thing that
      // silently drops NULL rows.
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
    // Never-attempted rows first (null attempt time), then the
    // least-recently-tried, so a set of rows that keep failing rotates through
    // the batch rather than occupying it. `createdAt` only breaks ties.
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
      // The message text and the reporter's handle are never in scope here;
      // failureErrorText redacts anything phone-shaped the transport echoed
      // back regardless.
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

/**
 * Record the outcome of the webhook's inline delete attempt. Separate from
 * the sweep so the route has one small, testable call and no Prisma query
 * shapes of its own.
 *
 * `messageId` is the groundMessages row id. A row that vanished between
 * ingest and this write (a reviewer deleting a thread) is not an error: the
 * update is a no-op via updateMany, which matches zero rows instead of
 * throwing P2025.
 */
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
/** A full batch of deletes can take longer than the interval, so a tick that
 * lands on a running sweep is dropped rather than stacked: two concurrent
 * sweeps select overlapping rows and send the same deletes twice. */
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
      // Held back on purpose: deleting Twilio's copy would destroy the only
      // remaining source of an attachment our own retry has not stored yet.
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

/**
 * Start the retry schedule: once shortly after boot, then every 5 minutes.
 * Idempotent. Returns false (and starts nothing) when the Twilio credentials
 * are absent — an environment with no hotline has nothing to sweep, and
 * logging a credential error every 5 minutes would bury real ones.
 */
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

/** Stop the schedule (tests, graceful shutdown). Clears the in-flight guard so
 * a restarted worker is not blocked by a sweep that was cut short. */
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
