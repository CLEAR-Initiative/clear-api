/**
 * Unit tests for the auth guards in `src/utils/auth-guard.ts` — the helpers
 * every resolver leans on for access control.
 *
 * DB-free: `prisma` is stubbed per-test, so these exercise the guard logic
 * (auth/role checks, the org-share visibility rule, the per-request PII cache)
 * without touching a database. They always run, including in CI.
 */

import { describe, it, expect, vi } from "vitest";
import { GraphQLError } from "graphql";
import {
  isHumanPlatformAdmin,
  isPlatformAdmin,
  requireAuth,
  requireContentReader,
  requireNonWorker,
  requireGroundInboxAccess,
  requireNonWorkerContentReader,
  requireRole,
  requireTeamContentWriter,
  resolveTeamMembership,
  canSeeUserPii,
  canSeeUserPrivate,
  requireGroundInboxAccess,
  groundSourceScope,
  assertGroundSourceInScope,
} from "../../src/utils/auth-guard.js";
import type { Context } from "../../src/context.js";

type User = { id: string; role: string | null; isActive?: boolean };

/**
 * Builds a Context. `prisma` accepts a partial override so each test only
 * stubs the delegate it actually uses.
 */
function buildContext(
  user: User | null,
  prisma: Record<string, unknown> = {},
): Context {
  return {
    prisma: prisma as Context["prisma"],
    user: user as Context["user"],
    session: null,
    authMethod: user ? "session" : null,
  } as Context;
}

/** Extract the `code` from a thrown GraphQLError for assertions. */
function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof GraphQLError) return String(e.extensions?.code);
    throw e;
  }
  throw new Error("expected the function to throw");
}

describe("requireAuth", () => {
  it("returns the user when authenticated", () => {
    const user = { id: "u1", role: "member" };
    expect(requireAuth(buildContext(user))).toBe(user);
  });

  it("throws UNAUTHENTICATED when there is no user", () => {
    expect(codeOf(() => requireAuth(buildContext(null)))).toBe("UNAUTHENTICATED");
  });
});

describe("requireRole", () => {
  it("returns the user when their role is in the allow-list", () => {
    const user = { id: "u1", role: "admin" };
    expect(requireRole(buildContext(user), ["admin", "member"])).toBe(user);
  });

  it("throws FORBIDDEN when the role is not allowed", () => {
    const ctx = buildContext({ id: "u1", role: "member" });
    expect(codeOf(() => requireRole(ctx, ["admin"]))).toBe("FORBIDDEN");
  });

  it("throws FORBIDDEN when the user has no role at all", () => {
    const ctx = buildContext({ id: "u1", role: null });
    expect(codeOf(() => requireRole(ctx, ["admin"]))).toBe("FORBIDDEN");
  });

  it("throws UNAUTHENTICATED (not FORBIDDEN) when unauthenticated", () => {
    // requireRole delegates to requireAuth first, so the missing-user case
    // surfaces as UNAUTHENTICATED before any role comparison.
    expect(codeOf(() => requireRole(buildContext(null), ["admin"]))).toBe(
      "UNAUTHENTICATED",
    );
  });
});

describe("requireContentReader", () => {
  it.each(["admin", "member", "worker"])("admits the approved role %s", (role) => {
    const user = { id: "u1", role };
    expect(requireContentReader(buildContext(user))).toBe(user);
  });

  it("admits the pipeline role: it reads the content it writes (#430)", () => {
    const user = { id: "u1", role: "pipeline" };
    expect(requireContentReader(buildContext(user))).toBe(user);
  });

  it.each(["pending", "agent", null])(
    "rejects role %s with FORBIDDEN / PENDING_APPROVAL",
    (role) => {
      const ctx = buildContext({ id: "u1", role });
      try {
        requireContentReader(ctx);
      } catch (e) {
        expect(e).toBeInstanceOf(GraphQLError);
        expect((e as GraphQLError).extensions).toMatchObject({
          code: "FORBIDDEN",
          subCode: "PENDING_APPROVAL",
        });
        return;
      }
      throw new Error("expected requireContentReader to throw");
    },
  );

  it("throws UNAUTHENTICATED when unauthenticated", () => {
    expect(codeOf(() => requireContentReader(buildContext(null)))).toBe("UNAUTHENTICATED");
  });
});

describe("resolveTeamMembership", () => {
  it("returns null for a global admin without hitting the DB", async () => {
    const findUnique = vi.fn();
    const prisma = { teamMembers: { findUnique } };
    const result = await resolveTeamMembership(
      prisma as never,
      "u1",
      "t1",
      "admin",
    );
    expect(result).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("returns the membership row when the user is a member", async () => {
    const membership = { teamId: "t1", userId: "u1", role: "lead" };
    const findUnique = vi.fn().mockResolvedValue(membership);
    const prisma = { teamMembers: { findUnique } };
    const result = await resolveTeamMembership(prisma as never, "u1", "t1", "member");
    expect(result).toBe(membership);
    expect(findUnique).toHaveBeenCalledWith({
      where: { teamId_userId: { teamId: "t1", userId: "u1" } },
    });
  });

  it("throws FORBIDDEN when the user is not a team member", async () => {
    const prisma = { teamMembers: { findUnique: vi.fn().mockResolvedValue(null) } };
    await expect(
      resolveTeamMembership(prisma as never, "u1", "t1", "member"),
    ).rejects.toMatchObject({ extensions: { code: "FORBIDDEN" } });
  });
});

describe("canSeeUserPii", () => {
  it("returns false for an unauthenticated caller", async () => {
    expect(await canSeeUserPii(buildContext(null), "target")).toBe(false);
  });

  it("returns true for self", async () => {
    const ctx = buildContext({ id: "me", role: "member" });
    expect(await canSeeUserPii(ctx, "me")).toBe(true);
  });

  it("returns true for a global admin", async () => {
    const ctx = buildContext({ id: "admin1", role: "admin" });
    expect(await canSeeUserPii(ctx, "someone-else")).toBe(true);
  });

  it("returns true when caller and target share an organisation", async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: "ou1" });
    const ctx = buildContext({ id: "me", role: "member" }, {
      organisationUsers: { findFirst },
    });
    expect(await canSeeUserPii(ctx, "colleague")).toBe(true);
  });

  it("returns false when caller and target share no organisation", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const ctx = buildContext({ id: "me", role: "member" }, {
      organisationUsers: { findFirst },
    });
    expect(await canSeeUserPii(ctx, "stranger")).toBe(false);
  });

  it("caches the result per request — a second call does not re-query", async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: "ou1" });
    const ctx = buildContext({ id: "me", role: "member" }, {
      organisationUsers: { findFirst },
    });
    expect(await canSeeUserPii(ctx, "colleague")).toBe(true);
    expect(await canSeeUserPii(ctx, "colleague")).toBe(true);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });
});

describe("requireNonWorker", () => {
  it.each(["admin", "member", "pending", "pipeline"])("admits role %s", (role) => {
    const user = { id: "u1", role };
    expect(requireNonWorker(buildContext(user))).toBe(user);
  });

  it("rejects the worker role with FORBIDDEN", () => {
    expect(codeOf(() => requireNonWorker(buildContext({ id: "u1", role: "worker" })))).toBe("FORBIDDEN");
  });

  it("throws UNAUTHENTICATED when unauthenticated", () => {
    expect(codeOf(() => requireNonWorker(buildContext(null)))).toBe("UNAUTHENTICATED");
  });
});

describe("isPlatformAdmin", () => {
  it.each(["admin", "pipeline"])("grants the scope bypass to %s", (role) => {
    expect(isPlatformAdmin({ role })).toBe(true);
  });

  it.each(["member", "worker", "agent", "pending", "analyst", "team_admin", ""])(
    "withholds it from %s",
    (role) => {
      expect(isPlatformAdmin({ role })).toBe(false);
    },
  );

  it.each([null, undefined])("withholds it from %s", (user) => {
    expect(isPlatformAdmin(user)).toBe(false);
  });

  it("flows through a real scope gate for the pipeline", () => {
    // resolveTeamMembership short-circuits on the predicate, so the pipeline
    // reaches any team's data without a membership row — the property that
    // lets `createSignal` accept a pipeline-minted id (clear #1846).
    return expect(
      resolveTeamMembership({} as never, "pipeline-user", "team-1", "pipeline"),
    ).resolves.toBeNull();
  });

  it("stops at the scope bypass — the pipeline is NOT admin for requireRole", () => {
    // The limit of the grant, and the reason it is a set here rather than a
    // change to requireRole: `updateUserRole` and the API-key minting in
    // devUser.resolver.ts are requireRole(["admin"]) gates, so a leaked
    // pipeline key cannot promote an account.
    expect(
      codeOf(() => requireRole(buildContext({ id: "p1", role: "pipeline" }), ["admin"])),
    ).toBe("FORBIDDEN");
  });

  it("still admits the pipeline where a gate names it explicitly", () => {
    const user = { id: "p1", role: "pipeline" };
    expect(requireRole(buildContext(user), ["admin", "pipeline"])).toBe(user);
  });
});

describe("isHumanPlatformAdmin", () => {
  // The people-management counterpart: org membership and invites, another
  // user's API key, the ground-intel hotline. These are not scope questions,
  // so the pipeline's platform-admin privileges must not reach them — and
  // pipeline-scope.test.ts only checks that no WRITE happened, so a gate that
  // let the pipeline through to a read would pass there unnoticed.
  it("admits the global admin", () => {
    expect(isHumanPlatformAdmin({ role: "admin" })).toBe(true);
  });

  it("excludes the pipeline, which isPlatformAdmin admits", () => {
    expect(isPlatformAdmin({ role: "pipeline" })).toBe(true);
    expect(isHumanPlatformAdmin({ role: "pipeline" })).toBe(false);
  });

  it.each(["member", "worker", "agent", "pending", ""])("excludes %s", (role) => {
    expect(isHumanPlatformAdmin({ role })).toBe(false);
  });

  it.each([null, undefined])("excludes %s", (user) => {
    expect(isHumanPlatformAdmin(user)).toBe(false);
  });
});

describe("requireNonWorkerContentReader", () => {
  it.each(["admin", "member"])("admits the approved role %s", (role) => {
    const user = { id: "u1", role };
    expect(requireNonWorkerContentReader(buildContext(user))).toBe(user);
  });

  it.each(["worker", "pipeline"])("rejects the service role %s, which requireContentReader admits", (role) => {
    expect(codeOf(() => requireNonWorkerContentReader(buildContext({ id: "u1", role })))).toBe("FORBIDDEN");
  });

  it("still rejects pending users as PENDING_APPROVAL", () => {
    try {
      requireNonWorkerContentReader(buildContext({ id: "u1", role: "pending" }));
    } catch (e) {
      expect((e as GraphQLError).extensions).toMatchObject({ code: "FORBIDDEN", subCode: "PENDING_APPROVAL" });
      return;
    }
    throw new Error("expected requireNonWorkerContentReader to throw");
  });
});

describe("requireTeamContentWriter", () => {
  // Every non-team path short-circuits before any prisma call — the stub
  // stays a `never` throw so we notice if the fast paths ever regress into
  // consulting the DB.
  const noPrisma = {
    teamMembers: {
      findUnique: vi.fn(() => {
        throw new Error("prisma should not be called on the global-writer path");
      }),
    },
  };

  it("admits a global admin without a teamId and without touching prisma", async () => {
    const ctx = buildContext({ id: "a1", role: "admin" }, noPrisma);
    const result = await requireTeamContentWriter(ctx);
    expect(result.via).toBe("global");
    expect(result.user.id).toBe("a1");
    expect(noPrisma.teamMembers.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a global member (even a former global analyst) with no teamId, without touching prisma", async () => {
    // `analyst` is no longer a global role and carries no global-writer bypass;
    // a former global analyst is now a plain global `member` and, with no teamId,
    // is rejected before any prisma lookup.
    const ctx = buildContext({ id: "an1", role: "member" }, noPrisma);
    await expect(requireTeamContentWriter(ctx)).rejects.toMatchObject({
      extensions: { code: "FORBIDDEN" },
    });
    expect(noPrisma.teamMembers.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a member with no teamId", async () => {
    const ctx = buildContext({ id: "v1", role: "member" }, noPrisma);
    await expect(requireTeamContentWriter(ctx)).rejects.toMatchObject({
      extensions: { code: "FORBIDDEN" },
    });
    expect(noPrisma.teamMembers.findUnique).not.toHaveBeenCalled();
  });

  it("rejects the worker role even on a team it belongs to, without a lookup", async () => {
    const findUnique = vi.fn().mockResolvedValue({ role: "team_admin" });
    const ctx = buildContext({ id: "w1", role: "worker" }, { teamMembers: { findUnique } });
    await expect(requireTeamContentWriter(ctx, "t1")).rejects.toMatchObject({
      extensions: { code: "FORBIDDEN" },
    });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("rejects UNAUTHENTICATED when nobody is logged in", async () => {
    await expect(
      requireTeamContentWriter(buildContext(null), "t1"),
    ).rejects.toMatchObject({ extensions: { code: "UNAUTHENTICATED" } });
  });

  it("admits a member who is team_admin on the supplied teamId", async () => {
    const findUnique = vi.fn().mockResolvedValue({ role: "team_admin" });
    const ctx = buildContext(
      { id: "v1", role: "member" },
      { teamMembers: { findUnique } },
    );
    const result = await requireTeamContentWriter(ctx, "t1");
    expect(result.via).toBe("team");
    expect(findUnique).toHaveBeenCalledOnce();
  });

  it("admits a member who is a team analyst on the supplied teamId", async () => {
    // A team `analyst` (the elevated team role) writes via their membership;
    // there is no longer a global-analyst bypass.
    const findUnique = vi.fn().mockResolvedValue({ role: "analyst" });
    const ctx = buildContext(
      { id: "v1", role: "member" },
      { teamMembers: { findUnique } },
    );
    const result = await requireTeamContentWriter(ctx, "t1");
    expect(result.via).toBe("team");
  });

  it("admits a member who is team_member on the supplied teamId", async () => {
    // Team membership is treated as a proxy for "acts on behalf of this
    // team" — a global member who's on a team can file content for it
    // regardless of intra-team seniority.
    const findUnique = vi.fn().mockResolvedValue({ role: "team_member" });
    const ctx = buildContext(
      { id: "v1", role: "member" },
      { teamMembers: { findUnique } },
    );
    const result = await requireTeamContentWriter(ctx, "t1");
    expect(result.via).toBe("team");
  });

  it("rejects a caller who has no membership on the supplied teamId", async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const ctx = buildContext(
      { id: "v1", role: "member" },
      { teamMembers: { findUnique } },
    );
    await expect(
      requireTeamContentWriter(ctx, "t1"),
    ).rejects.toMatchObject({ extensions: { code: "FORBIDDEN" } });
  });
});

describe("canSeeUserPrivate", () => {
  it("returns false for an unauthenticated caller", () => {
    expect(canSeeUserPrivate(buildContext(null), "target")).toBe(false);
  });

  it("returns true for self", () => {
    expect(canSeeUserPrivate(buildContext({ id: "me", role: "member" }), "me")).toBe(
      true,
    );
  });

  it("returns true for a global admin", () => {
    expect(
      canSeeUserPrivate(buildContext({ id: "a", role: "admin" }), "other"),
    ).toBe(true);
  });

  it("returns false when merely sharing an org (stricter than PII)", () => {
    // Unlike canSeeUserPii, an org-mate is NOT granted private-relation access;
    // this guard is synchronous and never consults the DB.
    expect(
      canSeeUserPrivate(buildContext({ id: "me", role: "member" }), "colleague"),
    ).toBe(false);
  });
});

describe("requireGroundInboxAccess", () => {
  /** The user holds `memberships` ({ role, teamId }); the guard's
   *  `role: { in: [...] }` filter is honoured. `sourceIds` is what the
   *  groundSources lookup returns for the matching teams. */
  function prismaWith(memberships: { role: string; teamId: string }[], sourceIds: string[]) {
    const teamMembers = {
      findMany: vi.fn(async (args: { where: { role: { in: string[] } } }) =>
        memberships.filter((m) => args.where.role.in.includes(m.role)).map(({ teamId }) => ({ teamId })),
      ),
    };
    const groundSources = { findMany: vi.fn(async () => sourceIds.map((id) => ({ id }))) };
    return { teamMembers, groundSources };
  }

  it("gives a platform admin every source, without a lookup; the source policy still applies", async () => {
    const prisma = prismaWith([], []);
    const access = await requireGroundInboxAccess(buildContext({ id: "a", role: "admin" }, prisma));
    expect(access).toMatchObject({ canTriage: false, sourceIds: null });
    expect(prisma.teamMembers.findMany).not.toHaveBeenCalled();
  });

  it.each(["emergency_response_manager", "team_admin"])(
    "gives a %s, as a triager, only the sources assigned to that team",
    async (role) => {
      const prisma = prismaWith([{ role: "team_member", teamId: "team-chad" }, { role, teamId: "team-sudan" }], ["src-sudan"]);
      const access = await requireGroundInboxAccess(buildContext({ id: "e", role: "member" }, prisma));
      expect(access).toMatchObject({ canTriage: true, sourceIds: ["src-sudan"] });
      expect(prisma.groundSources.findMany).toHaveBeenCalledWith({
        where: { teamId: { in: ["team-sudan"] } },
        select: { id: true },
      });
    },
  );

  it("admits a triager whose teams have no source yet, with nothing to see", async () => {
    const access = await requireGroundInboxAccess(
      buildContext({ id: "e", role: "member" }, prismaWith([{ role: "team_admin", teamId: "team-new" }], [])),
    );
    expect(access).toMatchObject({ canTriage: true, sourceIds: [] });
  });

  it.each([[[]], [["analyst"]], [["team_member"]], [["analyst", "team_member"]]])(
    "rejects a member with team roles %j with FORBIDDEN",
    async (roles) => {
      const memberships = (roles as string[]).map((role) => ({ role, teamId: "team-sudan" }));
      await expect(
        requireGroundInboxAccess(buildContext({ id: "m", role: "member" }, prismaWith(memberships, ["src-sudan"]))),
      ).rejects.toMatchObject({ extensions: { code: "FORBIDDEN" } });
    },
  );

  it.each(["pending", "worker", "pipeline"])(
    "rejects the %s role without a lookup, even holding a team_admin membership",
    async (role) => {
      const prisma = prismaWith([{ role: "team_admin", teamId: "team-sudan" }], ["src-sudan"]);
      await expect(requireGroundInboxAccess(buildContext({ id: "x", role }, prisma))).rejects.toMatchObject({
        extensions: { code: "FORBIDDEN" },
      });
      expect(prisma.teamMembers.findMany).not.toHaveBeenCalled();
    },
  );
});

describe("groundSourceScope / assertGroundSourceInScope", () => {
  it("filters nothing for an admin and limits a triager to their sources", () => {
    expect(groundSourceScope(null)).toEqual({});
    expect(groundSourceScope(["src-sudan"])).toEqual({ groundSourceId: { in: ["src-sudan"] } });
  });

  it("answers NOT_FOUND for an item from another team's source", () => {
    expect(() => assertGroundSourceInScope(null, "src-chad", "Ground thread not found")).not.toThrow();
    expect(() => assertGroundSourceInScope(["src-sudan"], "src-sudan", "Ground thread not found")).not.toThrow();
    expect(() => assertGroundSourceInScope(["src-sudan"], "src-chad", "Ground thread not found")).toThrow(
      expect.objectContaining({ message: "Ground thread not found", extensions: { code: "NOT_FOUND" } }),
    );
  });
});
