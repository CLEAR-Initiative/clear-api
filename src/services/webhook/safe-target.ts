/**
 * SSRF-safe outbound POST for webhook delivery.
 *
 * Team admins configure `clear_alert` webhook URLs. They are less trusted than
 * platform admins, so a delivery must never reach the server's own network:
 * loopback, private ranges, link-local (the cloud metadata endpoint), CGNAT,
 * or any other reserved range.
 *
 * Checking the URL once, at save time, is not enough:
 *   - DNS rebinding: a hostname can answer with a public IP when it is checked
 *     and a private IP when it is fetched. So we resolve ONCE, check EVERY
 *     address, and open the socket to the checked IP. The original hostname
 *     still goes in the Host header and in TLS SNI, and the certificate is
 *     still verified against it.
 *   - Redirects: a public endpoint can answer 302 to a private one. Node's
 *     http/https client does not follow redirects, so a 3xx is just a failed
 *     delivery.
 *   - Alternative spellings: IPv4-mapped IPv6 (`::ffff:127.0.0.1`), NAT64,
 *     6to4 and the other IPv6 forms that embed an IPv4 address.
 *
 * We store only the status and a short, sanitised snippet of the response
 * body. A full body would let a team admin read internal pages through us.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

/** Longest response snippet we store and show. */
export const RESPONSE_SNIPPET_MAX = 256;

/** Most response bytes we read before we drop the connection. */
const RESPONSE_READ_MAX_BYTES = 4096;

/** Thrown when a target resolves to an address we do not deliver to. */
export class BlockedTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedTargetError";
  }
}

// ── Address classification ──────────────────────────────────────────────────

/** IPv4 ranges that are not public unicast. [network, prefix length]. */
const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // RFC 1918 private
  ["100.64.0.0", 10], // RFC 6598 CGNAT / shared address space
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. 169.254.169.254 cloud metadata
  ["172.16.0.0", 12], // RFC 1918 private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.31.196.0", 24], // AS112
  ["192.52.193.0", 24], // AMT
  ["192.88.99.0", 24], // 6to4 relay anycast (deprecated)
  ["192.168.0.0", 16], // RFC 1918 private
  ["192.175.48.0", 24], // AS112 direct delegation
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, incl. 255.255.255.255 broadcast
];

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

function v4InRange(ip: number, network: string, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ip & mask) >>> 0 === (v4ToInt(network) & mask) >>> 0;
}

function isBlockedV4(ip: string): boolean {
  const n = v4ToInt(ip);
  return BLOCKED_V4.some(([net, prefix]) => v4InRange(n, net, prefix));
}

/** Expand a valid IPv6 literal (no zone id) into eight 16-bit groups. */
function v6ToGroups(ip: string): number[] {
  let text = ip;
  // A dotted IPv4 tail (`::ffff:1.2.3.4`) becomes two hex groups.
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const n = v4ToInt(tail[1]!);
    text = text.slice(0, -tail[1]!.length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, rest] = text.split("::") as [string, string | undefined];
  const parse = (s: string) => (s === "" ? [] : s.split(":").map((g) => parseInt(g, 16)));
  const left = parse(head);
  if (rest === undefined) return left;
  const right = parse(rest);
  return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
}

function groupsToV4(hi: number, lo: number): string {
  return [hi >>> 8, hi & 0xff, lo >>> 8, lo & 0xff].join(".");
}

function isBlockedV6(ip: string): boolean {
  const g = v6ToGroups(ip);
  // IPv4-mapped ::ffff:0:0/96 — judge the embedded IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return isBlockedV4(groupsToV4(g[6]!, g[7]!));
  }
  // Only global unicast 2000::/3 is public. That excludes ::, ::1, the
  // deprecated IPv4-compatible ::/96, NAT64 64:ff9b::/96, discard 100::/64,
  // unique-local fc00::/7, link-local fe80::/10, site-local fec0::/10 and
  // multicast ff00::/8 in one rule.
  if ((g[0]! & 0xe000) !== 0x2000) return true;
  // Reserved blocks inside 2000::/3.
  if (g[0] === 0x2001 && g[1]! < 0x0200) return true; // 2001::/23 IETF (incl. Teredo 2001::/32)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g[0] === 0x2002) return true; // 2002::/16 6to4 — embeds an IPv4 address
  if ((g[0]! & 0xfff0) === 0x3ff0) return true; // 3fff::/20 documentation
  return false;
}

/**
 * True when `address` (an IP literal, IPv6 with or without brackets) is not a
 * public unicast address. Anything that is not a valid IP literal counts as
 * blocked: the caller resolves hostnames first.
 */
export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[/, "").replace(/\]$/, "");
  // A zone id (`fe80::1%eth0`) only makes sense on a local link.
  if (ip.includes("%")) return true;
  switch (isIP(ip)) {
    case 4:
      return isBlockedV4(ip);
    case 6:
      return isBlockedV6(ip.toLowerCase());
    default:
      return true;
  }
}

/** Hostnames that name this machine without needing DNS. */
export function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return h === "localhost" || h.endsWith(".localhost");
}

// ── Resolution ──────────────────────────────────────────────────────────────

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type LookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

const systemLookup: LookupFn = async (hostname) => {
  const answers = await dnsLookup(hostname, { all: true, verbatim: true });
  return answers.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
};

/**
 * Order checked addresses IPv4 first, keeping DNS order within a family. Many
 * hosts have no working IPv6 route, and an unroutable address costs a whole
 * connect timeout before the fallback in safePost moves on.
 */
function ipv4First(answers: ResolvedAddress[]): ResolvedAddress[] {
  return [...answers.filter((a) => a.family === 4), ...answers.filter((a) => a.family === 6)];
}

/**
 * Resolve `hostname` once and return the addresses safePost may connect to,
 * best first. Throws BlockedTargetError if ANY answer is non-public: a mixed
 * answer is a rebinding attempt, and we do not get to choose which address the
 * attacker's resolver hands out next.
 *
 * The error message does not name the address, so a team admin cannot use it
 * to map internal DNS.
 */
export async function resolvePublicAddresses(
  hostname: string,
  lookup: LookupFn = systemLookup,
): Promise<ResolvedAddress[]> {
  const bare = hostname.replace(/^\[/, "").replace(/\]$/, "");
  const literal = isIP(bare);
  if (literal) {
    if (isBlockedAddress(bare)) {
      throw new BlockedTargetError("Target address is not public");
    }
    return [{ address: bare, family: literal === 6 ? 6 : 4 }];
  }
  if (isLocalHostname(bare)) {
    throw new BlockedTargetError("Target address is not public");
  }
  const answers = await lookup(bare);
  if (answers.length === 0) {
    throw new Error("Target hostname did not resolve");
  }
  if (answers.some((a) => isBlockedAddress(a.address))) {
    throw new BlockedTargetError("Target hostname resolves to a non-public address");
  }
  return ipv4First(answers);
}

/** Resolve once with no address rule — for trusted, platform-admin targets. */
async function resolveAnyAddresses(
  hostname: string,
  lookup: LookupFn,
): Promise<ResolvedAddress[]> {
  const literal = isIP(hostname);
  if (literal) return [{ address: hostname, family: literal === 6 ? 6 : 4 }];
  const answers = await lookup(hostname);
  if (answers.length === 0) throw new Error("Target hostname did not resolve");
  return ipv4First(answers);
}

// ── Response snippet ────────────────────────────────────────────────────────

/**
 * C0/C1 controls, DEL, zero-width and bidi marks, and the BOM: nothing a
 * reader needs, and some of them can disguise what a snippet says. Built from
 * code-point ranges so the source holds no invisible characters.
 */
const INVISIBLE_CHARS = new RegExp(
  `[${[
    [0x00, 0x1f],
    [0x7f, 0x9f],
    [0x200b, 0x200f],
    [0x202a, 0x202e],
    [0x2066, 0x2069],
    [0xfeff, 0xfeff],
  ]
    .map(([from, to]) => `${String.fromCharCode(from!)}-${String.fromCharCode(to!)}`)
    .join("")}]`,
  "gu",
);

/**
 * Reduce a response body to a short, printable snippet: control characters
 * removed, whitespace collapsed, capped at RESPONSE_SNIPPET_MAX characters.
 */
export function sanitizeSnippet(text: string | null | undefined): string | null {
  if (text == null) return null;
  const clean = text
    .replace(INVISIBLE_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= RESPONSE_SNIPPET_MAX) return clean;
  return clean.slice(0, RESPONSE_SNIPPET_MAX) + "…";
}

// ── Pinned POST ─────────────────────────────────────────────────────────────

export interface PinnedRequestOptions {
  /** IP the socket connects to. */
  host: string;
  port: number;
  path: string;
  method: "POST";
  /** Original hostname, for TLS SNI and certificate checks. Unset for IP-literal URLs. */
  servername?: string;
  headers: Record<string, string>;
}

/** The subset of http.request / https.request we use, so tests can stub it. */
export type RequestFn = (
  protocol: "http:" | "https:",
  options: PinnedRequestOptions,
  onResponse: (res: http.IncomingMessage) => void,
) => http.ClientRequest;

const nodeRequest: RequestFn = (protocol, options, onResponse) =>
  protocol === "https:"
    ? https.request(options, onResponse)
    : http.request(options, onResponse);

export interface SafePostInput {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  /**
   * Skip the public-address rule. Only for platform-admin (GlitchTip)
   * subscriptions, which may point at http://localhost in dev. The connection
   * is still pinned and redirects are still not followed.
   */
  allowPrivate?: boolean;
  lookup?: LookupFn;
  request?: RequestFn;
}

export interface SafePostResult {
  status: number;
  /** Sanitised, truncated response body. */
  snippet: string | null;
}

/**
 * POST `body` to `url` without following redirects, after pinning the
 * connection to one resolved, checked address. Rejects on a blocked target,
 * a network or TLS error, or a timeout.
 */
export async function safePost(input: SafePostInput): Promise<SafePostResult> {
  // One deadline for the whole attempt, DNS included: a slow resolver must not
  // hold the retry worker past REQUEST_TIMEOUT_MS.
  const deadline = Date.now() + input.timeoutMs;
  const url = new URL(input.url);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new BlockedTargetError(`Unsupported protocol ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new BlockedTargetError("Credentials in the target URL are not allowed");
  }
  const protocol = url.protocol;
  const hostname = url.hostname.replace(/^\[/, "").replace(/\]$/, "");
  const lookup = input.lookup ?? systemLookup;

  const targets = await withDeadline(
    input.allowPrivate
      ? resolveAnyAddresses(hostname, lookup)
      : resolvePublicAddresses(hostname, lookup),
    deadline,
    "DNS lookup",
  );

  const port = url.port ? Number(url.port) : protocol === "https:" ? 443 : 80;
  const send = input.request ?? nodeRequest;
  const optionsFor = (address: string): PinnedRequestOptions => ({
    host: address,
    port,
    path: `${url.pathname}${url.search}`,
    method: "POST",
    // SNI must be a hostname, never an IP literal.
    ...(protocol === "https:" && !isIP(hostname) ? { servername: hostname } : {}),
    headers: {
      ...input.headers,
      // `url.host` keeps a non-default port and IPv6 brackets.
      Host: url.host,
      "Content-Length": String(Buffer.byteLength(input.body)),
    },
  });

  // Try each checked address in turn. Move on only when this address never
  // answered (refused, unreachable, or no reply inside its share of the
  // time). Every address tried was checked above — none is re-resolved.
  let lastError: unknown;
  for (let i = 0; i < targets.length; i++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const left = targets.length - i;
    const budget = left > 1 ? Math.ceil(remaining / left) : remaining;
    try {
      return await postOnce(
        send,
        protocol,
        optionsFor(targets[i]!.address),
        input.body,
        budget,
        deadline,
      );
    } catch (e) {
      lastError = e;
      if (!(e instanceof NoResponseError) || left === 1) break;
    }
  }
  throw lastError ?? new Error(`Request timed out after ${input.timeoutMs}ms`);
}

/** Error codes meaning the address never accepted the connection. */
const CONNECT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
  "EAFNOSUPPORT",
]);

/** The address gave no response at all; another checked address may work. */
class NoResponseError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "NoResponseError";
  }
}

async function withDeadline<T>(work: Promise<T>, deadline: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ms = Math.max(0, deadline - Date.now());
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One POST to one pinned address. `budgetMs` bounds the wait for response
 * headers (this address's share of the time); once headers arrive, reading the
 * body may use whatever is left of the overall `deadline`.
 */
function postOnce(
  send: RequestFn,
  protocol: "http:" | "https:",
  options: PinnedRequestOptions,
  body: string,
  budgetMs: number,
  deadline: number,
): Promise<SafePostResult> {
  const started = Date.now();
  return new Promise<SafePostResult>((resolve, reject) => {
    let settled = false;
    let responded = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const req = send(protocol, options, (res) => {
      responded = true;
      // Headers are in, so no fallback from here: give the body the rest of
      // the overall deadline, not just this address's share.
      clearTimeout(timer);
      timer = setTimeout(timeOut, Math.max(0, deadline - Date.now()));
      const chunks: Buffer[] = [];
      let received = 0;
      const done = () => {
        const text = Buffer.concat(chunks).toString("utf8");
        finish(() => resolve({ status: res.statusCode ?? 0, snippet: sanitizeSnippet(text) }));
      };
      res.on("data", (chunk: Buffer) => {
        if (received >= RESPONSE_READ_MAX_BYTES) return;
        chunks.push(chunk.subarray(0, RESPONSE_READ_MAX_BYTES - received));
        received += chunk.length;
        // Enough to build the snippet; stop reading a large body.
        if (received >= RESPONSE_READ_MAX_BYTES) {
          done();
          res.destroy();
        }
      });
      res.on("end", done);
      res.on("error", (e) => finish(() => reject(e)));
      res.on("close", done);
    });

    const timeOut = () => {
      req.destroy(
        responded
          ? new Error(`Request timed out after ${Date.now() - started}ms`)
          : new NoResponseError(`No response within ${budgetMs}ms`),
      );
    };
    timer = setTimeout(timeOut, budgetMs);

    req.on("error", (e: NodeJS.ErrnoException) => {
      // A refused or unreachable address is a NoResponseError, so safePost
      // moves on to the next checked address.
      const refused = !responded && CONNECT_ERROR_CODES.has(e.code ?? "");
      finish(() => reject(refused ? new NoResponseError(e.message, { cause: e }) : e));
    });
    req.end(body);
  });
}
