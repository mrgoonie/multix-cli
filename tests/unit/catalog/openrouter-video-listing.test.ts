import { describe, expect, it } from "vitest";
import {
  OPENROUTER_VIDEO_URL,
  readOpenRouterVideo,
  videoSkuPrices,
  videoSkuUnit,
} from "../../../src/catalog/openrouter-video-listing.js";

describe("OpenRouter video pricing_skus", () => {
  it("keeps the SKU name, converts cents and states a unit only when the SKU names one", () => {
    expect(
      videoSkuPrices({
        video_output_seconds_720p: "0.08",
        cents_per_second_output: "12",
        minimum_cents_per_generation: "56",
        video_tokens: "0.000007",
        reference_input_images: "0.04",
        cents_per_megapixel_second_precise: "3.5",
        mystery: "0.5",
        free: "0",
        bad: "x",
      }),
    ).toEqual([
      { label: "video_output_seconds_720p", usd: 0.08, unit: "second" },
      { label: "cents_per_second_output", usd: 0.12, unit: "second" },
      { label: "minimum_cents_per_generation", usd: 0.56, unit: "generation" },
      { label: "video_tokens", usd: 0.000007, unit: "video token" },
      { label: "reference_input_images", usd: 0.04, unit: "image" },
      { label: "cents_per_megapixel_second_precise", usd: 0.035, unit: "megapixel-second" },
      { label: "mystery", usd: 0.5, unit: null },
    ]);
    expect(videoSkuPrices(undefined)).toEqual([]);
    expect(videoSkuUnit("duration_seconds_with_audio")).toBe("second");
  });
});

describe("readOpenRouterVideo", () => {
  const at = "2026-12-17T00:00:00.000Z";

  it("lists video models (and image-to-video when they take an image)", async () => {
    const fetchFn = (async (u: string) => {
      expect(u).toBe(OPENROUTER_VIDEO_URL);
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "meta/muse-video-2",
              name: "Meta: Muse Video 2",
              created: 1797460658,
              pricing_skus: { video_output_seconds_720p: "0.08" },
              input_modalities: [{ type: "text" }, { type: "image" }],
            },
            { id: "acme/text-only", pricing_skus: {}, input_modalities: [{ type: "text" }] },
            {
              id: "acme/\u001b[31mred",
              name: "Bad\u0007 name",
              pricing_skus: { "per\u001bsecond": "1" },
            },
            { name: "no id" },
          ],
        }),
      );
    }) as unknown as typeof fetch;
    const { listings, sources } = await readOpenRouterVideo(fetchFn, at);
    expect(listings.filter((l) => l.model === "meta/muse-video-2").map((l) => l.task)).toEqual([
      "video",
      "image-to-video",
    ]);
    expect(listings[0]).toMatchObject({
      provider: "openrouter",
      name: "Meta: Muse Video 2",
      prices: [{ label: "video_output_seconds_720p", usd: 0.08, unit: "second" }],
    });
    expect(listings.find((l) => l.model === "acme/text-only")).toMatchObject({
      task: "video",
      prices: [],
    });
    // Control characters from the listing never reach the terminal.
    expect(listings.find((l) => l.model === "acme/[31mred")).toMatchObject({
      name: "Bad name",
      prices: [{ label: "persecond", usd: 1, unit: "second" }],
    });
    expect(JSON.stringify(listings)).not.toMatch(/\\u00(1b|07)/);
    expect(sources).toEqual([
      {
        provider: "openrouter",
        url: OPENROUTER_VIDEO_URL,
        state: "fresh",
        fetched_at: at,
        count: 4,
      },
    ]);
  });

  it("reports a failure as an unavailable source instead of throwing", async () => {
    const fetchFn = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const { listings, sources } = await readOpenRouterVideo(fetchFn, at);
    expect(listings).toEqual([]);
    expect(sources[0]).toMatchObject({
      state: "unavailable",
      detail: "HTTP 503 from openrouter.ai",
    });
  });
});
