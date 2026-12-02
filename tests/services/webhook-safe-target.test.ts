/**
 * SSRF protection for team-configured (`clear_alert`) webhooks.
 *
 * Covers each bypass of the old save-time-only filter:
 *   - IPv4-mapped IPv6 (`::ffff:127.0.0.1`) and other IPv6 spellings
 *   - CGNAT 100.64.0.0/10 and the other reserved IPv4 ranges
 *   - a redirect from a public endpoint to a private one
 *   - a DNS answer that changes between the check and the connect (rebinding)
 * plus the stored response snippet. DB-free: no prisma, and the real-socket
 * tests only talk to a server on 127.0.0.1.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertPublicTargetUrl } from "../../src/resolvers/webhook.resolver.js";
import {
  BlockedTargetError,
  RESPONSE_SNIPPET_MAX,
  isBlockedAddress,
  resolvePublicAddresses,
  safePost,
  sanitizeSnippet,
  type LookupFn,
  type PinnedRequestOptions,
  type RequestFn,
} from "../../src/services/webhook/safe-target.js";

const PUBLIC_V4 = "93.184.215.14";

describe("isBlockedAddress", () => {
  it.each([
    // IPv4-mapped IPv6, dotted and hex forms
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "[::ffff:192.168.1.1]",
    "0:0:0:0:0:ffff:100.64.0.1",
    // CGNAT 100.64.0.0/10, both ends
    "100.64.0.0",
    "100.64.0.1",
    "100.127.255.255",
    // other reserved IPv4
    "0.0.0.0",
    "0.1.2.3",
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.1",
    "169.254.169.254",
    "192.0.0.8",
    "192.0.2.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.7",
    "203.0.113.9",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    // IPv6 forms that are not public or that embed IPv4
    "::",
    "::1",
    "::127.0.0.1", // deprecated IPv4-compatible
    "64:ff9b::7f00:1", // NAT64
    "2002:7f00:1::1", // 6to4
    "2001::1", // Teredo
    "2001:db8::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%en0",
    "fec0::1",
    "ff02::1",
    // not an IP at all
    "example.com",
  ])("blocks %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each([
    "8.8.8.8",
    "1.1.1.1",
    PUBLIC_V4,
    "100.63.255.255", // just below CGNAT
    "100.128.0.0", // just above CGNAT
    "172.32.0.1",
    "::ffff:8.8.8.8",
    "2606:4700:4700::1111",
    "2a00:1450:4009:81f::200e",
  ])("allows %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});

describe("assertPublicTargetUrl (save-time check)", () => {
  it.each([
    "https://[::ffff:127.0.0.1]/hook",
    "https://[::ffff:a9fe:a9fe]/latest/meta-data",
    "https://[::1]/",
    "https://100.64.0.1/hook",
    "https://100.100.100.200/", // Alibaba Cloud metadata, inside CGNAT
    "https://2130706433/", // 127.0.0.1 as one decimal number
    "https://0x7f.1/", // 127.0.0.1 in hex shorthand
    "https://169.254.169.254/",
    "https://foo.localhost/",
    "https://user:pass@hooks.example.com/",
  ])("rejects %s", (url) => {
    expect(() => assertPublicTargetUrl(url)).toThrow();
  });

  it("accepts a public https hostname", () => {
    expect(() => assertPublicTargetUrl("https://hooks.example.com/clear")).not.toThrow();
  });

  it("rejects http", () => {
    expect(() => assertPublicTargetUrl("http://hooks.example.com/")).toThrow(/https/);
  });
});

describe("resolvePublicAddresses", () => {
  const answers = (...ips: string[]): LookupFn => async () =>
    ips.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }) as const);

  it("blocks a hostname that resolves to an IPv4-mapped IPv6 loopback", async () => {
    await expect(
      resolvePublicAddresses("evil.example", answers("::ffff:127.0.0.1")),
    ).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it("blocks a hostname that resolves into CGNAT", async () => {
    await expect(
      resolvePublicAddresses("evil.example", answers("100.64.12.34")),
    ).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it("blocks when ANY answer is private, even if the first is public", async () => {
    await expect(
      resolvePublicAddresses("evil.example", answers(PUBLIC_V4, "10.0.0.5")),
    ).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it("does not name the internal address in the error", async () => {
    await expect(
      resolvePublicAddresses("evil.example", answers("10.20.30.40")),
    ).rejects.not.toThrow(/10\.20\.30\.40/);
  });

  it("returns every answer, IPv4 first, when all are public", async () => {
    await expect(
      resolvePublicAddresses("ok.example", answers("2606:4700:4700::1111", PUBLIC_V4)),
    ).resolves.toEqual([
      { address: PUBLIC_V4, family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
  });
});

/** A RequestFn stub: records each call and answers with `status` / `body`. */
function stubRequest(status: number, body = "", headers: Record<string, string> = {}) {
  const calls: PinnedRequestOptions[] = [];
  const request: RequestFn = (_protocol, options, onResponse) => {
    calls.push(options);
    const req = new EventEmitter() as EventEmitter & {
      end: (b: string) => void;
      destroy: (e?: Error) => void;
    };
    req.end = () => {
      const res = Object.assign(new PassThrough(), { statusCode: status, headers });
      onResponse(res as unknown as http.IncomingMessage);
      res.end(body);
    };
    req.destroy = (e?: Error) => {
      if (e) req.emit("error", e);
    };
    return req as unknown as http.ClientRequest;
  };
  return { request, calls };
}

describe("safePost — DNS rebinding", () => {
  it("resolves once and connects to the checked IP, not the hostname", async () => {
    // First answer public, every later answer private: a rebinding resolver.
    let n = 0;
    const lookup = vi.fn<LookupFn>(async () => {
      n += 1;
      return [{ address: n === 1 ? PUBLIC_V4 : "127.0.0.1", family: 4 }];
    });
    const { request, calls } = stubRequest(200, "ok");

    const res = await safePost({
      url: "https://hooks.example.com/clear?x=1",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      timeoutMs: 1000,
      lookup,
      request,
    });

    expect(res.status).toBe(200);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    // The socket goes to the checked address; nothing re-resolves the name.
    expect(calls[0]!.host).toBe(PUBLIC_V4);
    expect(calls[0]!.port).toBe(443);
    expect(calls[0]!.path).toBe("/clear?x=1");
    // The name still goes in SNI (and so the certificate check) and Host.
    expect(calls[0]!.servername).toBe("hooks.example.com");
    expect(calls[0]!.headers.Host).toBe("hooks.example.com");
  });

  it("never connects when the answer is private", async () => {
    const { request, calls } = stubRequest(200);
    await expect(
      safePost({
        url: "https://rebind.example/",
        headers: {},
        body: "{}",
        timeoutMs: 1000,
        lookup: async () => [{ address: "169.254.169.254", family: 4 }],
        request,
      }),
    ).rejects.toBeInstanceOf(BlockedTargetError);
    expect(calls).toHaveLength(0);
  });

  it("blocks an IPv4-mapped IPv6 literal without a lookup", async () => {
    const lookup = vi.fn<LookupFn>();
    const { request, calls } = stubRequest(200);
    await expect(
      safePost({ url: "https://[::ffff:7f00:1]/", headers: {}, body: "", timeoutMs: 1000, lookup, request }),
    ).rejects.toBeInstanceOf(BlockedTargetError);
    expect(lookup).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });
});

describe("safePost — redirects", () => {
  it("does not follow a redirect to a private IP", async () => {
    const { request, calls } = stubRequest(302, "", {
      location: "http://169.254.169.254/latest/meta-data/",
    });
    const res = await safePost({
      url: "https://hooks.example.com/",
      headers: {},
      body: "{}",
      timeoutMs: 1000,
      lookup: async () => [{ address: PUBLIC_V4, family: 4 }],
      request,
    });
    expect(res.status).toBe(302);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.host).toBe(PUBLIC_V4);
  });
});

describe("safePost — over a real socket", () => {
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

  it("does not follow a 302, even to the same server", async () => {
    const hits: string[] = [];
    const port = await listen((req, res) => {
      hits.push(req.url ?? "");
      if (req.url === "/start") {
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/internal` });
        res.end();
      } else {
        res.end("secret");
      }
    });
    const res = await safePost({
      url: `http://127.0.0.1:${port}/start`,
      headers: {},
      body: "{}",
      timeoutMs: 2000,
      allowPrivate: true, // only so the test can reach 127.0.0.1
    });
    expect(res.status).toBe(302);
    expect(hits).toEqual(["/start"]);
  });

  it("connects to the pinned IP and sends the original Host", async () => {
    let seenHost: string | undefined;
    const port = await listen((req, res) => {
      seenHost = req.headers.host;
      res.end("ok");
    });
    const res = await safePost({
      url: `http://hook.example.test:${port}/x`,
      headers: {},
      body: "{}",
      timeoutMs: 2000,
      allowPrivate: true,
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    expect(res.status).toBe(200);
    expect(seenHost).toBe(`hook.example.test:${port}`);
  });

  it("keeps only a short, sanitised snippet of a large body", async () => {
    const port = await listen((_req, res) => {
      res.writeHead(500, { "Content-Type": "text/html" });
      res.end("<h1>Internal\u0000\u001b[31m</h1>\r\n\t" + "x".repeat(100_000));
    });
    const res = await safePost({
      url: `http://127.0.0.1:${port}/`,
      headers: {},
      body: "{}",
      timeoutMs: 2000,
      allowPrivate: true,
    });
    expect(res.status).toBe(500);
    expect(res.snippet!.length).toBeLessThanOrEqual(RESPONSE_SNIPPET_MAX + 1);
    // No control characters survive (NUL, ESC, CR, LF, TAB, DEL).
    expect([...res.snippet!].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)).toBe(false);
    expect(res.snippet!.startsWith("<h1>Internal")).toBe(true);
  });
});

/**
 * A RequestFn stub scripted per call: "refuse" errors with ECONNREFUSED,
 * "hang" never answers, a number answers with that status.
 */
function scriptedRequest(
  script: Array<"refuse" | "hang" | number | { status: number; bodyDelayMs: number }>,
) {
  const calls: PinnedRequestOptions[] = [];
  const request: RequestFn = (_protocol, options, onResponse) => {
    const step = script[calls.length] ?? 200;
    calls.push(options);
    const req = new EventEmitter() as EventEmitter & {
      end: (b: string) => void;
      destroy: (e?: Error) => void;
    };
    req.destroy = (e?: Error) => {
      if (e) req.emit("error", e);
    };
    req.end = () => {
      if (step === "hang") return;
      if (step === "refuse") {
        const e = Object.assign(new Error(`connect ECONNREFUSED ${options.host}:443`), {
          code: "ECONNREFUSED",
        });
        setImmediate(() => req.emit("error", e));
        return;
      }
      const status = typeof step === "number" ? step : step.status;
      const res = Object.assign(new PassThrough(), { statusCode: status, headers: {} });
      // Headers now; the body (if delayed) later.
      onResponse(res as unknown as http.IncomingMessage);
      if (typeof step === "number") res.end("");
      else setTimeout(() => res.end("done"), step.bodyDelayMs);
    };
    return req as unknown as http.ClientRequest;
  };
  return { request, calls };
}

describe("safePost — deadline and address fallback", () => {
  const two: LookupFn = async () => [
    { address: "2606:4700:4700::1111", family: 6 },
    { address: PUBLIC_V4, family: 4 },
    { address: "8.8.8.8", family: 4 },
  ];

  it("counts a slow DNS lookup against the timeout", async () => {
    const { request, calls } = scriptedRequest([200]);
    const started = Date.now();
    await expect(
      safePost({
        url: "https://slow-dns.example/",
        headers: {},
        body: "{}",
        timeoutMs: 100,
        lookup: () => new Promise(() => {}),
        request,
      }),
    ).rejects.toThrow(/DNS lookup timed out/);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(calls).toHaveLength(0);
  });

  it("tries IPv4 first, then the next checked address when one refuses", async () => {
    const { request, calls } = scriptedRequest(["refuse", 200]);
    const res = await safePost({ url: "https://multi.example/", headers: {}, body: "{}", timeoutMs: 1000, lookup: two, request });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.host)).toEqual([PUBLIC_V4, "8.8.8.8"]);
  });

  it("moves on from an address that never answers within its share of the time", async () => {
    const { request, calls } = scriptedRequest(["hang", 200]);
    const res = await safePost({ url: "https://multi.example/", headers: {}, body: "{}", timeoutMs: 300, lookup: two, request });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it("lets a slow body use the whole remaining deadline once headers arrive", async () => {
    // Three addresses and 300ms: the first gets a 100ms share for headers.
    // Headers come at once, the body at 200ms: past the share, inside the deadline.
    const { request, calls } = scriptedRequest([{ status: 200, bodyDelayMs: 200 }]);
    const res = await safePost({ url: "https://multi.example/", headers: {}, body: "{}", timeoutMs: 300, lookup: two, request });
    expect(res).toEqual({ status: 200, snippet: "done" });
    expect(calls).toHaveLength(1);
  });

  it("still fails a body that outlasts the overall deadline", async () => {
    const { request } = scriptedRequest([{ status: 200, bodyDelayMs: 1000 }]);
    await expect(
      safePost({ url: "https://multi.example/", headers: {}, body: "{}", timeoutMs: 150, lookup: two, request }),
    ).rejects.toThrow(/timed out/);
  });

  it("does not try another address once one has responded", async () => {
    const { request, calls } = scriptedRequest([500, 200]);
    const res = await safePost({ url: "https://multi.example/", headers: {}, body: "{}", timeoutMs: 1000, lookup: two, request });
    expect(res.status).toBe(500);
    expect(calls).toHaveLength(1);
  });

  it("never falls back to an address it did not check", async () => {
    // The answer set is checked as a whole before any connection: one bad
    // answer blocks the delivery, so the fallback cannot reach it.
    const { request, calls } = scriptedRequest(["refuse", 200]);
    await expect(
      safePost({
        url: "https://mixed.example/",
        headers: {},
        body: "{}",
        timeoutMs: 1000,
        lookup: async () => [
          { address: PUBLIC_V4, family: 4 },
          { address: "10.0.0.1", family: 4 },
        ],
        request,
      }),
    ).rejects.toBeInstanceOf(BlockedTargetError);
    expect(calls).toHaveLength(0);
  });
});

describe("sanitizeSnippet", () => {
  it("passes null through", () => {
    expect(sanitizeSnippet(null)).toBeNull();
  });

  it("caps an old 8 KB stored body", () => {
    const out = sanitizeSnippet("a".repeat(8192) + "…[truncated]");
    expect(out!.length).toBe(RESPONSE_SNIPPET_MAX + 1);
  });

  it("removes bidi controls that could disguise the text", () => {
    expect(sanitizeSnippet("ok\u202Egnp.exe")).toBe("ok gnp.exe");
  });
});
