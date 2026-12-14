/**
 * Handler tests for the Twilio hotline webhook: config guard, signature
 * gating, payload validation, the source gate's logged 200-drop, and the
 * empty-TwiML no-outbound guarantee — exactly as Twilio sees them.
 *
 * Fully hermetic: env, the Prisma client, and S3 are vi.mock()ed; media
 * bytes come from a stubbed global fetch. Requests are real form-encoded
 * POSTs against a throwaway local Express server, signed with the same
 * scheme Twilio uses.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { Server } from "node:http";

const HOTLINE_NUMBER = "+14155238886";
const WEBHOOK_URL = "https://clear.example.org/api/webhooks/twilio/whatsapp";
const AUTH_TOKEN = "test-auth-token";
/** Twilio SID shape ("SM"/"MM" + 32 hex) — services/twilio-message-delete.ts
 * refuses anything else, so the fixture has to be the real shape for the
 * transport-delete path (clear #1991) to run as it does in production. */
const MESSAGE_SID = "SM0123456789abcdef0123456789abcdef";

const { envStub, prismaStub, uploadBufferToS3Mock } = vi.hoisted(() => {
  const envStub: Record<string, string | undefined> = {};
  type ThreadCreateArgs = {
    data: { title: string; messages: { create: Record<string, unknown> } };
  };
  const createThread = async ({ data }: ThreadCreateArgs) => {
    prismaStub.__threads.push({ title: data.title, message: { ...data.messages.create } });
    return { id: "t1", messages: [{ id: "gm_1" }] };
  };
  const prismaStub = {
    __source: null as Record<string, unknown> | null,
    __threads: [] as Array<{ title: string; message: Record<string, unknown> }>,
    __transportDeleteWrites: [] as Array<Record<string, unknown>>,
    __createThread: createThread,
    groundSources: {
      findFirst: async ({ where }: { where: { transportId: string } }) =>
        prismaStub.__source && prismaStub.__source.transportId === where.transportId
          ? prismaStub.__source
          : null,
    },
    groundMessages: {
      findFirst: async ({ where }: { where: { externalId: string } }) => {
        const hit = prismaStub.__threads.find((t) => t.message.externalId === where.externalId);
        return hit ? { id: "gm_1", threadId: "t1", mediaKeys: hit.message.mediaKeys } : null;
      },
      update: async ({ data }: { data: { mediaKeys: string[] } }) => {
        const hit = prismaStub.__threads[0];
        if (hit) hit.message.mediaKeys = data.mediaKeys;
        return hit?.message;
      },
      // The transport-delete marker (clear #1991) is written with updateMany
      // so a row deleted since ingest is a no-op rather than a P2025.
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        prismaStub.__transportDeleteWrites.push({ ...data });
        return { count: 1 };
      },
    },
    groundThreads: { create: createThread },
  };
  return { envStub, prismaStub, uploadBufferToS3Mock: vi.fn() };
});

vi.mock("../../src/utils/env.js", () => ({ env: envStub }));
vi.mock("../../src/lib/prisma.js", () => ({ prisma: prismaStub }));
vi.mock("../../src/services/s3.js", () => ({ uploadBufferToS3: uploadBufferToS3Mock }));

import express from "express";
import {
  hotlineWebhookRouter,
  MAX_HOTLINE_MEDIA_BYTES,
} from "../../src/routes/hotline-webhook.js";
import { computeTwilioSignature } from "../../src/services/twilio-signature.js";
import { hotlinePseudonym } from "../../src/services/hotline-ingest.js";

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response/>';

const ACTIVE_HOTLINE = {
  id: "gs_hotline",
  kind: "hotline",
  transportId: HOTLINE_NUMBER,
  isActive: true,
};

function baseParams(extra: Record<string, string> = {}): Record<string, string> {
  return {
    MessageSid: MESSAGE_SID,
    From: "whatsapp:+249111222333",
    To: `whatsapp:${HOTLINE_NUMBER}`,
    Body: "Attack on the village this morning",
    NumMedia: "0",
    ...extra,
  };
}

describe("POST /api/webhooks/twilio/whatsapp", () => {
  let server: Server;
  let url: string;

  async function post(
    params: Record<string, string>,
    options: { sign?: boolean; signature?: string } = {},
  ) {
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
    };
    const signature =
      options.signature ??
      (options.sign === false
        ? undefined
        : computeTwilioSignature(AUTH_TOKEN, WEBHOOK_URL, params));
    if (signature) headers["x-twilio-signature"] = signature;
    return fetch(url, {
      method: "POST",
      headers,
      body: new URLSearchParams(params).toString(),
    });
  }

  beforeAll(async () => {
    const app = express();
    app.use("/api/webhooks/twilio/whatsapp", hotlineWebhookRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, resolve);
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    url = `http://127.0.0.1:${port}/api/webhooks/twilio/whatsapp`;
  });

  afterAll(() => {
    server?.close();
  });

  beforeEach(() => {
    envStub.TWILIO_ACCOUNT_SID = "ACxxx";
    envStub.TWILIO_AUTH_TOKEN = AUTH_TOKEN;
    envStub.HOTLINE_WEBHOOK_URL = WEBHOOK_URL;
    envStub.HOTLINE_PSEUDONYM_SECRET = "test-secret-at-least-16-chars";
    prismaStub.__source = { ...ACTIVE_HOTLINE };
    prismaStub.__threads.length = 0;
    prismaStub.__transportDeleteWrites.length = 0;
    uploadBufferToS3Mock.mockReset();
    uploadBufferToS3Mock.mockImplementation(async (_buf: Buffer, key: string) => key);
    prismaStub.groundThreads.create = prismaStub.__createThread;
    vi.unstubAllGlobals();
    // Default for every test: local requests pass through, the transport
    // delete is answered 204, any other outbound call throws. Without this a
    // text-only message would send a real DELETE to api.twilio.com.
    stubFetch({});
  });

  /** True for the transport-delete call (clear #1991): DELETE on a Message
   * resource. Answered 204 by default so no test reaches the real API. */
  function isTransportDelete(input: RequestInfo | URL, init?: RequestInit): boolean {
    return (
      init?.method === "DELETE" &&
      /api\.twilio\.com\/2010-04-01\/Accounts\/[^/]+\/Messages\/[^/]+\.json$/.test(String(input))
    );
  }

  /** Stub the global fetch. The test's own requests to the local server go to
   * the real implementation; the transport delete is answered 204 unless the
   * test says otherwise; `handler` serves media; anything else THROWS, so an
   * unexpected outbound call fails the test instead of leaving the process. */
  function stubFetch(options: {
    media?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    transportDelete?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  }) {
    const realFetch = globalThis.fetch;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("http://127.0.0.1")) return realFetch(input, init);
      if (isTransportDelete(input, init)) {
        return options.transportDelete
          ? options.transportDelete(input, init)
          : new Response(null, { status: 204 });
      }
      if (options.media) return options.media(input, init);
      throw new Error(`unexpected outbound fetch in test: ${String(input)}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  /** Back-compat shim for the media tests written before the delete existed. */
  function stubMediaFetch(
    handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  ) {
    return stubFetch({ media: handler });
  }

  const VOICE_PARAMS = {
    Body: "",
    NumMedia: "1",
    MediaUrl0: `https://api.twilio.com/2010-04-01/Accounts/AC/Messages/${MESSAGE_SID}/Media/ME1`,
    MediaContentType0: "audio/ogg",
  };

  it("503s (loudly) when the hotline env is not configured", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    envStub.HOTLINE_PSEUDONYM_SECRET = undefined;

    const res = await post(baseParams());
    expect(res.status).toBe(503);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("not configured"));
    errorSpy.mockRestore();
  });

  it("403s a missing signature", async () => {
    const res = await post(baseParams(), { sign: false });
    expect(res.status).toBe(403);
    expect(prismaStub.__threads).toHaveLength(0);
  });

  it("403s (not 500s) an unsigned non-form POST, e.g. JSON from a scanner", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ MessageSid: "SM001" }),
    });
    expect(res.status).toBe(403);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(prismaStub.__threads).toHaveLength(0);
    errorSpy.mockRestore();
  });

  it("403s an unsigned empty-body POST", async () => {
    const res = await fetch(url, { method: "POST" });
    expect(res.status).toBe(403);
  });

  it("403s a signature over a tampered body", async () => {
    const params = baseParams();
    const signature = computeTwilioSignature(AUTH_TOKEN, WEBHOOK_URL, params);
    const res = await post({ ...params, Body: "tampered" }, { signature });
    expect(res.status).toBe(403);
  });

  it("400s a payload missing MessageSid", async () => {
    const params = baseParams();
    delete params.MessageSid;
    const res = await post(params);
    expect(res.status).toBe(400);
  });

  it("drops a message to an unregistered number with a 200, empty TwiML, and a logged reason", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaStub.__source = null;

    const res = await post(baseParams());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(EMPTY_TWIML);
    expect(prismaStub.__threads).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(`gate rejected message ${MESSAGE_SID}`),
    );
    warnSpy.mockRestore();
  });

  it("ingests a text submission: empty TwiML back, anonymized row", async () => {
    const res = await post(baseParams());

    expect(res.status).toBe(200);
    // NO OUTBOUND: the response must be the empty <Response/> — a
    // <Message> element here would text the reporter back.
    expect(await res.text()).toBe(EMPTY_TWIML);
    expect(res.headers.get("content-type")).toContain("text/xml");

    expect(prismaStub.__threads).toHaveLength(1);
    const message = prismaStub.__threads[0].message;
    expect(message.senderName).toBeNull();
    expect(message.senderRef).toBe(
      hotlinePseudonym("test-secret-at-least-16-chars", HOTLINE_NUMBER, "whatsapp:+249111222333"),
    );
    expect(JSON.stringify(message)).not.toContain("+249111222333");
  });

  it("is idempotent on a Twilio retry of the same MessageSid", async () => {
    expect((await post(baseParams())).status).toBe(200);
    expect((await post(baseParams())).status).toBe(200);

    expect(prismaStub.__threads).toHaveLength(1);
  });

  it("fetches voice media with Twilio auth and stores it", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    const fetchMock = stubMediaFetch(async () => new Response(bytes, { status: 200 }));

    const params = baseParams(VOICE_PARAMS);
    const res = await post(params);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(EMPTY_TWIML);

    // Twilio media fetch carried basic auth.
    const mediaCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("api.twilio.com"),
    );
    expect(mediaCall).toBeDefined();
    expect((mediaCall?.[1]?.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
    // Bounded: the fetch carries an abort signal (per-attachment timeout).
    expect(mediaCall?.[1]?.signal).toBeInstanceOf(AbortSignal);

    // Stored under the ground content-hash scheme with the audio extension.
    expect(uploadBufferToS3Mock).toHaveBeenCalledTimes(1);
    const [, key, contentType] = uploadBufferToS3Mock.mock.calls[0];
    expect(key).toMatch(/^ground\/gs_hotline\/[0-9a-f]{64}\.ogg$/);
    expect(contentType).toBe("audio/ogg");

    expect(prismaStub.__threads[0].message.mediaKeys).toEqual([key]);
  });

  it("500s when a media fetch aborts, but the message row is already persisted", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    stubMediaFetch(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });

    const res = await post(baseParams(VOICE_PARAMS));
    expect(res.status).toBe(500);
    // Persist-before-media: the report survives even if Twilio never retries.
    expect(prismaStub.__threads).toHaveLength(1);
    expect(prismaStub.__threads[0].message.mediaKeys).toEqual([]);
    expect(uploadBufferToS3Mock).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("backfills media on the retry after a media failure", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let attempt = 0;
    stubMediaFetch(async () => {
      attempt += 1;
      if (attempt === 1) throw new TypeError("fetch failed");
      return new Response(new Uint8Array([9, 9, 9]).buffer, { status: 200 });
    });

    expect((await post(baseParams(VOICE_PARAMS))).status).toBe(500);
    const retry = await post(baseParams(VOICE_PARAMS));
    expect(retry.status).toBe(200);
    expect(await retry.text()).toBe(EMPTY_TWIML);

    expect(prismaStub.__threads).toHaveLength(1);
    expect(prismaStub.__threads[0].message.mediaKeys).toHaveLength(1);
    errorSpy.mockRestore();
  });

  it("rejects media whose declared size exceeds the cap without buffering it", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    stubMediaFetch(
      async () =>
        new Response(new Uint8Array([1]).buffer, {
          status: 200,
          headers: { "content-length": String(MAX_HOTLINE_MEDIA_BYTES + 1) },
        }),
    );

    const res = await post(baseParams(VOICE_PARAMS));
    expect(res.status).toBe(500);
    expect(uploadBufferToS3Mock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "[hotline-webhook] Failed:",
      expect.objectContaining({ message: expect.stringContaining("too large") }),
    );
    errorSpy.mockRestore();
  });

  it("500s when persistence fails (Twilio retries only with the 5xx override configured)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    prismaStub.groundThreads.create = async () => {
      throw new Error("db down");
    };
    const res = await post(baseParams());
    expect(res.status).toBe(500);
    expect(prismaStub.__threads).toHaveLength(0);
    errorSpy.mockRestore();
  });

  // ── Transport deletion (clear #1991) ───────────────────────────────────

  it("deletes Twilio's copy once the message is stored, and marks the row", async () => {
    const fetchMock = stubFetch({});

    const res = await post(baseParams());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(EMPTY_TWIML);

    const deleteCall = fetchMock.mock.calls.find(([input, init]) =>
      isTransportDelete(input, init),
    );
    expect(deleteCall).toBeDefined();
    expect(String(deleteCall?.[0])).toContain(`/Messages/${MESSAGE_SID}.json`);
    expect((deleteCall?.[1]?.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
    expect(prismaStub.__transportDeleteWrites).toEqual([
      { transportDeletedAt: expect.any(Date), transportDeleteError: null },
    ]);
  });

  it("deletes only after the row exists — a failed persist sends no delete", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = stubFetch({});
    prismaStub.groundThreads.create = async () => {
      throw new Error("db down");
    };

    const res = await post(baseParams());
    expect(res.status).toBe(500);
    expect(fetchMock.mock.calls.some(([input, init]) => isTransportDelete(input, init))).toBe(false);
    errorSpy.mockRestore();
  });

  it("still answers 200 when the delete fails, and records it for the sweeper", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    stubFetch({ transportDelete: async () => new Response(null, { status: 500 }) });

    const res = await post(baseParams());
    // The report is stored; a 5xx here would ask Twilio to redeliver it.
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(EMPTY_TWIML);
    expect(prismaStub.__threads).toHaveLength(1);

    expect(prismaStub.__transportDeleteWrites).toHaveLength(1);
    const write = prismaStub.__transportDeleteWrites[0]!;
    expect(write.transportDeleteError).toContain("HTTP 500");
    expect(write).not.toHaveProperty("transportDeletedAt");
    errorSpy.mockRestore();
  });

  it("deletes on a replayed delivery too — a redelivery proves Twilio still holds a copy", async () => {
    const fetchMock = stubFetch({});
    await post(baseParams());
    const firstDeletes = fetchMock.mock.calls.filter(([i, n]) => isTransportDelete(i, n)).length;

    const res = await post(baseParams());
    expect(res.status).toBe(200);
    // One row, two deletes: the second message was already stored.
    expect(prismaStub.__threads).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([i, n]) => isTransportDelete(i, n)).length).toBe(
      firstDeletes + 1,
    );
  });
});
