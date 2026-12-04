/**
 * Who is calling, by network address.
 *
 * clear-api is reached three ways (clear-infra, `components/app-vm`):
 *
 *   1. Through Caddy at the API domain. Caddy sets `X-Forwarded-For` to the
 *      real client address, replacing whatever the client sent.
 *   2. From clear-mvp's server (`API_URL=http://clear-api:4000`), on the
 *      private Docker network. clear-mvp does not forward its browser's
 *      address today, so these requests carry clear-mvp's own address.
 *   3. Directly on the public port 4000, with no proxy in between.
 *
 * `TRUST_PROXY` makes Express read `X-Forwarded-For` only when the hop that
 * sent it is on a private network (Caddy, clear-mvp). A caller on the public
 * port cannot forge its address that way: its own hop is public, so
 * `req.ip` is the socket address.
 *
 * A private `req.ip` therefore means "an internal service sent this and did
 * not say for whom". Rate limits treat such an address as shared by many
 * people (see rate-limit.ts).
 */

import { BlockList, isIPv4 } from "node:net";
import type { Request } from "express";

/** Express `trust proxy` setting: trust private-network hops only. */
export const TRUST_PROXY = "loopback, linklocal, uniquelocal";

const privateRanges = new BlockList();
privateRanges.addSubnet("10.0.0.0", 8, "ipv4");
privateRanges.addSubnet("172.16.0.0", 12, "ipv4");
privateRanges.addSubnet("192.168.0.0", 16, "ipv4");
privateRanges.addSubnet("127.0.0.0", 8, "ipv4");
privateRanges.addSubnet("169.254.0.0", 16, "ipv4");
privateRanges.addAddress("::1", "ipv6");
privateRanges.addSubnet("fc00::", 7, "ipv6");
privateRanges.addSubnet("fe80::", 10, "ipv6");

/** True for loopback, link-local and private (RFC 1918 / ULA) addresses,
 *  including IPv4-mapped IPv6 (`::ffff:10.0.0.5`). */
export function isPrivateAddress(ip: string): boolean {
  const mapped = ip.toLowerCase().startsWith("::ffff:") ? ip.slice(7) : ip;
  try {
    return isIPv4(mapped)
      ? privateRanges.check(mapped, "ipv4")
      : privateRanges.check(mapped, "ipv6");
  } catch {
    return false;
  }
}

export interface ClientAddress {
  /** The client address, `"unknown"` when the socket has none. */
  ip: string;
  /** An internal hop that did not forward a client address. */
  internal: boolean;
}

/** The caller's address, per `TRUST_PROXY`. */
export function clientAddress(req: Request): ClientAddress {
  const ip = req.ip ?? req.socket?.remoteAddress ?? "unknown";
  return { ip, internal: ip !== "unknown" && isPrivateAddress(ip) };
}
