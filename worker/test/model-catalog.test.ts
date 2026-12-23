import { describe, expect, it } from "vitest";
import { catalogQuery } from "../../src/catalog/catalog-query.js";
import { modelCatalogPayload } from "../src/jobs/model-catalog-view.js";
import { ATLAS_KEY, REPLICATE_KEY, callTool, fullEnv } from "./helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON payloads are untyped in tests
type Json = any;

const SEEDANCE = "fal:bytedance/seedance-2.5/text-to-video";

describe("multix_model_catalog", () => {
  it("quotes one exact request and ranks only confirmed prices", async () => {
    const result = await callTool(fullEnv(), "multix_model_catalog", {
      view: "compare",
      task: "video",
      resolution: "720p",
      duration_s: 10,
      audio: true,
      aspect_ratio: "16:9",
    });
    expect(result.isError).toBeFalsy();
    const rows = result.structuredContent.comparison.rows as Json[];
    const seedance = rows.find((r) => r.offering === SEEDANCE && r.price_rank !== undefined);
    expect(seedance?.total_usd).toBeCloseTo(4.6224, 4);
    for (const r of rows) {
      if (r.price_rank !== undefined) expect(r.total_usd).toBeGreaterThan(0);
    }
    const text = result.content[0].text as string;
    expect(text).not.toContain(REPLICATE_KEY);
    expect(text).not.toContain(ATLAS_KEY);
  });

  it("marks providers ready from the saved keys without returning them", async () => {
    const result = await callTool(fullEnv(), "multix_model_catalog", { view: "providers" });
    const providers = result.structuredContent.providers as Json[];
    expect(providers.find((p) => p.id === "atlas")?.ready).toBe(true);
    expect(providers.find((p) => p.id === "fal")?.ready).toBe(false);
    expect(JSON.stringify(result)).not.toContain(ATLAS_KEY);
  });

  it("reports an unknown offering as a tool error", async () => {
    const result = await callTool(fullEnv(), "multix_model_catalog", {
      view: "show",
      offering: "fal:no/such-model",
    });
    expect(result.isError).toBe(true);
  });

  it("returns the same payload as the CLI query for the same request", () => {
    const query = {
      view: "compare" as const,
      task: "video",
      resolution: "720p",
      duration_s: 5,
      at: new Date("2026-10-28T00:00:00Z"),
    };
    expect(modelCatalogPayload({}, query)).toEqual(catalogQuery(query, () => false, []));
  });
});

describe("sort=released", () => {
  it("dates offerings from the public catalog listings and puts undated ones last", async () => {
    const { modelCatalogPayloadAsync } = await import("../src/jobs/model-catalog-view.js");
    const { resetReleaseDates } = await import("../src/jobs/release-dates.js");
    resetReleaseDates();
    const base = catalogQuery({ view: "models" }, () => false, []).offerings as Array<{
      provider: string;
      model: string;
    }>;
    const target = base.find((o) => o.provider === "fal");
    expect(target).toBeDefined();
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.fal.ai")) {
        return new Response(
          JSON.stringify({
            models: [{ endpoint_id: target?.model, metadata: { date: "2026-10-01T00:00:00Z" } }],
            has_more: false,
          }),
        );
      }
      throw new Error("offline");
    }) as typeof fetch;
    const payload = (await modelCatalogPayloadAsync(
      {},
      { view: "models", sort: "released" },
      { fetchFn },
    )) as { offerings: Array<{ model: string; released_at?: string; released_source?: string }> };
    expect(payload.offerings[0]?.model).toBe(target?.model);
    expect(payload.offerings[0]?.released_at).toBe("2026-10-01T00:00:00.000Z");
    expect(payload.offerings[0]?.released_source).toBe("provider_listing");
    expect(payload.offerings.slice(1).every((o) => o.released_at === undefined)).toBe(true);
    resetReleaseDates();
  });
});

describe("OpenRouter price fallback", () => {
  const orFetch = (calls: string[]) =>
    (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("openrouter.ai/api/v1/videos/models")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "meta/muse-video-2",
                pricing_skus: { video_output_seconds_720p: "0.08" },
                input_modalities: [{ type: "text" }],
              },
            ],
          }),
        );
      }
      if (url.includes("openrouter.ai/api/v1/models")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "meta/muse-image-2", pricing: { image_output: "0.0000024" } },
              { id: "openai/gpt-image-2", pricing: { image_output: "0.00003" } },
            ],
          }),
        );
      }
      throw new Error("offline");
    }) as typeof fetch;

  it("adds OpenRouter's price only to offerings whose own price is unknown", async () => {
    const { modelCatalogPayloadAsync } = await import("../src/jobs/model-catalog-view.js");
    const { resetOpenRouterPrices } = await import("../src/jobs/openrouter-prices.js");
    resetOpenRouterPrices();
    const calls: string[] = [];
    const payload = (await modelCatalogPayloadAsync(
      {},
      { view: "models", provider: "meta" },
      { fetchFn: orFetch(calls) },
    )) as Json;
    expect(payload.price_fallback).toMatchObject({ provider: "openrouter", state: "fresh" });
    const byModel = (m: string) => payload.offerings.find((o: Json) => o.model === m);
    expect(byModel("muse-image-2.0")).toMatchObject({
      price_status: "no_price",
      openrouter_fallback: {
        model: "meta/muse-image-2",
        url: "https://openrouter.ai/meta/muse-image-2",
        prices: [{ label: "image_output", usd: 0.0000024, unit: "output image token" }],
      },
    });
    expect(byModel("muse-video-2.0")?.openrouter_fallback?.prices).toEqual([
      { label: "video_output_seconds_720p", usd: 0.08, unit: "second" },
    ]);
    expect(byModel("sam-3.1")?.openrouter_fallback).toBeUndefined();

    // A priced offering never gets a fallback, and the listings are read once per hour.
    const all = (await modelCatalogPayloadAsync(
      {},
      { view: "models" },
      { fetchFn: orFetch(calls) },
    )) as Json;
    expect(payload.price_fallback.state).toBe("fresh");
    expect(all.price_fallback.state).toBe("cached");
    for (const o of all.offerings as Json[]) {
      if (o.openrouter_fallback) expect(o.price_status).not.toBe("priced");
    }
    expect(calls.filter((u) => u.includes("videos/models"))).toHaveLength(1);

    const show = (await modelCatalogPayloadAsync(
      {},
      { view: "show", offering: "meta:muse-image-2.0" },
      { fetchFn: orFetch(calls) },
    )) as Json;
    expect(show.offering.openrouter_fallback?.model).toBe("meta/muse-image-2");
    const compare = (await modelCatalogPayloadAsync(
      {},
      { view: "compare", task: "image" },
      { fetchFn: orFetch(calls) },
    )) as Json;
    expect(compare.price_fallback).toBeUndefined();
    expect(JSON.stringify(compare)).not.toContain("openrouter_fallback");
    resetOpenRouterPrices();
  });

  it("reads OpenRouter only when an offering lacks its own price", async () => {
    const { modelCatalogPayloadAsync } = await import("../src/jobs/model-catalog-view.js");
    const calls: string[] = [];
    const priced = (await modelCatalogPayloadAsync(
      {},
      { view: "models", task: "video", priced: true },
      { fetchFn: orFetch(calls) },
    )) as Json;
    expect(priced.price_fallback).toBeUndefined();
    await expect(
      modelCatalogPayloadAsync(
        {},
        { view: "show", offering: "fal:no/such-model" },
        { fetchFn: orFetch(calls) },
      ),
    ).rejects.toThrow(/No offering/);
    expect(calls).toEqual([]);
  });

  it("keeps the earlier copy's models when one listing fails", async () => {
    const { openRouterPrices } = await import("../src/jobs/openrouter-prices.js");
    await openRouterPrices(orFetch([]), 0);
    const videoDown = (async (input: string | URL | Request) =>
      String(input).includes("videos/models")
        ? new Response("down", { status: 503 })
        : new Response(JSON.stringify({ data: [] }))) as typeof fetch;
    const partial = await openRouterPrices(videoDown, 2 * 60 * 60 * 1000);
    expect(partial.source).toMatchObject({
      state: "fresh",
      detail: expect.stringContaining("unavailable: video"),
    });
    expect(partial.listings.some((l) => l.model === "meta/muse-video-2")).toBe(true);
    const again = await openRouterPrices(videoDown, 2 * 60 * 60 * 1000 + 11 * 60 * 1000);
    expect(again.source.state).toBe("fresh");
  });

  it("keeps the last good copy when OpenRouter cannot be read, and says so", async () => {
    const { openRouterPrices, resetOpenRouterPrices } = await import(
      "../src/jobs/openrouter-prices.js"
    );
    resetOpenRouterPrices();
    const down = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    expect((await openRouterPrices(down, 0)).source.state).toBe("unavailable");
    // Right after a failure the server does not ask again (each request would wait).
    const calls: string[] = [];
    expect((await openRouterPrices(orFetch(calls), 60_000)).source.state).toBe("unavailable");
    expect(calls).toEqual([]);
    const t = 3 * 60 * 1000;
    const first = await openRouterPrices(orFetch(calls), t);
    expect(first.source.state).toBe("fresh");
    const later = await openRouterPrices(down, t + 2 * 60 * 60 * 1000);
    expect(later.source).toMatchObject({ state: "stale", fetched_at: first.source.fetched_at });
    expect(later.listings.length).toBe(first.listings.length);
    const n = calls.length;
    const soon = await openRouterPrices(orFetch(calls), t + 2 * 60 * 60 * 1000 + 30_000);
    expect(soon.source.state).toBe("stale");
    expect(calls.length).toBe(n);
    resetOpenRouterPrices();
  });
});
