import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cachedOpenRouterPrices,
  openRouterFallbackEnabled,
} from "../../../src/commands/agent/openrouter-price-cache.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-or-prices-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function fakeFetch(calls: string[], up = true) {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (!up) return new Response("down", { status: 503 });
    if (url.includes("videos/models")) return new Response(JSON.stringify({ data: [] }));
    return new Response(
      JSON.stringify({
        data: [{ id: "meta/muse-image-2", pricing: { image_output: "0.0000024" } }],
      }),
    );
  }) as unknown as typeof fetch;
}

describe("cachedOpenRouterPrices", () => {
  it("reads once, reuses the copy within the TTL and falls back to it when OpenRouter is down", async () => {
    const calls: string[] = [];
    const t0 = Date.parse("2026-12-17T00:00:00Z");
    const first = await cachedOpenRouterPrices({ fetchFn: fakeFetch(calls), dir, now: () => t0 });
    expect(first.source).toMatchObject({ state: "fresh", fetched_at: "2026-12-17T00:00:00.000Z" });
    expect(first.listings.some((l) => l.model === "meta/muse-image-2")).toBe(true);
    const n = calls.length;

    const again = await cachedOpenRouterPrices({
      fetchFn: fakeFetch(calls),
      dir,
      now: () => t0 + 1000,
    });
    expect(again.source.state).toBe("cached");
    expect(calls.length).toBe(n);

    const later = t0 + 2 * 24 * 60 * 60 * 1000;
    const stale = await cachedOpenRouterPrices({
      fetchFn: fakeFetch([], false),
      dir,
      now: () => later,
    });
    expect(stale.source).toMatchObject({ state: "stale", fetched_at: first.source.fetched_at });
    expect(stale.listings).toEqual(first.listings);

    const tooOld = t0 + 8 * 24 * 60 * 60 * 1000;
    const gone = await cachedOpenRouterPrices({
      fetchFn: fakeFetch([], false),
      dir,
      now: () => tooOld,
    });
    expect(gone).toMatchObject({ listings: [], source: { state: "unavailable" } });
  });

  it("keeps the earlier copy's models when one listing fails, for an hour at most", async () => {
    const t0 = Date.parse("2026-12-17T00:00:00Z");
    const full = (async (input: string | URL | Request) =>
      String(input).includes("videos/models")
        ? new Response(
            JSON.stringify({
              data: [{ id: "meta/muse-video-2", pricing_skus: { duration_seconds: "0.08" } }],
            }),
          )
        : new Response(JSON.stringify({ data: [] }))) as unknown as typeof fetch;
    await cachedOpenRouterPrices({ fetchFn: full, dir, now: () => t0 });
    const videoDown = (async (input: string | URL | Request) =>
      String(input).includes("videos/models")
        ? new Response("down", { status: 503 })
        : new Response(
            JSON.stringify({
              data: [{ id: "meta/muse-image-2", pricing: { image_output: "0.0000024" } }],
            }),
          )) as unknown as typeof fetch;
    const t1 = t0 + 2 * 24 * 60 * 60 * 1000;
    const partial = await cachedOpenRouterPrices({ fetchFn: videoDown, dir, now: () => t1 });
    expect(partial.source).toMatchObject({
      state: "fresh",
      detail: expect.stringContaining("unavailable: video"),
    });
    expect(new Set(partial.listings.map((l) => l.model))).toEqual(
      new Set(["meta/muse-image-2", "meta/muse-video-2"]),
    );
    const calls: string[] = [];
    const soon = await cachedOpenRouterPrices({
      fetchFn: fakeFetch(calls),
      dir,
      now: () => t1 + 1000,
    });
    expect(soon.source).toMatchObject({
      state: "cached",
      detail: expect.stringContaining("unavailable: video"),
    });
    expect(calls).toEqual([]);
    const later = await cachedOpenRouterPrices({
      fetchFn: fakeFetch(calls),
      dir,
      now: () => t1 + 2 * 60 * 60 * 1000,
    });
    expect(later.source.state).toBe("fresh");
    expect(calls.length).toBeGreaterThan(0);
  });

  it("does not ask OpenRouter again for a few minutes after every listing failed", async () => {
    const t0 = Date.parse("2026-12-17T00:00:00Z");
    await cachedOpenRouterPrices({ fetchFn: fakeFetch([]), dir, now: () => t0 });
    const t1 = t0 + 2 * 24 * 60 * 60 * 1000;
    const down = await cachedOpenRouterPrices({
      fetchFn: fakeFetch([], false),
      dir,
      now: () => t1,
    });
    expect(down.source).toMatchObject({ state: "stale", fetched_at: "2026-12-17T00:00:00.000Z" });
    const calls: string[] = [];
    const again = await cachedOpenRouterPrices({
      fetchFn: fakeFetch(calls),
      dir,
      now: () => t1 + 60_000,
    });
    expect(again.source).toMatchObject({ state: "stale", fetched_at: "2026-12-17T00:00:00.000Z" });
    expect(again.listings).toEqual(down.listings);
    expect(calls).toEqual([]);
    const retried = await cachedOpenRouterPrices({
      fetchFn: fakeFetch(calls),
      dir,
      now: () => t1 + 6 * 60_000,
    });
    expect(retried.source.state).toBe("fresh");
    expect(calls.length).toBeGreaterThan(0);
  });

  it("refetches a cache whose book is not an object, and drops non-finite prices", async () => {
    const file = path.join(dir, "openrouter-prices.json");
    const at = new Date().toISOString();
    fs.writeFileSync(
      file,
      JSON.stringify({ schema: "multix.openrouter-prices/v2", fetched_at: at, book: null }),
    );
    const calls: string[] = [];
    await cachedOpenRouterPrices({ fetchFn: fakeFetch(calls), dir });
    expect(calls.length).toBeGreaterThan(0);
    fs.writeFileSync(
      file,
      `{"schema":"multix.openrouter-prices/v2","fetched_at":"${at}","book":{"image":{"fetched_at":"${at}","listings":[{"provider":"openrouter","model":"a/inf","task":"image","prices":[{"label":"p","usd":1e999,"unit":null}]}]}}}`,
    );
    const got = await cachedOpenRouterPrices({ fetchFn: fakeFetch([], false), dir });
    expect(got.listings).toEqual([]);
  });

  it("drops cached entries that carry control characters", async () => {
    fs.writeFileSync(
      path.join(dir, "openrouter-prices.json"),
      JSON.stringify({
        schema: "multix.openrouter-prices/v2",
        fetched_at: new Date().toISOString(),
        book: {
          image: {
            fetched_at: new Date().toISOString(),
            listings: [
              {
                provider: "openrouter",
                model: "a/\u001b[2Jx",
                task: "image",
                prices: [{ label: "p", usd: 1, unit: null }],
              },
              {
                provider: "openrouter",
                model: "a/ok",
                task: "image",
                prices: [{ label: "p\u0007", usd: 1, unit: null }],
              },
              {
                provider: "openrouter",
                model: "a/good",
                task: "image",
                prices: [{ label: "p", usd: 1, unit: null }],
              },
              {
                provider: "openrouter",
                model: "a/unit",
                task: "image",
                prices: [{ label: "p", usd: 1, unit: "s\u001b[0m" }],
              },
            ],
          },
        },
      }),
    );
    const got = await cachedOpenRouterPrices({ fetchFn: fakeFetch([], false), dir });
    expect(got.listings.map((l) => l.model)).toEqual(["a/good"]);
  });

  it("is turned off by MULTIX_OPENROUTER_FALLBACK", () => {
    expect(openRouterFallbackEnabled({})).toBe(true);
    for (const v of ["off", "0", "false", "NO"])
      expect(openRouterFallbackEnabled({ MULTIX_OPENROUTER_FALLBACK: v })).toBe(false);
  });
});
