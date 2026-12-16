/**
 * Pre-flight price of `topview run <route> --input <json>` (runtime-neutral,
 * no network) from the public API Platform catalog (GET /platform/v1/models,
 * the `saleUnitUsd` of each offer), which the CLI caches. Only the per-second
 * video and per-image routes are priced, and only from what the body states
 * (or the route's documented API default): the catalog row whose spec matches
 * the resolution (and quality / mode), times the seconds or images. Seedance
 * routes are billed by completion tokens and stay unknown, and so does a run
 * with a reference video, whose input seconds are billed but not known.
 * TopView quotes the final amount when the prediction is created and reports
 * it as `charged_usd`, which the run's receipt records, so the high end here
 * is an estimate, never a proven cap.
 */

import type { CostEstimate, UnitRange } from "../../budget/cost-estimate.js";
import type { PriceMeter } from "../../budget/pricing-catalog.js";
import { PLATFORM_ROUTES, TOPVIEW_PLATFORM_PRICING_LINK } from "./models.js";
import type { PlatformCatalogModel, PlatformOfferPrice } from "./types.js";

export interface TopviewPriceSnapshot {
  url: string;
  fetched_at: string;
  models: PlatformCatalogModel[];
}

/** A cached catalog older than this prices nothing (TopView revises its list). */
export const TOPVIEW_PRICES_MAX_AGE_MS = 24 * 3_600_000;
const REFRESH_HINT = "run `multix topview models --refresh`";

/**
 * Defaults the API applies when the body leaves a field out, from the route
 * docs (https://platform.topview.ai/llms-full.txt, read 2026-12-16). Wan 3.0
 * documents no API default, so its body must say.
 */
const API_DEFAULTS: Readonly<Record<string, { resolution?: string; duration?: number }>> = {
  "Topview T1": { resolution: "720p", duration: 5 },
  "MiniMax H3": { resolution: "768P", duration: 5 },
};

type Body = Record<string, unknown>;

function record(v: unknown): Body | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Body) : undefined;
}

function text(v: unknown): string | undefined {
  if (typeof v === "number") return String(v);
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

const usd6 = (n: number) => Math.round(n * 1e6) / 1e6;

function unknown(model: string, at: Date, reason: string, detail: string): CostEstimate {
  return {
    status: "unknown",
    reason,
    detail: `Cannot price topview run: ${detail}`,
    currency: "USD",
    provider: "topview",
    model,
    low_usd: null,
    expected_usd: null,
    high_usd: null,
    upper_bound: "none",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: {},
    assumptions: [],
    at: at.toISOString(),
  };
}

/** Media items of a content-family body (`content[].type`). */
function contentItems(body: Body, type: string): number {
  const content = Array.isArray(body.content) ? body.content : [];
  return content.filter((c) => record(c)?.type === type).length;
}

/** Media items of an input-parameters body (`input.media[].type`, Wan 3.0). */
function inputMedia(body: Body, type: string): number {
  const media = record(body.input)?.media;
  return Array.isArray(media) ? media.filter((m) => record(m)?.type === type).length : 0;
}

const PIXEL_SIZE = /^\d+\s*x\s*\d+$/i;

/** The offer whose spec matches every stated key (case-insensitive strings). */
function matches(offer: PlatformOfferPrice, want: Record<string, string | boolean>): boolean {
  return Object.entries(want).every(([k, v]) => {
    if (!(k in offer.spec)) return true;
    const have = offer.spec[k];
    return typeof v === "string" ? String(have).toLowerCase() === v.toLowerCase() : have === v;
  });
}

function price(offer: PlatformOfferPrice | undefined): number | undefined {
  const n = Number(offer?.saleUnitUsd);
  const size = offer?.unitSize === undefined ? 1 : Number(offer.unitSize);
  return Number.isFinite(n) && n >= 0 && size > 0 ? n / size : undefined;
}

export function estimateTopviewCost(input: {
  route?: string;
  body?: Record<string, unknown>;
  prices?: TopviewPriceSnapshot;
  at?: Date;
}): CostEstimate {
  const at = input.at ?? new Date();
  const route = input.route?.trim() ?? "";
  const spec = PLATFORM_ROUTES.find((r) => r.route === route);
  if (!spec) {
    return unknown(
      route,
      at,
      "missing_input",
      `name a verified route (${REFRESH_HINT} lists them)`,
    );
  }
  const body = input.body;
  if (!body) {
    return unknown(route, at, "missing_input", "--input must be inline JSON or a readable @file");
  }
  const prices = input.prices;
  if (!prices) {
    return unknown(
      route,
      at,
      "no_price",
      `the TopView price catalog is not cached; ${REFRESH_HINT}`,
    );
  }
  const fetched = Date.parse(prices.fetched_at);
  if (!(at.getTime() - fetched <= TOPVIEW_PRICES_MAX_AGE_MS)) {
    return unknown(
      route,
      at,
      "stale",
      `the cached TopView catalog (fetched ${prices.fetched_at}) is older than 24h; ${REFRESH_HINT}`,
    );
  }
  const model = prices.models.find(
    (m) => m.displayName.trim().toLowerCase() === spec.catalogName.toLowerCase(),
  );
  if (!model) {
    return unknown(route, at, "no_price", `the TopView catalog has no ${spec.catalogName} entry`);
  }
  if (model.offers.some((o) => o.componentCode === "completion_tokens")) {
    return unknown(
      route,
      at,
      "no_price",
      `${spec.catalogName} is billed by completion tokens, which TopView counts only after the run`,
    );
  }
  const params = spec.family === "input-parameters" ? (record(body.parameters) ?? {}) : body;
  const defaults = API_DEFAULTS[spec.catalogName] ?? {};
  const assumptions: string[] = [
    "TopView quotes the final amount when the prediction is created and reports it as charged_usd.",
  ];
  let meter: PriceMeter;
  let units: UnitRange;
  let main: PlatformOfferPrice | undefined;
  let extraUsd = { low: 0, high: 0 };

  if (spec.category === "image") {
    // `size` is an alias of `aspect_ratio`, so WxH pixels may come through either.
    const sizeIsPixels = [params.size, params.aspect_ratio].some((v) =>
      PIXEL_SIZE.test(text(v) ?? ""),
    );
    // "Pixel dimensions use the published 4k price tier regardless of the resolution hint."
    const resolution = sizeIsPixels ? "4k" : text(params.resolution);
    const rawQuality = text(params.quality);
    // "auto ... uses the published high quality price tier".
    const quality = rawQuality === "auto" ? "high" : rawQuality;
    if (!resolution || !quality) {
      return unknown(
        route,
        at,
        "missing_input",
        "set resolution and quality in --input to price it",
      );
    }
    const n = params.n === undefined ? 1 : Number(params.n);
    if (!Number.isInteger(n) || n < 1 || n > 4) {
      return unknown(route, at, "missing_input", "n must be 1 to 4");
    }
    const mode = route.endsWith("/edit") ? "imageToImage" : "textToImage";
    main = model.offers.find(
      (o) => o.componentCode === "generated_images" && matches(o, { mode, quality, resolution }),
    );
    meter = "output_images";
    units = { low: n, expected: n, high: n };
    assumptions.push(`${n} image(s) at ${resolution}, quality ${quality} (${mode}).`);
  } else {
    const resolution = text(params.resolution) ?? defaults.resolution;
    const durationRaw = params.duration ?? defaults.duration;
    const duration = Number(durationRaw);
    if (!resolution || durationRaw === undefined) {
      return unknown(
        route,
        at,
        "missing_input",
        "set resolution and duration in --input to price it",
      );
    }
    if (!Number.isInteger(duration) || duration < 1) {
      return unknown(
        route,
        at,
        "missing_input",
        "duration -1 (automatic) or a non-integer length has no price up front",
      );
    }
    if (contentItems(body, "video_url") + inputMedia(body, "reference_video") > 0) {
      // Topview T1 (and Wan) bill reference video seconds on top of the output, and the body has no length.
      return unknown(
        route,
        at,
        "missing_input",
        "a reference video's seconds are billed on top of the output, and its length is not known up front",
      );
    }
    const want = { resolution, referenceVideo: false };
    main = model.offers.find((o) => o.componentCode === "video_seconds" && matches(o, want));
    meter = "output_video_seconds";
    units = { low: duration, expected: duration, high: duration };
    assumptions.push(`${duration} s at ${resolution}.`);
    const refOffer = model.offers.find(
      (o) => o.componentCode === "reference_images" && matches(o, want),
    );
    const refUsd = price(refOffer);
    const images = contentItems(body, "image_url") + inputMedia(body, "reference_image");
    if (refOffer && refUsd !== undefined && images > 0) {
      const free = Number(refOffer.spec.freeReferenceImages ?? 0) || 0;
      const billable = Math.max(0, images - free);
      // A first frame may not count as a reference image: the low end leaves them out.
      extraUsd = { low: 0, high: billable * refUsd };
      if (billable > 0) {
        assumptions.push(
          `Up to ${billable} reference image(s) beyond the ${free} included, at $${refUsd} each.`,
        );
      }
    }
  }
  const unit = price(main);
  if (main === undefined || unit === undefined) {
    return unknown(
      route,
      at,
      "no_price",
      `the TopView catalog has no ${spec.catalogName} price for this resolution / quality`,
    );
  }
  return {
    status: "estimated",
    currency: "USD",
    provider: "topview",
    model: route,
    low_usd: usd6(unit * units.low + extraUsd.low),
    expected_usd: usd6(unit * units.expected + extraUsd.high),
    high_usd: usd6(unit * units.high + extraUsd.high),
    upper_bound: "estimated",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: { [meter]: units },
    rate: {
      id: `topview/${spec.catalogName}@platform`,
      tier: "api",
      components: [{ meter, usd: unit, per: 1 }],
      last_checked: prices.fetched_at,
      source: prices.url,
      notes: `saleUnitUsd from the public API Platform catalog; see ${TOPVIEW_PLATFORM_PRICING_LINK}.`,
    },
    assumptions,
    at: at.toISOString(),
  };
}
