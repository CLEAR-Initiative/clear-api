import { GraphQLError } from "graphql";
import { canReadSignal } from "../utils/signal-access.js";
import type { Context } from "../context.js";
import { isPlatformAdmin, requireNonWorker, requireRole, resolveTeamMembership } from "../utils/auth-guard.js";
import { logActivity } from "../utils/activity-log.js";
import { requireKeyScope, SCOPE_FEEDBACK_READ } from "../utils/api-key-scopes.js";
import type { Prisma } from "../generated/prisma/client.js";

// ─── Interfaces ──────────────────────────────────────────────────────────────

interface AddFeedbackInput {
  eventId?: string;
  signalId?: string;
  crisisId?: string;
  rating: number;
  text?: string;
}

interface AddCommentInput {
  eventId?: string;
  signalId?: string;
  crisisId?: string;
  analysisAutomationId?: string;
  comment: string;
  tagUserIds?: string[];
}

function exactlyOneTarget(
  eventId: string | undefined,
  signalId: string | undefined,
  crisisId: string | undefined,
  analysisAutomationId?: string,
): void {
  const provided = [eventId, signalId, crisisId, analysisAutomationId].filter(Boolean).length;
  if (provided === 0) {
    throw new GraphQLError("Provide one of eventId, signalId, crisisId, or analysisAutomationId", {
      extensions: { code: "BAD_USER_INPUT" },
    });
  }
  if (provided > 1) {
    throw new GraphQLError("Provide only one of eventId, signalId, crisisId, or analysisAutomationId", {
      extensions: { code: "BAD_USER_INPUT" },
    });
  }
}

interface ReplyToCommentInput {
  repliedToCommentId: string;
  comment: string;
  tagUserIds?: string[];
}

type FeedbackTargetType = "event" | "signal" | "crisis";

interface FeedbacksPageInput {
  limit?: number | null;
  offset?: number | null;
  from?: Date | string | null;
  to?: Date | string | null;
  ratingMin?: number | null;
  ratingMax?: number | null;
  targetType?: FeedbackTargetType | null;
  userId?: string | null;
}

const FEEDBACK_DEFAULT_LIMIT = 25;
const FEEDBACK_MAX_LIMIT = 100;

/** The lowest and highest rating a user can give. */
const RATING_MIN = 1;
const RATING_MAX = 5;

const TARGET_COLUMN: Record<FeedbackTargetType, "eventId" | "signalId" | "crisisId"> = {
  event: "eventId",
  signal: "signalId",
  crisis: "crisisId",
};

function ratingBound(value: number | null | undefined, name: string, fallback: number): number {
  if (value === null || value === undefined) return fallback;
  if (!Number.isInteger(value) || value < RATING_MIN || value > RATING_MAX) {
    throw new GraphQLError(`${name} must be a whole number from ${RATING_MIN} to ${RATING_MAX}`, {
      extensions: { code: "BAD_USER_INPUT" },
    });
  }
  return value;
}

/**
 * The `where` for the `feedbacks` list.
 *
 * The rating range always starts at 1 or above. `user_feedbacks` also holds
 * system audit rows with `rating = 0` (crisis title edits, see
 * crisis.resolver.ts); they are not user feedback and never appear here.
 */
export function buildFeedbacksWhere(input: FeedbacksPageInput): Prisma.userFeedbacksWhereInput {
  const min = ratingBound(input.ratingMin, "ratingMin", RATING_MIN);
  const max = ratingBound(input.ratingMax, "ratingMax", RATING_MAX);
  if (min > max) {
    throw new GraphQLError("ratingMin must not be above ratingMax", {
      extensions: { code: "BAD_USER_INPUT" },
    });
  }
  const where: Prisma.userFeedbacksWhereInput = { rating: { gte: min, lte: max } };
  if (input.from || input.to) {
    where.createdAt = {
      ...(input.from ? { gte: new Date(input.from) } : {}),
      ...(input.to ? { lte: new Date(input.to) } : {}),
    };
  }
  if (input.targetType) where[TARGET_COLUMN[input.targetType]] = { not: null };
  if (input.userId) where.userId = input.userId;
  return where;
}

// ─── Resolver ────────────────────────────────────────────────────────────────

export const feedbackResolvers = {
  Query: {
    /**
     * Every user's feedback, newest first. The `admin` role is the ceiling;
     * an API key must also hold `feedback:read` or be a full key (ADR-0027).
     * A session and a full key pass the scope check.
     */
    feedbacks: async (
      _parent: unknown,
      args: { input?: FeedbacksPageInput | null },
      context: Context,
    ) => {
      requireRole(context, ["admin"]);
      requireKeyScope(context.keyScopes, SCOPE_FEEDBACK_READ);

      const input = args.input ?? {};
      const where = buildFeedbacksWhere(input);
      const limit = Math.min(Math.max(input.limit ?? FEEDBACK_DEFAULT_LIMIT, 1), FEEDBACK_MAX_LIMIT);
      const offset = Math.max(input.offset ?? 0, 0);

      const [items, totalCount] = await Promise.all([
        context.prisma.userFeedbacks.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit,
          skip: offset,
        }),
        context.prisma.userFeedbacks.count({ where }),
      ]);

      return { items, totalCount, hasMore: offset + items.length < totalCount };
    },
  },

  Mutation: {
    addFeedback: async (
      _parent: unknown,
      args: { input: AddFeedbackInput },
      context: Context,
    ) => {
      const user = requireNonWorker(context);
      const { eventId, signalId, crisisId, rating, text } = args.input;

      exactlyOneTarget(eventId, signalId, crisisId);
      if (rating < 1 || rating > 5) {
        throw new GraphQLError("Rating must be between 1 and 5", {
          extensions: { code: "BAD_USER_INPUT" },
        });
      }

      const feedback = await context.prisma.userFeedbacks.create({
        data: {
          userId: user.id,
          eventId: eventId ?? null,
          signalId: signalId ?? null,
          crisisId: crisisId ?? null,
          rating,
          text: text ?? null,
        },
      });

      const target = eventId ? "event" : signalId ? "signal" : "crisis";
      const targetId = eventId ?? signalId ?? crisisId ?? null;
      void logActivity(context.prisma, {
        userId: user.id,
        action: "feedback.create",
        resourceType: "feedback",
        resourceId: feedback.id,
        metadata: {
          rating,
          target,
          targetId,
          hasText: Boolean(text),
        },
      });

      return feedback;
    },

    deleteFeedback: async (
      _parent: unknown,
      args: { id: string },
      context: Context,
    ) => {
      const user = requireNonWorker(context);

      const feedback = await context.prisma.userFeedbacks.findUnique({
        where: { id: args.id },
      });
      if (!feedback) {
        throw new GraphQLError("Feedback not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }
      if (feedback.userId !== user.id && !isPlatformAdmin(user)) {
        throw new GraphQLError("You can only delete your own feedback", {
          extensions: { code: "FORBIDDEN" },
        });
      }

      await context.prisma.userFeedbacks.delete({ where: { id: args.id } });
      return true;
    },

    addComment: async (
      _parent: unknown,
      args: { input: AddCommentInput },
      context: Context,
    ) => {
      const user = requireNonWorker(context);
      const { eventId, signalId, crisisId, analysisAutomationId, comment, tagUserIds } = args.input;

      exactlyOneTarget(eventId, signalId, crisisId, analysisAutomationId);

      if (analysisAutomationId) {
        const automation = await context.prisma.analysisAutomation.findUnique({
          where: { id: analysisAutomationId },
          select: { teamId: true },
        });
        if (!automation) {
          throw new GraphQLError("Analysis automation not found", { extensions: { code: "NOT_FOUND" } });
        }
        if (automation.teamId) {
          await resolveTeamMembership(context.prisma, user.id, automation.teamId, user.role);
        }
      }

      const created = await context.prisma.userComments.create({
        data: {
          userId: user.id,
          eventId: eventId ?? null,
          signalId: signalId ?? null,
          crisisId: crisisId ?? null,
          analysisAutomationId: analysisAutomationId ?? null,
          comment,
          isCommentReply: false,
        },
      });

      if (tagUserIds?.length) {
        await context.prisma.commentTags.createMany({
          data: tagUserIds.map((userId) => ({
            userId,
            commentId: created.id,
          })),
          skipDuplicates: true,
        });
      }

      return created;
    },

    replyToComment: async (
      _parent: unknown,
      args: { input: ReplyToCommentInput },
      context: Context,
    ) => {
      const user = requireNonWorker(context);
      const { repliedToCommentId, comment, tagUserIds } = args.input;

      const parentComment = await context.prisma.userComments.findUnique({
        where: { id: repliedToCommentId },
      });
      if (!parentComment) {
        throw new GraphQLError("Comment not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      // Re-check membership on a team automation's discussion — inheriting the
      // parent's analysisAutomationId must NOT let a former member (or a
      // non-member) post into a team-scoped thread. Mirrors addComment's gate.
      if (parentComment.analysisAutomationId) {
        const automation = await context.prisma.analysisAutomation.findUnique({
          where: { id: parentComment.analysisAutomationId },
          select: { teamId: true },
        });
        if (automation?.teamId) {
          await resolveTeamMembership(context.prisma, user.id, automation.teamId, user.role);
        }
      }

      const created = await context.prisma.userComments.create({
        data: {
          userId: user.id,
          eventId: parentComment.eventId,
          signalId: parentComment.signalId,
          crisisId: parentComment.crisisId,
          analysisAutomationId: parentComment.analysisAutomationId ?? null,
          comment,
          isCommentReply: true,
          repliedToCommentId,
        },
      });

      if (tagUserIds?.length) {
        await context.prisma.commentTags.createMany({
          data: tagUserIds.map((userId) => ({
            userId,
            commentId: created.id,
          })),
          skipDuplicates: true,
        });
      }

      return created;
    },

    deleteComment: async (
      _parent: unknown,
      args: { id: string },
      context: Context,
    ) => {
      const user = requireNonWorker(context);

      const comment = await context.prisma.userComments.findUnique({
        where: { id: args.id },
      });
      if (!comment) {
        throw new GraphQLError("Comment not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }
      if (comment.userId !== user.id && !isPlatformAdmin(user)) {
        throw new GraphQLError("You can only delete your own comments", {
          extensions: { code: "FORBIDDEN" },
        });
      }

      await context.prisma.userComments.delete({ where: { id: args.id } });
      return true;
    },

    tagUsersInComment: async (
      _parent: unknown,
      args: { commentId: string; userIds: string[] },
      context: Context,
    ) => {
      requireNonWorker(context);

      const comment = await context.prisma.userComments.findUnique({
        where: { id: args.commentId },
      });
      if (!comment) {
        throw new GraphQLError("Comment not found", {
          extensions: { code: "NOT_FOUND" },
        });
      }

      await context.prisma.commentTags.createMany({
        data: args.userIds.map((userId) => ({
          userId,
          commentId: args.commentId,
        })),
        skipDuplicates: true,
      });

      return comment;
    },
  },

  UserFeedback: {
    targetType: (parent: {
      eventId: string | null;
      signalId: string | null;
      crisisId: string | null;
    }): FeedbackTargetType | null =>
      parent.eventId ? "event" : parent.signalId ? "signal" : parent.crisisId ? "crisis" : null,
    targetId: (parent: {
      eventId: string | null;
      signalId: string | null;
      crisisId: string | null;
    }) => parent.eventId ?? parent.signalId ?? parent.crisisId ?? null,
    user: (parent: { userId: string }, _args: unknown, { prisma }: Context) => {
      return prisma.user.findUnique({ where: { id: parent.userId } });
    },
    event: (parent: { eventId: string | null }, _args: unknown, { prisma }: Context) => {
      if (!parent.eventId) return null;
      return prisma.events.findUnique({ where: { id: parent.eventId } });
    },
    signal: async (
      parent: { signalId: string | null },
      _args: unknown,
      { prisma, signalScope }: Context,
    ) => {
      if (!parent.signalId) return null;
      const sig = await prisma.signals.findUnique({ where: { id: parent.signalId } });
      // Null rather than the row when it is out of scope — the feedback or
      // comment itself stays readable, its Signal does not.
      return canReadSignal(signalScope, sig) ? sig : null;
    },
    crisis: (parent: { crisisId: string | null }, _args: unknown, { prisma }: Context) => {
      if (!parent.crisisId) return null;
      return prisma.crises.findUnique({ where: { id: parent.crisisId } });
    },
  },

  UserComment: {
    user: (parent: { userId: string }, _args: unknown, { prisma }: Context) => {
      return prisma.user.findUnique({ where: { id: parent.userId } });
    },
    event: (parent: { eventId: string | null }, _args: unknown, { prisma }: Context) => {
      if (!parent.eventId) return null;
      return prisma.events.findUnique({ where: { id: parent.eventId } });
    },
    signal: async (
      parent: { signalId: string | null },
      _args: unknown,
      { prisma, signalScope }: Context,
    ) => {
      if (!parent.signalId) return null;
      const sig = await prisma.signals.findUnique({ where: { id: parent.signalId } });
      // Null rather than the row when it is out of scope — the feedback or
      // comment itself stays readable, its Signal does not.
      return canReadSignal(signalScope, sig) ? sig : null;
    },
    crisis: (parent: { crisisId: string | null }, _args: unknown, { prisma }: Context) => {
      if (!parent.crisisId) return null;
      return prisma.crises.findUnique({ where: { id: parent.crisisId } });
    },
    tags: (parent: { id: string }, _args: unknown, { prisma }: Context) => {
      return prisma.commentTags.findMany({ where: { commentId: parent.id } });
    },
  },

  CommentTag: {
    user: (parent: { userId: string }, _args: unknown, { prisma }: Context) => {
      return prisma.user.findUnique({ where: { id: parent.userId } });
    },
    comment: (parent: { commentId: string }, _args: unknown, { prisma }: Context) => {
      return prisma.userComments.findUnique({ where: { id: parent.commentId } });
    },
  },
};
