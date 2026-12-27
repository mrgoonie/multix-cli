/**
 * Configuration-aware rate cards for video (and later image) offerings, read
 * from each provider's own model page. One card = one provider model in one
 * configuration. A dimension the source does not state stays absent from
 * `config`, so `catalog compare` never treats it as matching.
 *
 * fal: the "pricingInfoOverride" text on https://fal.ai/models/<endpoint>
 * (the summary table on fal.ai/pricing shows one blended number per model and
 * is not used). Atlas Cloud: the per-resolution price rows of
 * https://www.atlascloud.ai/pricing/models (our_price, after Atlas's discount;
 * Atlas marks token-billed rows as estimates and bills the final tokens).
 *
 * Kling 4.5 Preview: fal's pricingInfoOverride on each endpoint (2026-12-27),
 * Atlas Cloud's price rows (2026-12-16) for the model (GET /pricing/models,
 * the same figures as the model's README). Atlas flags these models
 * requires_runtime_quote, so its cards are estimates: the price of one request
 * is what Atlas's /model/calculate quotes for the account.
 *
 * OpenRouter's models API lists video models with prompt/completion "0": that
 * is not a price, so OpenRouter video stays unpriced here.
 */

import type { PriceComponent } from "../budget/pricing-catalog.js";
import type { ConfigKey, OfferingConfig, RateCard } from "./catalog-types.js";

const CHECKED = "2026-10-28";
const ROUTED_CHECKED = "2026-12-23";
const falPage = (endpoint: string) => `https://fal.ai/models/${endpoint}`;
const ATLAS_PRICING = "https://www.atlascloud.ai/pricing/models";

const perRun = (usd: number): PriceComponent[] => [{ meter: "requests", usd, per: 1 }];
const perSecond = (usd: number): PriceComponent[] => [
  { meter: "output_video_seconds", usd, per: 1 },
];
const perKTokens = (usd: number): PriceComponent[] => [{ meter: "video_tokens", usd, per: 1000 }];

function card(
  c: Omit<RateCard, "tier" | "currency" | "region" | "last_checked" | "verified" | "windows"> & {
    components: PriceComponent[];
    config_independent?: readonly ConfigKey[];
  },
): RateCard {
  const { components, ...rest } = c;
  return {
    ...rest,
    tier: "api-usage",
    currency: "USD",
    region: "global",
    windows: [{ components }],
    last_checked: CHECKED,
    verified: true,
  };
}

const SEEDANCE_25_FAL = "bytedance/seedance-2.5/text-to-video";
const SEEDANCE_FAL_NOTE =
  "Billed by tokens = height x width x (input video seconds + output seconds) x 24 / 1024; fal's per-second figures (720p ~$0.4730/s with audio) assume 16:9.";

function seedanceFal(resolution: string, usdPerK: number): RateCard {
  return card({
    id: `fal/seedance-2.5-t2v-${resolution}@api`,
    provider: "fal",
    models: [SEEDANCE_25_FAL],
    family: "seedance-2.5",
    task: "video",
    // Billed by tokens; fal: "generate_audio does not change your token count".
    config: { resolution },
    config_independent: ["audio"],
    basis: "list",
    token_fps: 24,
    components: perKTokens(usdPerK),
    source: falPage(SEEDANCE_25_FAL),
    notes: SEEDANCE_FAL_NOTE,
  });
}

const SEEDANCE_25_ATLAS = "bytedance/seedance-2.5/text-to-video";

function seedanceAtlas(resolution: string, usdPerS: number, officialPerS: number): RateCard {
  return {
    ...card({
      id: `atlas/seedance-2.5-t2v-${resolution}@api`,
      provider: "atlas",
      models: [SEEDANCE_25_ATLAS],
      family: "seedance-2.5",
      task: "video",
      // Atlas does not say whether its per-second estimate includes audio.
      config: { resolution },
      basis: "estimated",
      components: perSecond(usdPerS),
      source: ATLAS_PRICING,
      notes: `Atlas price after its 25% discount (list $${officialPerS}/s); an estimate from video tokens, the final charge uses the tokens the task used.`,
    }),
    last_checked: ROUTED_CHECKED,
  };
}

function klingFal(
  endpoint: string,
  tier: "pro" | "standard",
  prices: { off: number; on: number; voice: number },
): RateCard[] {
  const base = {
    provider: "fal",
    models: [endpoint],
    family: `kling-v3-${tier}`,
    task: endpoint.endsWith("image-to-video") ? ("image-to-video" as const) : ("video" as const),
    basis: "list" as const,
    source: falPage(endpoint),
  };
  const slug = endpoint.replace(/^fal-ai\/kling-video\/v3\//, "").replace(/\//g, "-");
  const variant = (id: string, config: OfferingConfig, usd: number): RateCard =>
    card({ ...base, id: `fal/kling-v3-${slug}-${id}@api`, config, components: perSecond(usd) });
  return [
    variant("audio-off", { audio: false }, prices.off),
    variant("audio-on", { audio: true }, prices.on),
    variant("voice-control", { audio: true, variant: "voice-control" }, prices.voice),
  ];
}

function kling4k(endpoint: string): RateCard {
  return card({
    id: `fal/kling-v3-4k-${endpoint.endsWith("image-to-video") ? "i2v" : "t2v"}@api`,
    provider: "fal",
    models: [endpoint],
    family: "kling-v3-4k",
    task: endpoint.endsWith("image-to-video") ? "image-to-video" : "video",
    config: { resolution: "4k" },
    config_independent: ["audio"],
    basis: "list",
    components: perSecond(0.42),
    source: falPage(endpoint),
  });
}

const ATLAS_QUOTED =
  "Atlas quotes the final price of each request at submit time (requires_runtime_quote); this is its listed price, not a cap.";

/** Atlas Cloud Kling v3: per second of output, with and without sound. */
function klingAtlas(
  tier: "pro" | "std" | "4k",
  operation: "text-to-video" | "image-to-video",
  prices: { off: number; on: number },
): RateCard[] {
  const model = `kwaivgi/kling-v3.0-${tier}/${operation}`;
  const variant = (id: string, config: OfferingConfig, usd: number): RateCard => ({
    ...card({
      id: `atlas/kling-v3-${tier}-${operation}${id}@api`,
      provider: "atlas",
      models: [model],
      family: tier === "std" ? "kling-v3-standard" : `kling-v3-${tier}`,
      task: operation === "image-to-video" ? "image-to-video" : "video",
      config,
      basis: "estimated",
      components: perSecond(usd),
      source: ATLAS_PRICING,
      notes: ATLAS_QUOTED,
      ...(tier === "4k" ? { config_independent: ["audio"] as const } : {}),
    }),
    last_checked: ROUTED_CHECKED,
  });
  if (tier === "4k") return [variant("", { resolution: "4k" }, prices.on)];
  return [
    variant("-audio-off", { audio: false }, prices.off),
    variant("-audio-on", { audio: true }, prices.on),
  ];
}

/** Tripo H3.1 at standard textures and geometry: one flat price per model. */
function tripo(
  provider: "fal" | "atlas" | "wavespeed",
  operation: "text-to-3d" | "image-to-3d",
  usd: number,
): RateCard {
  const model = provider === "atlas" ? `tripo-h3.1/${operation}` : `tripo3d/h3.1/${operation}`;
  return {
    ...card({
      id: `${provider}/tripo-h3.1-${operation}@api`,
      provider,
      models: [model],
      family: "tripo-h3.1",
      task: "3d",
      config: {},
      basis: provider === "atlas" ? "estimated" : "list",
      components: perRun(usd),
      source:
        provider === "fal"
          ? falPage(model)
          : provider === "atlas"
            ? ATLAS_PRICING
            : `https://wavespeed.ai/models/${model}`,
      notes: `Standard textures and geometry, no quads; other settings have other prices.${provider === "atlas" ? ` ${ATLAS_QUOTED}` : ""}`,
    }),
    last_checked: ROUTED_CHECKED,
  };
}

const FAL_PREVIEW_CHECKED = "2026-12-27";
const KLING_PREVIEW_CHECKED = "2026-12-16";
const KLING_PREVIEW_FAMILY = "kling-v4.5-preview";
const ATLAS_KLING_PREVIEW_NOTE =
  "Atlas price after its 30% discount, billed per second of the requested duration; Atlas quotes the final price of each request at submit time (requires_runtime_quote), and an account discount can lower it.";

/** fal Kling 4.5 Preview: 480p (Draft Mode) and 1080p per second of output. */
function klingPreviewFal(
  operation: "text-to-video" | "image-to-video" | "reference-to-video",
): RateCard[] {
  const endpoint = `kling/v4.5-preview/${operation}`;
  return (["480p", "1080p"] as const).map((resolution) => ({
    ...card({
      id: `fal/kling-v4.5-preview-${operation}-${resolution}@api`,
      provider: "fal",
      models: [endpoint],
      family: KLING_PREVIEW_FAMILY,
      task: operation === "text-to-video" ? "video" : "image-to-video",
      config: { resolution },
      basis: "list",
      components: perSecond(resolution === "480p" ? 0.066 : 0.246),
      source: falPage(endpoint),
      ...(resolution === "480p"
        ? {
            notes:
              "Draft Mode. Converting the draft to 1080p with kling/v4.5-preview/draft-to-video is a separate request, billed $0.246 per second of the draft.",
          }
        : {}),
    }),
    last_checked: FAL_PREVIEW_CHECKED,
  }));
}

/** Atlas Cloud Kling 4.5 Preview: the per-resolution rows of its price list. */
function klingPreviewAtlas(
  operation: "text-to-video" | "image-to-video" | "draft-complete",
  prices: Partial<Record<"480p" | "1080p", number>>,
): RateCard[] {
  const model = `kwaivgi/kling-v4.5-preview/${operation}`;
  return Object.entries(prices).map(([resolution, usd]) => ({
    ...card({
      id: `atlas/kling-v4.5-preview-${operation}-${resolution}@api`,
      provider: "atlas",
      models: [model],
      family: KLING_PREVIEW_FAMILY,
      task:
        operation === "image-to-video"
          ? "image-to-video"
          : operation === "draft-complete"
            ? "video-edit"
            : "video",
      config: { resolution },
      basis: "estimated",
      components: perSecond(usd as number),
      source: `https://www.atlascloud.ai/models/${model}`,
      notes:
        operation === "draft-complete"
          ? `${ATLAS_KLING_PREVIEW_NOTE} Billed for the draft's duration, which the request does not state.`
          : ATLAS_KLING_PREVIEW_NOTE,
    }),
    last_checked: KLING_PREVIEW_CHECKED,
  }));
}

/** fal draft-to-video: 1080p per second of the draft being converted. */
const KLING_PREVIEW_FAL_DRAFT: RateCard = {
  ...card({
    id: "fal/kling-v4.5-preview-draft-to-video-1080p@api",
    provider: "fal",
    models: ["kling/v4.5-preview/draft-to-video"],
    family: KLING_PREVIEW_FAMILY,
    task: "video-edit",
    config: { resolution: "1080p" },
    basis: "list",
    components: perSecond(0.246),
    source: falPage("kling/v4.5-preview/draft-to-video"),
    notes:
      "Billed per second of the draft being converted; the request names only the draft_id, so its length is the draft's.",
  }),
  last_checked: FAL_PREVIEW_CHECKED,
};

/** Kling 4.5 Preview cards, kept apart so the cost estimator can read them. */
export const KLING_PREVIEW_RATE_CARDS: readonly RateCard[] = [
  ...klingPreviewFal("text-to-video"),
  ...klingPreviewFal("image-to-video"),
  ...klingPreviewFal("reference-to-video"),
  KLING_PREVIEW_FAL_DRAFT,
  ...klingPreviewAtlas("text-to-video", { "480p": 0.06006, "1080p": 0.22386 }),
  ...klingPreviewAtlas("image-to-video", { "480p": 0.06006, "1080p": 0.22386 }),
  ...klingPreviewAtlas("draft-complete", { "1080p": 0.22386 }),
];

export const RATE_CARDS: readonly RateCard[] = [
  seedanceFal("480p", 0.0214),
  seedanceFal("720p", 0.0214),
  seedanceFal("1080p", 0.0234),
  seedanceAtlas("480p", 0.1309800375, 0.17464005),
  seedanceAtlas("720p", 0.2816775, 0.37557),
  seedanceAtlas("1080p", 0.6971518125, 0.92953575),
  ...klingFal("fal-ai/kling-video/v3/pro/text-to-video", "pro", {
    off: 0.112,
    on: 0.168,
    voice: 0.196,
  }),
  ...klingFal("fal-ai/kling-video/v3/pro/image-to-video", "pro", {
    off: 0.112,
    on: 0.168,
    voice: 0.196,
  }),
  ...klingFal("fal-ai/kling-video/v3/standard/text-to-video", "standard", {
    off: 0.084,
    on: 0.126,
    voice: 0.154,
  }),
  ...klingFal("fal-ai/kling-video/v3/standard/image-to-video", "standard", {
    off: 0.084,
    on: 0.126,
    voice: 0.154,
  }),
  kling4k("fal-ai/kling-video/v3/4k/text-to-video"),
  kling4k("fal-ai/kling-video/v3/4k/image-to-video"),
  ...KLING_PREVIEW_RATE_CARDS,
  ...(["text-to-video", "image-to-video"] as const).flatMap((operation) => [
    ...klingAtlas("pro", operation, { off: 0.0952, on: 0.1428 }),
    ...klingAtlas("std", operation, { off: 0.0714, on: 0.1071 }),
    ...klingAtlas("4k", operation, { off: 0.357, on: 0.357 }),
  ]),
  tripo("fal", "text-to-3d", 0.2),
  tripo("fal", "image-to-3d", 0.3),
  tripo("wavespeed", "text-to-3d", 0.24),
  tripo("wavespeed", "image-to-3d", 0.36),
];

/**
 * Atlas Cloud's Tripo H3.1 prices, for a caller without Atlas's live 3D price
 * list (the server). Kept out of RATE_CARDS: the CLI catalogue adds the live rows.
 */
export const ATLAS_TRIPO_RATE_CARDS: readonly RateCard[] = [
  tripo("atlas", "text-to-3d", 0.22),
  tripo("atlas", "image-to-3d", 0.22),
];

/**
 * Frame size of a named resolution at an aspect ratio, as the provider's own
 * worked examples give it. Unknown pairs return undefined (no guessing).
 */
const FRAME_SIZES: Readonly<Record<string, readonly [number, number]>> = {
  "480p@16:9": [864, 496],
  "720p@16:9": [1280, 720],
  "1080p@16:9": [1920, 1080],
};

export function frameSize(
  resolution: string,
  aspect: string,
): readonly [number, number] | undefined {
  return FRAME_SIZES[`${resolution}@${aspect}`];
}
