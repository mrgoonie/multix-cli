/**
 * List prices of the default image and video models of the provider commands
 * `multix generate` routes to (runtime-neutral, no network). Each rate is read
 * from the provider's own pricing page or price API on `last_checked`; the
 * source URL says where. A rate older than MAX_PRICE_AGE_DAYS prices nothing
 * ("stale"), like the speech price list. Models not listed here are
 * "unknown", never $0.
 *
 * Prices are USD per unit for one tier (a resolution, an image size, a
 * duration), "*" when one price covers every tier. Atlas Cloud and Sume are
 * priced from their live price lists instead (see their providers' modules).
 */

import { OMNI_PRICE_PER_M_TOKENS } from "../providers/gemini/omni.js";

export type MediaUnit = "image" | "second" | "video" | "megapixel";

export interface MediaRate {
  /** Stable id: "<provider>/<model>@<tier>". */
  id: string;
  /** Who bills the run (Cloudflare video runs are billed by Replicate). */
  provider: string;
  models: readonly string[];
  unit: MediaUnit;
  /** USD per unit by tier ("*" = any tier). */
  usd: Readonly<Record<string, number>>;
  /** Per-second SKUs for video models that charge less without a soundtrack. */
  usdWithoutAudio?: Readonly<Record<string, number>>;
  /** Date (YYYY-MM-DD) the price was read from `source`. */
  last_checked: string;
  source: string;
  notes?: string;
}

const CHECKED = "2026-12-16";
const SEEDANCE_CHECKED = "2026-12-23";

export const GEMINI_PRICING_PAGE = "https://aistudio.google.com/docs/pricing";
const MINIMAX_PRICING = "https://platform.minimax.io/docs/guides/pricing";
const OPENROUTER_ENDPOINTS = (id: string) => `https://openrouter.ai/api/v1/models/${id}/endpoints`;
const FAL_PAGE = (id: string) => `https://fal.ai/models/${id}`;
const REPLICATE_PAGE = (id: string) => `https://replicate.com/${id}`;
const BYTEPLUS_PRICING = "https://docs.byteplus.com/en/docs/ModelArk/model-pricing";
const RUNWAY_PRICING = "https://docs.dev.runwayml.com/guides/pricing/";
const OPENAI_IMAGE_GUIDE = "https://developers.openai.com/api/docs/guides/image-generation";
const OPENROUTER_VIDEO_MODELS = "https://openrouter.ai/api/v1/videos/models";

/** Gemini Omni video output tokens per second by resolution, from the Gemini pricing page. */
const GEMINI_OMNI_TOKENS_PER_SECOND = { "360p": 1931, "720p": 5792, "1080p": 8688, "4k": 17376 };

/**
 * BytePlus's own Seedance price examples: one 5 s 16:9 video per
 * resolution, without video input, as USD per video. Per second = / 5.
 */
const perSecondOf5s = (perVideo: Readonly<Record<string, number>>): Record<string, number> =>
  Object.fromEntries(Object.entries(perVideo).map(([tier, usd]) => [tier, usd / 5]));

/** One Seedance model at BytePlus's list price, from its 5 s 16:9 example without video input. */
const seedanceRate = (
  slug: string,
  date: string,
  perVideo: Readonly<Record<string, number>>,
  tokenPrice: string,
): MediaRate => ({
  id: `byteplus/dreamina-seedance-${slug}@api`,
  provider: "byteplus",
  models: [`dreamina-seedance-${slug}-${date}`],
  unit: "second",
  usd: perSecondOf5s(perVideo),
  last_checked: SEEDANCE_CHECKED,
  source: BYTEPLUS_PRICING,
  notes: `BytePlus bills video tokens (seconds x width x height x frame rate / 1024) without video input at ${tokenPrice}; the per-second figures are its own 5 s 16:9 price examples, and usage.completion_tokens settles the charge.`,
});

/** Gemini image output tokens per image by size, from the Gemini pricing page. */
const NANO_BANANA_TOKENS = { "1K": 1120, "2K": 1680, "4K": 3780 } as const;
const GEMINI_31_FLASH_IMAGE_TOKENS = { "0.5K": 747, "1K": 1120, "2K": 1680, "4K": 2520 } as const;
/** Gemini 2.5 Flash Image: "Output images up to 1024x1024px consume 1290 tokens". */
const GEMINI_25_FLASH_IMAGE_TOKENS = 1290;

const perImageFromTokens = (
  tokens: Readonly<Record<string, number>>,
  usdPerMillion: number,
): Record<string, number> =>
  Object.fromEntries(
    Object.entries(tokens).map(([size, n]) => [size, Math.round(n * usdPerMillion) / 1e6]),
  );

/** Runway API credits cost $0.01 each. */
const RUNWAY_USD_PER_CREDIT = 0.01;
const credits = (n: number) => Math.round(n * RUNWAY_USD_PER_CREDIT * 1e6) / 1e6;

export const MEDIA_RATES: readonly MediaRate[] = [
  {
    id: "gemini/gemini-omni-1.2-flash@paid-standard",
    provider: "gemini",
    models: ["gemini-omni-1.2-flash", "gemini-omni-1.1-flash"],
    unit: "second",
    usd: perImageFromTokens(GEMINI_OMNI_TOKENS_PER_SECOND, OMNI_PRICE_PER_M_TOKENS.videoOutput),
    last_checked: "2026-12-26",
    source: GEMINI_PRICING_PAGE,
    notes:
      "Video output $12 per 1M tokens, 1931/5792/8688/17376 tokens per second at 360p/720p/1080p/4k; text, image and video input ($1.50 per 1M tokens) is billed on top.",
  },
  {
    id: "gemini/gemini-nano-banana-3@paid-standard",
    provider: "gemini",
    models: ["gemini-nano-banana-3"],
    unit: "image",
    usd: perImageFromTokens({ ...NANO_BANANA_TOKENS, "8K": 11340 }, 30),
    last_checked: "2026-12-26",
    source: GEMINI_PRICING_PAGE,
    notes: "Image output $30 per 1M tokens. Input and text output are billed separately.",
  },
  {
    id: "gemini/gemini-nano-banana-2.1@paid-standard",
    provider: "gemini",
    models: ["gemini-nano-banana-2.1"],
    unit: "image",
    usd: perImageFromTokens(NANO_BANANA_TOKENS, 30),
    last_checked: "2026-12-26",
    source: GEMINI_PRICING_PAGE,
    notes: "Image output $30 per 1M tokens. Input and text output are billed separately.",
  },
  {
    id: "gemini/gemini-3.1-flash-image@paid-standard",
    provider: "gemini",
    models: ["gemini-3.1-flash-image"],
    unit: "image",
    usd: { "0.5K": 0.045, "1K": 0.067, "2K": 0.101, "4K": 0.151 },
    last_checked: CHECKED,
    source: GEMINI_PRICING_PAGE,
    notes:
      "Image output $60 per 1M tokens (747/1120/1680/2520 tokens per 0.5K/1K/2K/4K image); text input $0.50 and text/thinking output $3 per 1M tokens are billed on top.",
  },
  {
    id: "gemini/gemini-2.5-flash-image@paid-standard",
    provider: "gemini",
    models: ["gemini-2.5-flash-image"],
    unit: "image",
    usd: { "*": 0.039 },
    last_checked: CHECKED,
    source: GEMINI_PRICING_PAGE,
    notes:
      "Image output $30 per 1M tokens, 1290 tokens per image up to 1024x1024; input and text output tokens are billed on top.",
  },
  {
    id: "minimax/image-01@api",
    provider: "minimax",
    models: ["image-01", "image-01-live"],
    unit: "image",
    usd: { "*": 0.0035 },
    last_checked: CHECKED,
    source: MINIMAX_PRICING,
  },
  {
    id: "minimax/hailuo-2.3@api",
    provider: "minimax",
    models: ["MiniMax-Hailuo-2.3"],
    unit: "video",
    // Tier: <resolution>@<seconds>. MiniMax lists no 1080P 10 s price.
    usd: { "768P@6": 0.28, "768P@10": 0.56, "1080P@6": 0.49 },
    last_checked: CHECKED,
    source: MINIMAX_PRICING,
  },
  {
    id: "minimax/hailuo-2.3-fast@api",
    provider: "minimax",
    models: ["MiniMax-Hailuo-2.3-Fast"],
    unit: "video",
    usd: { "768P@6": 0.19, "768P@10": 0.32, "1080P@6": 0.33 },
    last_checked: CHECKED,
    source: MINIMAX_PRICING,
  },
  {
    id: "minimax/hailuo-02@api",
    provider: "minimax",
    models: ["MiniMax-Hailuo-02"],
    unit: "video",
    usd: {
      "512P@6": 0.1,
      "512P@10": 0.15,
      "768P@6": 0.28,
      "768P@10": 0.56,
      "1080P@6": 0.49,
    },
    last_checked: CHECKED,
    source: MINIMAX_PRICING,
  },
  {
    id: "openrouter/google/gemini-3.1-flash-image@api",
    provider: "openrouter",
    models: ["google/gemini-3.1-flash-image"],
    unit: "image",
    usd: perImageFromTokens(GEMINI_31_FLASH_IMAGE_TOKENS, 60),
    last_checked: CHECKED,
    source: OPENROUTER_ENDPOINTS("google/gemini-3.1-flash-image"),
    notes: `image_output $60 per 1M tokens on every endpoint, times Google's tokens per image size (${GEMINI_PRICING_PAGE}); prompt and text output tokens are billed on top.`,
  },
  {
    id: "openrouter/google/gemini-2.5-flash-image@api",
    provider: "openrouter",
    models: ["google/gemini-2.5-flash-image"],
    unit: "image",
    usd: { "*": Math.round(GEMINI_25_FLASH_IMAGE_TOKENS * 30) / 1e6 },
    last_checked: CHECKED,
    source: OPENROUTER_ENDPOINTS("google/gemini-2.5-flash-image"),
    notes: `image_output $30 per 1M tokens, 1290 tokens per image up to 1024x1024 (${GEMINI_PRICING_PAGE}); prompt and text output tokens are billed on top.`,
  },
  {
    id: "openai/gpt-image-2@api",
    provider: "openai",
    models: ["gpt-image-2"],
    unit: "image",
    // Tier: <quality>@<size>.
    usd: {
      "low@1024x1024": 0.006,
      "low@1024x1536": 0.005,
      "low@1536x1024": 0.005,
      "medium@1024x1024": 0.053,
      "medium@1024x1536": 0.041,
      "medium@1536x1024": 0.041,
      "high@1024x1024": 0.211,
      "high@1024x1536": 0.165,
      "high@1536x1024": 0.165,
    },
    last_checked: CHECKED,
    source: OPENAI_IMAGE_GUIDE,
    notes:
      "OpenAI's published output cost per gpt-image-2 image ($30 per 1M image output tokens); text input ($5 per 1M) and image input ($8 per 1M) tokens are billed on top.",
  },
  {
    id: "openrouter/meta/muse-video-2@api",
    provider: "openrouter",
    models: ["meta/muse-video-2"],
    unit: "second",
    usd: { "720p": 0.08 },
    last_checked: "2026-12-17",
    source: OPENROUTER_VIDEO_MODELS,
    notes:
      "video_output_seconds_720p costs $0.08 per second. This command only accepts images, so the video_input_seconds SKU does not apply.",
  },
  {
    id: "openrouter/google/veo-3.1@api",
    provider: "openrouter",
    models: ["google/veo-3.1"],
    unit: "second",
    usd: { "720p": 0.4, "1080p": 0.4, "4K": 0.6 },
    usdWithoutAudio: { "720p": 0.2, "1080p": 0.2, "4K": 0.4 },
    last_checked: "2026-12-17",
    source: OPENROUTER_VIDEO_MODELS,
    notes:
      "pricing_skus duration_seconds_with_audio $0.40 (4K $0.60) per second; without audio $0.20 (4K $0.40). Veo 3.1 adds audio unless told not to.",
  },
  seedanceRate(
    "2-0",
    "260128",
    { "480p": 0.35, "720p": 0.76, "1080p": 1.87, "4k": 3.89 },
    "$7.00 per 1M tokens (1080p $7.70, 4K $4.00)",
  ),
  seedanceRate("2-0-fast", "260128", { "480p": 0.28, "720p": 0.6 }, "$5.60 per 1M tokens"),
  seedanceRate("2-0-mini", "260615", { "480p": 0.18, "720p": 0.38 }, "$3.50 per 1M tokens"),
  seedanceRate(
    "2-5",
    "260628",
    { "480p": 0.514, "720p": 1.156, "1080p": 2.843, "4k": 4.568 },
    "$10.70 per 1M tokens (1080p $11.70, 4K $4.70)",
  ),
  seedanceRate("2-5-flash", "261115", { "480p": 0.34, "720p": 0.76 }, "$7.00 per 1M tokens"),
  seedanceRate(
    "2-6",
    "261215",
    { "720p": 1.264, "1080p": 3.11, "4k": 5.054 },
    "$11.70 per 1M tokens (1080p $12.80, 4K $5.20)",
  ),
  seedanceRate(
    "2-6-flash",
    "261215",
    { "480p": 0.25, "720p": 0.508, "1080p": 1.021 },
    "$5.20 (480p), $4.70 (720p) or $4.20 (1080p) per 1M tokens at list price; BytePlus bills 20% less in a launch offer until 2027-01-14 (individual users) or 2027-01-31 (enterprise users)",
  ),
  {
    id: "fal/flux-schnell@api",
    provider: "fal",
    models: ["fal-ai/flux/schnell"],
    unit: "megapixel",
    usd: { "*": 0.003 },
    last_checked: CHECKED,
    source: FAL_PAGE("fal-ai/flux/schnell"),
    notes: "$0.003 per megapixel; images are billed by rounding up to the nearest megapixel.",
  },
  {
    id: "fal/kling-video-v1.6-standard@api",
    provider: "fal",
    models: [
      "fal-ai/kling-video/v1.6/standard/text-to-video",
      "fal-ai/kling-video/v1.6/standard/image-to-video",
    ],
    unit: "second",
    usd: { "*": 0.056 },
    last_checked: CHECKED,
    source: FAL_PAGE("fal-ai/kling-video/v1.6/standard/text-to-video"),
    notes: "fal endpoint billing: $0.056 per second of output (5 or 10 s).",
  },
  {
    id: "replicate/black-forest-labs/flux-schnell@api",
    provider: "replicate",
    models: ["black-forest-labs/flux-schnell"],
    unit: "image",
    usd: { "*": 0.003 },
    last_checked: CHECKED,
    source: REPLICATE_PAGE("black-forest-labs/flux-schnell"),
    notes: "$3 per thousand output images.",
  },
  {
    id: "replicate/prunaai/p-video@api",
    provider: "replicate",
    models: ["prunaai/p-video"],
    unit: "second",
    usd: { "720p": 0.02, "1080p": 0.04, "720p-draft": 0.005, "1080p-draft": 0.01 },
    last_checked: CHECKED,
    source: REPLICATE_PAGE("prunaai/p-video"),
    notes: "Per second of output video; draft mode is cheaper.",
  },
  {
    id: "byteplus/seedream-4-0@api",
    provider: "byteplus",
    models: ["seedream-4-0-250828"],
    unit: "image",
    usd: { "*": 0.03 },
    last_checked: CHECKED,
    source: BYTEPLUS_PRICING,
    notes:
      "Per output image; input images are free. Images not output (e.g. moderated) are not billed.",
  },
  {
    id: "runway/gen4_image@api",
    provider: "runway",
    models: ["gen4_image"],
    unit: "image",
    usd: { "720p": credits(5), "1080p": credits(8) },
    last_checked: CHECKED,
    source: RUNWAY_PRICING,
    notes: "5 credits per 720p image, 8 per 1080p image; one credit is $0.01.",
  },
  {
    id: "runway/gen4_image_turbo@api",
    provider: "runway",
    models: ["gen4_image_turbo"],
    unit: "image",
    usd: { "*": credits(2) },
    last_checked: CHECKED,
    source: RUNWAY_PRICING,
    notes: "2 credits per image at any resolution; one credit is $0.01.",
  },
  {
    id: "runway/gen4.5@api",
    provider: "runway",
    models: ["gen4.5"],
    unit: "second",
    usd: { "*": credits(12) },
    last_checked: CHECKED,
    source: RUNWAY_PRICING,
    notes: "12 credits per second; one credit is $0.01.",
  },
  {
    id: "runway/gen4_turbo@api",
    provider: "runway",
    models: ["gen4_turbo"],
    unit: "second",
    usd: { "*": credits(5) },
    last_checked: CHECKED,
    source: RUNWAY_PRICING,
    notes: "5 credits per second; one credit is $0.01.",
  },
];

/** The rate a provider bills for `model`, if multix has one. */
export function mediaRate(provider: string, model: string): MediaRate | undefined {
  return MEDIA_RATES.find((r) => r.provider === provider && r.models.includes(model));
}
