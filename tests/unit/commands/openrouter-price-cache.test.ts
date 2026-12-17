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

  it("is turned off by MULTIX_OPENROUTER_FALLBACK", () => {
    expect(openRouterFallbackEnabled({})).toBe(true);
    for (const v of ["off", "0", "false", "NO"])
      expect(openRouterFallbackEnabled({ MULTIX_OPENROUTER_FALLBACK: v })).toBe(false);
  });
});
