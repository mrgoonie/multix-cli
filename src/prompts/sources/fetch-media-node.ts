/**
 * CLI only: a GET-only fetch for media downloads that checks the address at
 * connect time, so a public name that resolves to a private address (DNS
 * rebinding) is never connected to.
 */

import { type LookupAddress, lookup as dnsLookup } from "node:dns";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import type { FetchLike } from "../../core/redirect-fetch.js";
import { isNonPublicHost } from "../../core/url-safety.js";

/** True only for a globally routable unicast address literal. */
export function isPublicAddress(address: string): boolean {
  if (isNonPublicHost(address)) return false;
  if (!address.includes(":")) return true;
  // IPv6: global unicast (2000::/3) or an IPv4-mapped address judged above.
  return /^([23][0-9a-f]{3}:|::ffff:)/i.test(address) && !/^2001:0{0,4}:/i.test(address);
}

/** `lookup` for https: refuses the host when any of its addresses is not public. */
export function createPublicLookup(resolve: typeof dnsLookup = dnsLookup): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { all: true, verbatim: true }, (error, addresses: LookupAddress[]) => {
      if (error) return callback(error, "", 0);
      const [first] = addresses;
      if (!first || !addresses.every((a) => isPublicAddress(a.address))) {
        const blocked = Object.assign(new Error("URL must resolve to a public address"), {
          code: "EBLOCKEDADDRESS",
        });
        return callback(blocked, "", 0);
      }
      if (options.all) return callback(null, addresses);
      return callback(null, first.address, first.family);
    });
  };
}

export function createPublicMediaFetch(lookup: LookupFunction = createPublicLookup()): FetchLike {
  return (input, init) =>
    new Promise((resolve, reject) => {
      const req = request(
        input,
        {
          method: "GET",
          lookup,
          headers: { "accept-encoding": "identity", "user-agent": "multix" },
          ...(init?.signal ? { signal: init.signal } : {}),
        },
        (res) => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(res.headers)) {
            if (typeof value === "string") headers.set(name, value);
          }
          const status = res.statusCode ?? 502;
          const empty = status === 204 || status === 205 || status === 304;
          if (empty) res.resume();
          const body = empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
          try {
            resolve(new Response(body, { status, headers }));
          } catch (error) {
            // A status outside 200-599 must not escape as an uncaught exception.
            res.destroy();
            reject(error);
          }
        },
      );
      req.on("error", reject);
      req.end();
    });
}
