/**
 * Pre-flight prices of the image and video commands `multix generate` routes
 * to: each provider's default model is priced from its verified list price,
 * commands without a verifiable price stay "unknown" with the reason, and
 * --max-cost keeps its proven/estimated ceilings. No network.
 */

import { describe, expect, it } from "vitest";
import { checkBudget, estimateCommand, pricedCommands } from "../../../src/budget/command-cost.js";
import { buildCostReceipt } from "../../../src/budget/cost-receipt.js";
import { UNPRICED_MEDIA, estimateMediaCost } from "../../../src/budget/media-cost.js";
import { MEDIA_RATES } from "../../../src/budget/media-rates.js";
import { extractUsage } from "../../../src/core/usage-extract.js";
import { findBytePlusVideoModel } from "../../../src/providers/byteplus/models.js";

const usd6 = (n: number) => Math.round(n * 1e6) / 1e6;

const AT = new Date("2026-12-16T12:00:00Z");
const est = (command: string, options: Record<string, unknown> = {}, model?: string) =>
  estimateCommand(command, options, { at: AT, ...(model ? { model } : {}) });

describe("media rates", () => {
  it("every rate names an https source and a checked date", () => {
    for (const r of MEDIA_RATES) {
      expect(r.source).toMatch(/^https:\/\//);
      expect(r.last_checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const usd of Object.values(r.usd)) expect(usd).toBeGreaterThan(0);
    }
  });

  it("a rate older than the freshness limit prices nothing", () => {
    const e = estimateMediaCost("minimax generate", {}, { at: new Date("2027-12-01T00:00:00Z") });
    expect(e).toMatchObject({ status: "unknown", reason: "stale", high_usd: null });
  });
});

describe("first-party providers", () => {
  it("minimax image-01: $0.0035 per image, a proven ceiling", () => {
    expect(est("minimax generate", { numImages: "3" })).toMatchObject({
      status: "estimated",
      model: "image-01",
      high_usd: 0.0105,
      upper_bound: "proven",
      units: { output_images: { high: 3 } },
      rate: {
        id: "minimax/image-01@api",
        source: "https://platform.minimax.io/docs/guides/pricing",
      },
    });
  });

  it("minimax Hailuo 2.3: per-video price by resolution and duration (default 1080P 6 s)", () => {
    expect(est("minimax generate-video", {})).toMatchObject({
      high_usd: 0.49,
      upper_bound: "proven",
    });
    expect(est("minimax generate-video", { resolution: "768p", duration: "10" }).high_usd).toBe(
      0.56,
    );
    // MiniMax lists no 1080P 10 s price: unknown, never guessed.
    expect(est("minimax generate-video", { resolution: "1080P", duration: "10" })).toMatchObject({
      status: "unknown",
      reason: "no_price",
    });
  });

  it("prices Nano Banana 3 output by size for generation and edits, with input billed separately", () => {
    const sized = est("gemini generate", { size: "2K", numImages: "2" });
    expect(sized).toMatchObject({
      model: "gemini-nano-banana-3",
      status: "estimated",
      high_usd: 0.1008,
      upper_bound: "estimated",
    });
    expect(est("gemini generate", {})).toMatchObject({
      low_usd: 0.0336,
      expected_usd: 0.0336,
      high_usd: 0.3402,
    });
    expect(est("gemini generate", { numImages: "9", size: "1K" }).high_usd).toBe(0.1344);
    expect(est("gemini image-to-image", { size: "8K" }).high_usd).toBe(0.3402);
    expect(
      est("gemini generate", { model: "models/gemini-nano-banana-2.1", size: "4K" }).high_usd,
    ).toBe(0.1134);
    expect(
      est("gemini generate", { model: "gemini-3.1-flash-image", size: "2K", numImages: "2" })
        .high_usd,
    ).toBe(0.202);
    expect(
      est("gemini image-to-image", { size: "8K", model: "gemini-nano-banana-2.1" }).status,
    ).toBe("unknown");
  });

  it("runway: credits at $0.01, 720p vs 1080p images and per-second video", () => {
    expect(est("runway image", {})).toMatchObject({ high_usd: 0.05, upper_bound: "proven" });
    expect(est("runway image", { ratio: "1920:1080" }).high_usd).toBe(0.08);
    expect(est("runway video", {})).toMatchObject({ high_usd: 0.6, upper_bound: "proven" });
    expect(est("runway video", { duration: "10" }).high_usd).toBe(1.2);
  });

  it("byteplus seedream 4.0: $0.03 per output image", () => {
    expect(est("byteplus generate", { "num-images": 2 })).toMatchObject({
      high_usd: 0.06,
      upper_bound: "proven",
    });
  });
});

describe("aggregators", () => {
  it("fal flux schnell: per started megapixel, square_hd is ambiguous", () => {
    expect(est("fal image", {})).toMatchObject({ high_usd: 0.003, upper_bound: "proven" });
    expect(est("fal image", { imageSize: "square_hd" })).toMatchObject({
      low_usd: 0.003,
      high_usd: 0.006,
      upper_bound: "estimated",
    });
    expect(est("fal image", { imageSize: "nope" })).toMatchObject({ reason: "missing_input" });
  });

  it("fal kling 1.6 standard: $0.056 per second, 5 or 10 s", () => {
    expect(est("fal video", {})).toMatchObject({ high_usd: 0.28, upper_bound: "proven" });
    expect(est("fal video", { imageUrl: "https://x/y.png", duration: "10" }).high_usd).toBe(0.56);
    expect(est("fal video", { duration: "7" }).status).toBe("unknown");
  });

  it("replicate: flux-schnell per image, p-video per second (draft from --input)", () => {
    expect(est("replicate image", { numOutputs: "4" }).high_usd).toBe(0.012);
    expect(est("replicate image", { input: '{"num_outputs":2}' }).high_usd).toBe(0.006);
    expect(est("replicate video", {})).toMatchObject({ high_usd: 0.1, upper_bound: "proven" });
    expect(est("replicate video", { resolution: "1080p", duration: "10" }).high_usd).toBe(0.4);
    expect(est("replicate video", { input: '{"draft":true}' }).high_usd).toBe(0.025);
    expect(est("replicate video", { input: "@extra.json" }).reason).toBe("missing_input");
  });

  it("replicate image: reads a string num_outputs and never assumes 1 for a bad one", () => {
    expect(est("replicate image", { input: '{"num_outputs":"4"}' })).toMatchObject({
      high_usd: 0.012,
      upper_bound: "proven",
    });
    for (const bad of ['"four"', '"2.5"', "0", "-1", "true", "null"]) {
      expect(est("replicate image", { input: `{"num_outputs":${bad}}` }), bad).toMatchObject({
        status: "unknown",
        reason: "missing_input",
      });
    }
    // The flag wins over --input, as in the command.
    expect(est("replicate image", { numOutputs: "2", input: '{"num_outputs":"x"}' }).high_usd).toBe(
      0.006,
    );
  });

  it("replicate video: --image-key audio is an audio input, not a 5 s run", () => {
    expect(est("replicate video", { image: "./voice.wav", imageKey: "audio" })).toMatchObject({
      status: "unknown",
      reason: "missing_input",
    });
    expect(est("replicate video", { input: '{"audio":"https://x.test/a.wav"}' }).reason).toBe(
      "missing_input",
    );
    expect(est("replicate video", { image: "./frame.png", imageKey: "image" })).toMatchObject({
      upper_bound: "proven",
    });
  });

  it("cloudflare video is billed by Replicate at p-video's price", () => {
    const e = est("cloudflare generate-video", { duration: "5", resolution: "720p" });
    expect(e).toMatchObject({ provider: "cloudflare", high_usd: 0.1, upper_bound: "proven" });
    expect(e.rate?.id).toBe("replicate/prunaai/p-video@api");
  });

  it("openrouter image: image-output tokens per size, an estimate", () => {
    expect(est("openrouter generate", { imageSize: "1K" })).toMatchObject({
      model: "google/gemini-3.1-flash-image",
      high_usd: 0.0672,
      upper_bound: "estimated",
    });
    expect(est("openrouter image-to-image", {}).high_usd).toBe(0.0387);
    expect(est("openrouter generate", { model: "acme/unknown" }).reason).toBe("no_price");
    // The command sends every requested image (no upper clamp), so every one is priced.
    const one = est("openrouter generate", { imageSize: "1K" }).high_usd as number;
    expect(est("openrouter generate", { imageSize: "1K", numImages: "150" }).high_usd).toBeCloseTo(
      one * 150,
      6,
    );
    // gemini generate clamps to 4 images itself.
    expect(est("gemini generate", { size: "1K", numImages: "9" }).units).toMatchObject({
      output_images: { high: 4 },
    });
  });
});

describe("gemini omni, openai, openrouter video and byteplus seedance", () => {
  it("prices Omni 1.2 and its redirected 1.1 id with the same limits as generation", () => {
    const e = est("gemini generate-video", { duration: "8", resolution: "1080p" });
    expect(e).toMatchObject({
      model: "gemini-omni-1.2-flash",
      status: "estimated",
      upper_bound: "estimated",
      high_usd: 0.834048,
    });
    expect(e.rate?.source).toBe("https://aistudio.google.com/docs/pricing");
    expect(est("gemini image-to-video", {})).toMatchObject({ low_usd: 0.69504, high_usd: 0.69504 });
    expect(
      est("gemini generate-video", { duration: "15s" }, "gemini-omni-1.1-flash").high_usd,
    ).toBe(1.04256);
    expect(est("gemini generate-video", { duration: "16" }).reason).toBe("missing_input");
    expect(
      est("gemini generate-video", { duration: "11", referenceImages: ["a", "b"] }).reason,
    ).toBe("missing_input");
    expect(est("gemini image-to-video", { duration: "11", lastFrame: "last.png" }).reason).toBe(
      "missing_input",
    );
  });

  it("openai gpt-image-2 uses OpenAI's per-image output cost by quality and size", () => {
    const e = est("openai generate", { quality: "high", size: "1024x1024", numImages: "3" });
    expect(e).toMatchObject({ status: "estimated", upper_bound: "estimated", high_usd: 0.633 });
    // Defaults: medium, 1024x1024, one image.
    expect(est("openai image-to-image", {}).expected_usd).toBe(0.053);
    // auto may pick sizes up to a 3840 px edge, which the per-size table does not price.
    const auto = est("openai generate", { quality: "low", size: "auto" });
    expect(auto).toMatchObject({ status: "unknown", reason: "missing_input", high_usd: null });
    expect(est("openai generate", { driver: "codex" })).toMatchObject({
      status: "unknown",
      reason: "unsupported",
    });
    expect(est("openai generate", { model: "dall-e-3" }).reason).toBe("no_price");
  });

  it("openrouter veo-3.1 uses OpenRouter's per-second video SKU", () => {
    const e = est("openrouter image-to-video", { duration: "6", resolution: "4k" });
    expect(e).toMatchObject({ status: "estimated", upper_bound: "proven", high_usd: 3.6 });
    const open = est("openrouter image-to-video", {});
    expect(open).toMatchObject({ upper_bound: "estimated", low_usd: 1.6, high_usd: 4.8 });
    expect(est("openrouter image-to-video", { duration: "5" }).reason).toBe("missing_input");
    expect(est("openrouter image-to-video", {}, "google/veo-3.1-fast").reason).toBe("no_price");
  });

  it("prices Muse image guidance per output second at 720p and bounds its duration", () => {
    const muse = (opts: Record<string, unknown>) =>
      est("openrouter image-to-video", { model: "meta/muse-video-2", ...opts });
    expect(muse({ duration: 30, generateAudio: true, resolution: "720p" })).toMatchObject({
      upper_bound: "proven",
      high_usd: 2.4,
    });
    expect(muse({ duration: "4" }).high_usd).toBe(0.32);
    expect(muse({})).toMatchObject({ low_usd: 0.32, high_usd: 2.4, upper_bound: "estimated" });
    expect(muse({ duration: 3 }).status).toBe("unknown");
    expect(muse({ duration: 31 }).status).toBe("unknown");
    expect(muse({ duration: 30, resolution: "1080p" }).status).toBe("unknown");
  });

  it("prices explicit silence for the CLI and hosted flags without discounting an omitted flag", () => {
    const quote = (audio: Record<string, boolean>, resolution = "720p") =>
      est("openrouter image-to-video", { ...audio, duration: "8", resolution });
    expect(quote({ generateAudio: false })).toMatchObject({ upper_bound: "proven", high_usd: 1.6 });
    expect(quote({ "no-generate-audio": true }, "4k").high_usd).toBe(3.2);
    expect(quote({ "--no-generate-audio": true }, "1080p").high_usd).toBe(1.6);
    expect(quote({ generateAudio: true }).high_usd).toBe(3.2);
    expect(quote({ "generate-audio": false }).high_usd).toBe(3.2);
    expect(quote({ "no-generate-audio": false }).high_usd).toBe(3.2);
    expect(est("openrouter image-to-video", { generateAudio: false })).toMatchObject({
      upper_bound: "estimated",
      low_usd: 0.8,
      high_usd: 3.2,
    });
    expect(
      est("openrouter image-to-video", { model: "meta/muse-video-2", generateAudio: false }).reason,
    ).toBe("no_price");
  });

  it("byteplus seedance is priced by its documented model id, legacy names included", () => {
    // The default is the documented id; legacy names price as the id the command sends.
    for (const model of [undefined, "seedance-2.0", "seedance-2.0-pro"]) {
      expect(est("byteplus video", {}, model).expected_usd).toBe(2.992);
    }
    expect(
      est("byteplus video", { resolution: "720p", duration: "5" }, "seedance-2.0-fast")
        .expected_usd,
    ).toBe(0.6);
    expect(est("byteplus video", {}, "some-other-model").reason).toBe("no_price");
    const e = est(
      "byteplus image-to-video",
      { duration: "5", resolution: "720p" },
      "dreamina-seedance-2-0-260128",
    );
    // 720p: expected at the 16:9 example, high at the 4:3 frame (1112x834 vs 1280x720).
    expect(e).toMatchObject({
      status: "estimated",
      upper_bound: "estimated",
      expected_usd: 0.76,
      high_usd: usd6((0.76 * 1112 * 834) / (1280 * 720)),
    });
    // Default 1080p, 8 s: 1.87 / 5 per second; 21:9 (2206x946) is the largest 1080p frame.
    expect(est("byteplus video", {}, "dreamina-seedance-2-0-260128").high_usd).toBe(
      usd6((2.992 * 2206 * 946) / (1920 * 1080)),
    );
    expect(
      est("byteplus video", { resolution: "1080p" }, "dreamina-seedance-2-0-fast-260128").reason,
    ).toBe("no_price");
  });

  // BytePlus's price of one 5 s 16:9 video by resolution, without video input.
  it.each([
    ["2-0-260128", 15, { "480p": 0.35, "720p": 0.76, "1080p": 1.87, "4k": 3.89 }],
    ["2-0-fast-260128", 15, { "480p": 0.28, "720p": 0.6 }],
    ["2-0-mini-260615", 15, { "480p": 0.18, "720p": 0.38 }],
    ["2-5-260628", 30, { "480p": 0.514, "720p": 1.156, "1080p": 2.843, "4k": 4.568 }],
    ["2-5-flash-261115", 30, { "480p": 0.34, "720p": 0.76 }],
    ["2-6-261215", 30, { "720p": 1.264, "1080p": 3.11, "4k": 5.054 }],
    ["2-6-flash-261215", 30, { "480p": 0.25, "720p": 0.508, "1080p": 1.021 }],
  ] as [string, number, Record<string, number>][])(
    "byteplus dreamina-seedance-%s is priced per resolution and second up to %i s",
    (slug, max, prices) => {
      const model = `dreamina-seedance-${slug}`;
      const listed = findBytePlusVideoModel(model);
      expect(listed?.resolutions).toEqual(Object.keys(prices));
      expect(listed?.maxSeconds).toBe(max);
      const at = (o: Record<string, unknown>) => est("byteplus video", o, model);
      for (const [resolution, usd] of Object.entries(prices)) {
        for (const duration of [4, 5, max]) {
          const e = at({ resolution, duration: String(duration) });
          expect(e).toMatchObject({ status: "estimated", upper_bound: "estimated" });
          expect(e.expected_usd).toBeCloseTo((usd / 5) * duration, 5);
          expect(e.high_usd).toBeGreaterThanOrEqual(e.expected_usd as number);
        }
      }
      for (const resolution of ["480p", "720p", "1080p", "4k"]) {
        if (prices[resolution] === undefined) {
          expect(at({ resolution }).reason).toBe("no_price");
        }
      }
      expect(at({ duration: String(max + 1) }).reason).toBe("missing_input");
      expect(at({ duration: "3" }).reason).toBe("missing_input");
      // Without --resolution the estimate uses the tier the command sends.
      const tier = prices["1080p"] ?? (prices["720p"] as number);
      expect(at({}).expected_usd).toBeCloseTo((tier / 5) * 8, 5);
      // --duration -1: the model picks, up to its longest video.
      const auto = at({ duration: "-1", resolution: "720p" });
      expect(auto.low_usd).toBeCloseTo(((prices["720p"] as number) / 5) * 4, 5);
      expect(auto.expected_usd).toBeCloseTo(((prices["720p"] as number) / 5) * max, 5);
    },
  );
});

describe("unpriced commands", () => {
  it("stay unknown with a specific reason, and --max-cost refuses them", () => {
    for (const command of Object.keys(UNPRICED_MEDIA)) {
      const e = est(command, { prompt: "x" });
      expect(e).toMatchObject({ status: "unknown", reason: "no_price", high_usd: null });
      expect(e.detail).toContain(UNPRICED_MEDIA[command]);
      expect(() => checkBudget(e, 10, "estimate")).toThrow(/unknown/);
    }
  });

  it("priced commands are listed", () => {
    const priced = pricedCommands();
    for (const c of [
      "fal image",
      "runway video",
      "minimax generate",
      "atlas video",
      "openai generate",
      "topview run",
    ]) {
      expect(priced).toContain(c);
    }
    expect(priced).not.toContain("leonardo generate");
  });
});

describe("--max-cost", () => {
  it("a proven ceiling passes strict; an estimate needs --cost-policy estimate", () => {
    expect(() => checkBudget(est("runway video", {}), 1, "strict")).not.toThrow();
    expect(() => checkBudget(est("runway video", {}), 0.5, "strict")).toThrow(/exceeds/);
    const gemini = est("gemini generate", { size: "1K" });
    expect(() => checkBudget(gemini, 1, "strict")).toThrow(/not a proven cap/);
    expect(() => checkBudget(gemini, 1, "estimate")).not.toThrow();
  });
});

describe("actual-cost receipts", () => {
  it("an OpenRouter video poll's usage.cost settles the operation", () => {
    const usage = extractUsage({
      id: "job_1",
      status: "completed",
      usage: { cost: 3.2, is_byok: false },
    });
    expect(usage).toMatchObject({ cost_usd: 3.2, sources: { cost_usd: "body.usage.cost" } });
    const receipt = buildCostReceipt({
      operation_id: "openrouter:job_1",
      outcome: "ok",
      provider: "openrouter",
      model: "google/veo-3.1",
      calls: [{ method: "GET", status: 200 }],
      usage: { cost_usd: usage.cost_usd },
      estimate: est("openrouter image-to-video", { duration: "8", resolution: "720p" }),
      at: AT,
    });
    expect(receipt).toMatchObject({
      status: "settled",
      actual_usd: 3.2,
      actual_source: "provider_reported",
      variance_usd: 0,
    });
  });
});
