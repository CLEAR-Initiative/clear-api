/**
 * Auth gate for the two map-layer REST routes, /api/logie/blockages and
 * /api/usgs/earthquakes: a signed-out caller gets 401, a pending account gets
 * 403 before any database read, and an approved caller still gets the layer.
 *
 * Hermetic: `resolveRequestAuth` and the Prisma client are vi.mock()ed.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { Server } from "node:http";

const { resolveRequestAuthMock, findFirstMock, findManyMock } = vi.hoisted(() => ({
  resolveRequestAuthMock: vi.fn(),
  findFirstMock: vi.fn(),
  findManyMock: vi.fn(),
}));

vi.mock("../../src/utils/request-auth.js", () => ({
  resolveRequestAuth: resolveRequestAuthMock,
}));

vi.mock("../../src/lib/prisma.js", () => ({
  prisma: {
    locations: { findFirst: findFirstMock },
    locationMetadata: { findMany: findManyMock },
  },
}));

import express from "express";
import { logieRouter } from "../../src/routes/logie.js";
import { usgsRouter } from "../../src/routes/usgs.js";

function signedInAs(role: string | null) {
  resolveRequestAuthMock.mockResolvedValue({
    user: { id: "u1", role },
    session: null,
    authMethod: "session",
  });
}

const ROUTES = [
  { name: "LogIE blockages", path: "/api/logie/blockages?iso3=SDN" },
  { name: "USGS earthquakes", path: "/api/usgs/earthquakes?iso3=SDN" },
];

describe("map-layer routes: approval gate", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    app.use("/api/logie", logieRouter);
    app.use("/api/usgs", usgsRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, resolve);
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resolveRequestAuthMock.mockReset();
    findFirstMock.mockReset();
    findManyMock.mockReset();
    findFirstMock.mockResolvedValue({ id: "loc_sdn" });
    findManyMock.mockResolvedValue([]);
  });

  for (const route of ROUTES) {
    describe(route.name, () => {
      it("refuses a signed-out caller with 401", async () => {
        resolveRequestAuthMock.mockResolvedValue({ user: null, session: null, authMethod: null });
        const res = await fetch(base + route.path);
        expect(res.status).toBe(401);
        expect(findFirstMock).not.toHaveBeenCalled();
        expect(findManyMock).not.toHaveBeenCalled();
      });

      it("refuses a pending account with 403 before reading any data", async () => {
        signedInAs("pending");
        const res = await fetch(base + route.path);
        expect(res.status).toBe(403);
        expect(findFirstMock).not.toHaveBeenCalled();
        expect(findManyMock).not.toHaveBeenCalled();
      });

      it("refuses an account with no role with 403", async () => {
        signedInAs(null);
        const res = await fetch(base + route.path);
        expect(res.status).toBe(403);
        expect(findManyMock).not.toHaveBeenCalled();
      });

      for (const role of ["admin", "member", "worker", "pipeline"]) {
        it(`serves the layer to an approved ${role}`, async () => {
          signedInAs(role);
          const res = await fetch(base + route.path);
          expect(res.status).toBe(200);
          expect(findManyMock).toHaveBeenCalledOnce();
          const body = (await res.json()) as { type?: string };
          expect(body.type).toBe("FeatureCollection");
        });
      }
    });
  }
});
