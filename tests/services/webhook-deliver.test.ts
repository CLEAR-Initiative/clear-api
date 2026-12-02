/**
 * `attemptDelivery` with the SSRF-safe transport. DB-free: prisma is a stub
 * that records the outcome written back to the delivery row.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../../src/generated/prisma/client.js";
import { attemptDelivery } from "../../src/services/webhook/deliver.js";

function stubPrisma(subscription: { source: string; targetUrl: string }) {
  const updates: Array<Record<string, unknown>> = [];
  const prisma = {
    webhookDelivery: {
      findUnique: async () => ({
        id: "d1",
        eventType: "alert.created",
        requestBody: { hello: "world" },
        attemptNumber: 1,
        succeededAt: null,
        responseStatus: null,
        subscription: { id: "s1", active: true, secret: "s".repeat(64), ...subscription },
      }),
      update: async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return data;
      },
    },
  } as unknown as PrismaClient;
  return { prisma, updates };
}

let server: http.Server | undefined;
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function listen(handler: http.RequestListener): Promise<number> {
  server = http.createServer(handler);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  return (server!.address() as AddressInfo).port;
}

describe("attemptDelivery", () => {
  it("refuses a team webhook whose target is an IPv4-mapped loopback", async () => {
    const { prisma, updates } = stubPrisma({
      source: "clear_alert",
      targetUrl: "https://[::ffff:127.0.0.1]/hook",
    });
    const result = await attemptDelivery(prisma, "d1");
    expect(result.status).toBe("retry_scheduled");
    expect(result.responseStatus).toBeNull();
    expect(updates.at(-1)).toMatchObject({ responseStatus: null, responseBody: null });
    expect(String(updates.at(-1)!.error)).toMatch(/not public/);
  });

  it("refuses a team webhook whose target is in CGNAT 100.64/10", async () => {
    const { prisma, updates } = stubPrisma({
      source: "clear_alert",
      targetUrl: "https://100.100.100.200/latest/meta-data",
    });
    await attemptDelivery(prisma, "d1");
    expect(String(updates.at(-1)!.error)).toMatch(/not public/);
  });

  it("records a redirect as a failure and does not follow it", async () => {
    const hits: string[] = [];
    const port = await listen((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(307, { Location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
    });
    // A platform-admin (GlitchTip) row, so the test may reach 127.0.0.1.
    const { prisma, updates } = stubPrisma({
      source: "glitchtip",
      targetUrl: `http://127.0.0.1:${port}/hook`,
    });
    const result = await attemptDelivery(prisma, "d1");
    expect(result.status).toBe("retry_scheduled");
    expect(result.responseStatus).toBe(307);
    expect(hits).toEqual(["/hook"]);
    expect(updates.at(-1)!.error).toBe("Redirect (HTTP 307) not followed");
    expect(updates.at(-1)!.succeededAt).toBeUndefined();
  });

  it("stores the status and a short snippet on success", async () => {
    const port = await listen((_req, res) => res.end("accepted " + "y".repeat(10_000)));
    const { prisma, updates } = stubPrisma({
      source: "glitchtip",
      targetUrl: `http://127.0.0.1:${port}/hook`,
    });
    const result = await attemptDelivery(prisma, "d1");
    expect(result.status).toBe("succeeded");
    const written = updates.at(-1)!;
    expect(written.responseStatus).toBe(200);
    expect(String(written.responseBody).length).toBeLessThanOrEqual(257);
  });
});
