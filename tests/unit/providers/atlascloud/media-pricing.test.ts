/**
 * Atlas Cloud image and video prices: read from the public price list
 * (GET /pricing/models), not from GET /models' base_price, and priced per
 * image or per second for the run's resolution and duration. fetch is stubbed
 * with entries shaped like Atlas's public response; no network.
 */

import { describe, expect, it, vi } from "vitest";
import { checkBudget, estimateCommand } from "../../../../src/budget/command-cost.js";
import {
  type AtlasMediaPriceSnapshot,
  readAtlasMediaPrices,
} from "../../../../src/providers/atlascloud/media-pricing.js";
import { ATLAS_PRICING_URL } from "../../../../src/providers/atlascloud/pricing.js";

const AT = new Date("2026-12-16T12:00:00Z");
const SEEDANCE = "bytedance/seedance-v1-pro-fast/text-to-video";
const FLUX = "black-forest-labs/flux-schnell";
/** Fixed per-second prices (no runtime quote), differing only in their quoted default length. */
const ONE_DEFAULT = "acme/one-default-video";
const TWO_DEFAULTS = "acme/two-defaults-video";
const NO_DEFAULT = "acme/no-default-video";

const row = (id: string, usd: string, unit: string, defaults?: Record<string, unknown>) => ({
  row_id: id,
  model_label: id.toUpperCase(),
  billing_unit: unit,
  our_price: usd,
  ...(defaults ? { quote_defaults: defaults } : {}),
});

const PRICE_LIST = {
  data: [
    {
      id: SEEDANCE,
      type: "video",
      price_rows: [
        row("480p", "0.009", "/s", { duration: 5, resolution: "480p" }),
        row("720p", "0.018", "/s", { duration: 5, resolution: "720p" }),
        row("1080p", "0.0432", "/s", { duration: 5, resolution: "1080p" }),
      ],
      pricing: { video: "0.009", unit: "second" },
      requires_runtime_quote: true,
    },
    {
      id: ONE_DEFAULT,
      type: "video",
      price_rows: [row("std", "0.05", "/s", { duration: 5 })],
    },
    {
      id: TWO_DEFAULTS,
      type: "video",
      price_rows: [
        row("short", "0.05", "/s", { duration: 5 }),
        row("long", "0.05", "/s", { duration: 10 }),
      ],
    },
    { id: NO_DEFAULT, type: "video", price_rows: [row("std", "0.05", "/s")] },
    {
      id: FLUX,
      type: "image",
      price_rows: [row("standard", "0.003", "/pic")],
      pricing: { image: "0.003", request: "0.003" },
      requires_runtime_quote: true,
      pricing_params: ["num_images"],
    },
    { id: "acme/tokens", type: "image", price_rows: [row("std", "5", "/1M tokens")] },
    { id: "some/3d", type: "3d", price_rows: [row("std", "1", "/pic")] },
  ],
};

async function snapshot(kind: "image" | "video"): Promise<AtlasMediaPriceSnapshot> {
  const fetchFn = vi.fn(async (url: string | URL | Request) => {
    expect(String(url)).toBe(ATLAS_PRICING_URL);
    return new Response(JSON.stringify(PRICE_LIST), { status: 200 });
  });
  const read = await readAtlasMediaPrices(fetchFn as unknown as typeof fetch, kind);
  return { fetched_at: "2026-12-16T08:00:00Z", models: read.models };
}

describe("Atlas image and video prices", () => {
  it("reads only the asked kind from the price list", async () => {
    const video = await snapshot("video");
    expect(video.models.map((m) => m.model)).toEqual([
      SEEDANCE,
      ONE_DEFAULT,
      TWO_DEFAULTS,
      NO_DEFAULT,
    ]);
    const image = await snapshot("image");
    expect(image.models.map((m) => m.model)).toEqual([FLUX, "acme/tokens"]);
  });

  it("prices video per second at the requested resolution, not the cheapest base price", async () => {
    const atlasMediaPrices = await snapshot("video");
    const e = estimateCommand(
      "atlas video",
      { resolution: "1080p", duration: "10" },
      { at: AT, model: SEEDANCE, atlasMediaPrices },
    );
    expect(e).toMatchObject({
      status: "estimated",
      high_usd: 0.432,
      upper_bound: "estimated",
      units: { output_video_seconds: { high: 10 } },
    });
    // No resolution or duration: the range over resolutions at Atlas's quoted 5 s.
    const open = estimateCommand("atlas video", {}, { at: AT, model: SEEDANCE, atlasMediaPrices });
    expect(open).toMatchObject({ low_usd: 0.045, high_usd: 0.216 });
    // Atlas re-quotes at submit time: strict refuses, estimate accepts.
    expect(() => checkBudget(e, 1, "strict")).toThrow(/Atlas Cloud quotes/);
    expect(() => checkBudget(e, 1, "estimate")).not.toThrow();
  });

  it("proves a per-second price only when the run's length is known", async () => {
    const atlasMediaPrices = await snapshot("video");
    const at = (model: string, options: Record<string, unknown> = {}) =>
      estimateCommand("atlas video", options, { at: AT, model, atlasMediaPrices });
    // One quoted default length: the run is that long.
    expect(at(ONE_DEFAULT)).toMatchObject({ high_usd: 0.25, upper_bound: "proven" });
    // Several quoted defaults: the length is not known, so the range is an estimate.
    expect(at(TWO_DEFAULTS)).toMatchObject({
      status: "estimated",
      low_usd: 0.25,
      high_usd: 0.5,
      upper_bound: "estimated",
    });
    expect(() => checkBudget(at(TWO_DEFAULTS), 1, "strict")).toThrow();
    expect(at(TWO_DEFAULTS, { duration: "8" })).toMatchObject({
      high_usd: 0.4,
      upper_bound: "proven",
    });
    // No quoted default: --duration is required.
    expect(at(NO_DEFAULT)).toMatchObject({ status: "unknown", reason: "missing_input" });
    expect(at(NO_DEFAULT, { duration: "4" })).toMatchObject({
      high_usd: 0.2,
      upper_bound: "proven",
    });
    expect(at(NO_DEFAULT, { duration: "soon" })).toMatchObject({ reason: "missing_input" });
  });

  it("prices images per image and refuses units it cannot count", async () => {
    const atlasMediaPrices = await snapshot("image");
    expect(
      estimateCommand("atlas image", { numImages: "4" }, { at: AT, model: FLUX, atlasMediaPrices }),
    ).toMatchObject({ high_usd: 0.012, expected_usd: 0.012 });
    expect(
      estimateCommand("atlas image", {}, { at: AT, model: "acme/tokens", atlasMediaPrices }),
    ).toMatchObject({ status: "unknown", reason: "unsupported" });
    expect(
      estimateCommand("atlas image", {}, { at: AT, model: "not/listed", atlasMediaPrices }),
    ).toMatchObject({ status: "unknown", reason: "no_price" });
  });

  it("without a price list, or with a stale one, the price is unknown", async () => {
    expect(estimateCommand("atlas image", {}, { at: AT, model: FLUX })).toMatchObject({
      status: "unknown",
      reason: "no_price",
    });
    const old = { ...(await snapshot("image")), fetched_at: "2026-11-01T00:00:00Z" };
    expect(
      estimateCommand("atlas image", {}, { at: AT, model: FLUX, atlasMediaPrices: old }),
    ).toMatchObject({ status: "unknown", reason: "stale" });
  });
});
