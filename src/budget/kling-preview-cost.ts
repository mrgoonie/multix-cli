/**
 * Pre-flight prices of Kling 4.5 Preview runs on fal (`fal run`) and Atlas
 * Cloud (`atlas run`), runtime-neutral (no network). Each endpoint is checked
 * against its provider schema (inputs, defaults, duration and resolution
 * bounds) before it is priced from the Kling 4.5 Preview rate cards.
 *
 * - fal bills its list price per second of output: a set (or default)
 *   duration gives a proven ceiling.
 * - Atlas quotes each request at submit time (requires_runtime_quote). With a
 *   quote from Atlas's own /model/calculate (read by the CLI with the caller's
 *   key) the estimate is that quote; without one, its listed per-second price
 *   is an estimate, not a cap.
 * - A draft completion (fal draft-to-video, Atlas draft-complete) is billed for
 *   the draft's duration, which the request does not state: unknown unless
 *   Atlas quoted it. A 480p draft's estimate names the completion's price as a
 *   separate charge; multix never submits the completion itself.
 */

import type { RateCard } from "../catalog/catalog-types.js";
import { KLING_PREVIEW_RATE_CARDS } from "../catalog/rate-cards.js";
import { ValidationError } from "../core/errors.js";
import type { CostEstimate } from "./cost-estimate.js";
import { resolveRate } from "./pricing-catalog.js";

export type KlingPreviewOperation =
  | "text-to-video"
  | "image-to-video"
  | "reference-to-video"
  | "draft-completion";

export interface KlingPreviewEndpoint {
  provider: "fal" | "atlas";
  model: string;
  operation: KlingPreviewOperation;
  /** multix command that runs it. */
  command: "fal run" | "atlas run";
  resolutions: readonly string[];
  /** Fields the request must set. */
  required: readonly string[];
  /** At least one of these must be set (image-to-video: a first or a last frame). */
  required_any?: readonly string[];
  /** Fields the endpoint takes from the draft and rejects in the request. */
  rejected?: readonly string[];
  /** fal accepts duration null (length read from the prompt). */
  duration_nullable?: boolean;
  /** The endpoint that converts a 480p draft of this one to 1080p. */
  completion?: string;
}

/** Duration bounds and default of every Kling 4.5 Preview generation endpoint (both providers). */
export const KLING_PREVIEW_DURATION = { min: 3, max: 45, default: 10 } as const;
const DEFAULT_RESOLUTION = "1080p";
const DRAFT_RESOLUTION = "480p";

const FAL_DRAFT = "kling/v4.5-preview/draft-to-video";
const ATLAS_DRAFT = "kwaivgi/kling-v4.5-preview/draft-complete";
const DRAFT_FIELDS = ["prompt", "image", "last_image", "duration", "aspect_ratio"] as const;

export const KLING_PREVIEW_ENDPOINTS: readonly KlingPreviewEndpoint[] = [
  {
    provider: "fal",
    model: "kling/v4.5-preview/text-to-video",
    operation: "text-to-video",
    command: "fal run",
    resolutions: ["480p", "1080p"],
    required: ["prompt"],
    duration_nullable: true,
    completion: FAL_DRAFT,
  },
  {
    provider: "fal",
    model: "kling/v4.5-preview/image-to-video",
    operation: "image-to-video",
    command: "fal run",
    resolutions: ["480p", "1080p"],
    required: [],
    required_any: ["start_image_url", "end_image_url"],
    duration_nullable: true,
    completion: FAL_DRAFT,
  },
  {
    provider: "fal",
    model: "kling/v4.5-preview/reference-to-video",
    operation: "reference-to-video",
    command: "fal run",
    resolutions: ["480p", "1080p"],
    required: ["prompt", "image_urls"],
    duration_nullable: true,
    completion: FAL_DRAFT,
  },
  {
    provider: "fal",
    model: FAL_DRAFT,
    operation: "draft-completion",
    command: "fal run",
    resolutions: ["1080p"],
    required: ["draft_id"],
    rejected: ["duration", "resolution"],
  },
  {
    provider: "atlas",
    model: "kwaivgi/kling-v4.5-preview/text-to-video",
    operation: "text-to-video",
    command: "atlas run",
    resolutions: ["480p", "1080p"],
    required: ["prompt"],
    completion: ATLAS_DRAFT,
  },
  {
    provider: "atlas",
    model: "kwaivgi/kling-v4.5-preview/image-to-video",
    operation: "image-to-video",
    command: "atlas run",
    resolutions: ["480p", "1080p"],
    required: [],
    required_any: ["image", "last_image"],
    completion: ATLAS_DRAFT,
  },
  {
    provider: "atlas",
    model: ATLAS_DRAFT,
    operation: "draft-completion",
    command: "atlas run",
    resolutions: ["1080p"],
    required: ["draft_id"],
    rejected: DRAFT_FIELDS,
  },
];

export function klingPreviewEndpoint(model: string | undefined): KlingPreviewEndpoint | undefined {
  // Match the same leading slash normalization as fal's submitPath.
  const id = model?.trim();
  const falId = id?.replace(/^\/+/, "");
  return KLING_PREVIEW_ENDPOINTS.find((e) => e.model === (e.provider === "fal" ? falId : id));
}

/** The endpoint `command <model>` runs, when it is a Kling 4.5 Preview endpoint of that command. */
export function klingPreviewRun(
  command: string,
  model: string | undefined,
): KlingPreviewEndpoint | undefined {
  const e = klingPreviewEndpoint(model);
  return e && e.command === command ? e : undefined;
}

/** Atlas's own price for one request (POST /model/calculate), for the caller's account. */
export interface AtlasQuote {
  /** What Atlas would charge, account discount applied. */
  price: number;
  /** List price before the discount, when Atlas returns it. */
  origin_price?: number;
  /** Atlas marks token-billed prices as estimates. */
  estimated: boolean;
  /** When the quote was read (ISO 8601). */
  quoted_at: string;
}

/** Why no Atlas quote could be read (no key, dry run, request failed); never a key. */
export interface AtlasQuoteFailure {
  error: string;
}

export interface KlingPreviewEstimateInput {
  command: string;
  model: string;
  /** The request body (`--input`), or undefined when it could not be read. */
  input?: Record<string, unknown>;
  quote?: AtlasQuote | AtlasQuoteFailure;
  /** Rate cards to price from (tests); defaults to the shipped Kling 4.5 Preview cards. */
  cards?: readonly RateCard[];
  at?: Date;
}

const fmt = (n: number) => `$${Number(n.toFixed(6))}`;
const round = (n: number) => Math.round(n * 1e6) / 1e6;

function unknown(
  e: { provider: string; model: string },
  at: Date,
  reason: string,
  detail: string,
  assumptions: string[] = [],
): CostEstimate {
  return {
    status: "unknown",
    reason,
    detail,
    currency: "USD",
    provider: e.provider,
    model: e.model,
    low_usd: null,
    expected_usd: null,
    high_usd: null,
    upper_bound: "none",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: {},
    assumptions,
    at: at.toISOString(),
  };
}

type Checked =
  | { ok: true; resolution: string; seconds: number | null; defaulted: string[] }
  | { ok: false; reason: "missing_input" | "unsupported"; detail: string };

const isSet = (v: unknown) => v !== undefined && v !== null && v !== "";

const bindings = (prompt: string) =>
  new Set(Array.from(prompt.matchAll(/@(?:Image|image_)([0-9]+)/g), (m) => Number(m[1])));

function referenceError({
  prompt,
  image_urls: images,
  aspect_ratio,
  enable_safety_checker,
  ...other
}: Record<string, unknown>): string | undefined {
  if (typeof prompt !== "string" || !prompt.trim()) return "A non-empty prompt is required";
  const chars = Array.from(prompt);
  const otherChars = chars.filter((c) => c.charCodeAt(0) > 127).length;
  if ((chars.length - otherChars) * 22 + otherChars * 52 > 52000 * 22)
    return "prompt exceeds Kling's 52000 English / 22000 other character limit";
  if (!Array.isArray(images) || images.length < 1 || images.length > 9)
    return "image_urls must contain 1–9 ordered reference images";
  for (const [i, url] of images.entries()) {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url) || !URL.canParse(url))
      return `image_urls[${i}] must be an HTTP(S) image URL`;
  }
  for (const n of bindings(prompt)) {
    if (n < 1 || n > images.length)
      return `@Image${n} is out of range for ${images.length} reference images (1-based)`;
  }
  if (
    aspect_ratio !== undefined &&
    !["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].includes(aspect_ratio as string)
  )
    return "Unsupported reference-to-video aspect_ratio";
  if (enable_safety_checker !== undefined && typeof enable_safety_checker !== "boolean")
    return "enable_safety_checker must be boolean";
  if (other.resolution === null) return "resolution must be 480p or 1080p";
  if ("start_image_url" in other || "end_image_url" in other)
    return "Use image-to-video for exact start or end frames, without image_urls";
  return undefined;
}

/** Check a request body against the endpoint's schema; never throws. */
export function checkKlingPreviewInput(
  e: KlingPreviewEndpoint,
  input: Record<string, unknown>,
  at = new Date(),
): Checked {
  const missing = e.required.filter((f) => !isSet(input[f]));
  if (e.required_any && !e.required_any.some((f) => isSet(input[f]))) {
    missing.push(e.required_any.join(" or "));
  }
  if (missing.length) {
    return { ok: false, reason: "missing_input", detail: `${e.model} needs ${missing.join(", ")}` };
  }
  if (e.provider === "fal") {
    if (e.operation === "reference-to-video") {
      const detail = referenceError(input);
      if (detail) return { ok: false, reason: "unsupported", detail };
    } else if (input.image_urls !== undefined) {
      return {
        ok: false,
        reason: "unsupported",
        detail: "Use kling/v4.5-preview/reference-to-video for image_urls",
      };
    }
    if (e.operation === "draft-completion") {
      if (typeof input.draft_id !== "string" || !input.draft_id.trim())
        return { ok: false, reason: "missing_input", detail: "Expected a non-empty draft_id" };
      const expiry = input.draft_expires_at;
      if (expiry !== undefined && expiry !== null) {
        if (typeof expiry !== "number" || !Number.isSafeInteger(expiry))
          return {
            ok: false,
            reason: "unsupported",
            detail: "draft_expires_at must be a Unix timestamp in milliseconds",
          };
        if (expiry <= at.getTime())
          return {
            ok: false,
            reason: "unsupported",
            detail: "This fal draft has expired and cannot be converted",
          };
      }
    }
  }
  const rejected = (e.rejected ?? []).filter(
    (f) => input[f] !== undefined && !(f === "resolution" && input[f] === DEFAULT_RESOLUTION),
  );
  if (rejected.length) {
    return {
      ok: false,
      reason: "unsupported",
      detail: `${e.model} takes ${rejected.join(", ")} from the draft; remove ${rejected.length > 1 ? "them" : "it"} from the request`,
    };
  }
  const defaulted: string[] = [];
  const resolution = input.resolution ?? DEFAULT_RESOLUTION;
  if (input.resolution === undefined) defaulted.push(`resolution ${DEFAULT_RESOLUTION}`);
  if (typeof resolution !== "string" || !e.resolutions.includes(resolution)) {
    return {
      ok: false,
      reason: "unsupported",
      detail: `${e.model} offers resolution ${e.resolutions.join(" or ")}, not ${JSON.stringify(resolution)}`,
    };
  }
  if (e.operation === "draft-completion") return { ok: true, resolution, seconds: null, defaulted };
  const d = input.duration;
  if (d === undefined) {
    defaulted.push(`duration ${KLING_PREVIEW_DURATION.default} s`);
    return { ok: true, resolution, seconds: KLING_PREVIEW_DURATION.default, defaulted };
  }
  if (d === null && e.duration_nullable) return { ok: true, resolution, seconds: null, defaulted };
  const { min, max } = KLING_PREVIEW_DURATION;
  if (!(typeof d === "number" && Number.isInteger(d) && d >= min && d <= max)) {
    return {
      ok: false,
      reason: "unsupported",
      detail: `${e.model} takes duration as a whole number of seconds from ${min} to ${max}${e.duration_nullable ? " (or null)" : ""}, got ${JSON.stringify(d)}`,
    };
  }
  return { ok: true, resolution, seconds: d, defaulted };
}

/** Guard uncapped submissions too. Only the new operation, mixed modes and draft conversion need the stricter checks. */
export function assertFalKlingInput(e: KlingPreviewEndpoint, input: Record<string, unknown>): void {
  if (
    e.operation !== "reference-to-video" &&
    e.operation !== "draft-completion" &&
    input.image_urls === undefined
  )
    return;
  const check = checkKlingPreviewInput(e, input);
  if (!check.ok) throw new ValidationError(check.detail);
}

type Rate =
  | { ok: true; card: RateCard; usd_per_s: number }
  | { ok: false; reason: string; detail: string };

function perSecond(
  provider: string,
  model: string,
  resolution: string,
  at: Date,
  cards: readonly RateCard[],
): Rate {
  const card = cards.find(
    (c) =>
      c.provider === provider && c.models.includes(model) && c.config.resolution === resolution,
  );
  if (!card) {
    return { ok: false, reason: "no_price", detail: `No ${resolution} price on file for ${model}` };
  }
  const lookup = resolveRate(provider, model, at, [card]);
  if (!lookup.ok) return { ok: false, reason: lookup.reason, detail: lookup.detail };
  const c = lookup.rate.components.find((x) => x.meter === "output_video_seconds");
  if (!c) return { ok: false, reason: "no_price", detail: `No per-second price for ${model}` };
  return { ok: true, card, usd_per_s: c.usd / c.per };
}

export interface KlingPreviewDraftPlan {
  seconds: number;
  draft_usd: number;
  /** Converting the draft to 1080p: a separate request, billed separately. */
  completion_usd: number;
  total_usd: number;
}

/**
 * What a 480p draft and its later 1080p completion cost, at list price. The
 * completion is a separate charge; multix never submits it implicitly.
 */
export function klingPreviewDraftPlan(
  model: string,
  seconds: number,
  opts: { at?: Date; cards?: readonly RateCard[] } = {},
): KlingPreviewDraftPlan | undefined {
  const e = klingPreviewEndpoint(model);
  if (!e?.completion) return undefined;
  const at = opts.at ?? new Date();
  const cards = opts.cards ?? KLING_PREVIEW_RATE_CARDS;
  const draft = perSecond(e.provider, e.model, DRAFT_RESOLUTION, at, cards);
  const done = perSecond(e.provider, e.completion, DEFAULT_RESOLUTION, at, cards);
  if (!draft.ok || !done.ok) return undefined;
  const draftUsd = round(draft.usd_per_s * seconds);
  const completionUsd = round(done.usd_per_s * seconds);
  return {
    seconds,
    draft_usd: draftUsd,
    completion_usd: completionUsd,
    total_usd: round(draftUsd + completionUsd),
  };
}

const isQuote = (q: KlingPreviewEstimateInput["quote"]): q is AtlasQuote =>
  q !== undefined && "price" in q;

/** Price one Kling 4.5 Preview run. Never $0 without a price. */
export function estimateKlingPreviewCost(req: KlingPreviewEstimateInput): CostEstimate {
  const at = req.at ?? new Date();
  const cards = req.cards ?? KLING_PREVIEW_RATE_CARDS;
  const e = klingPreviewRun(req.command, req.model);
  const head = { provider: e?.provider ?? req.command.split(" ")[0] ?? "", model: req.model };
  if (!e) {
    return unknown(
      head,
      at,
      "unsupported",
      `${req.model} is not a Kling 4.5 Preview endpoint of ${req.command}`,
    );
  }
  if (!req.input) {
    return unknown(
      head,
      at,
      "missing_input",
      `Cannot price ${req.command} ${e.model} without a readable --input`,
    );
  }
  const checked = checkKlingPreviewInput(e, req.input, at);
  if (!checked.ok) return unknown(head, at, checked.reason, checked.detail);

  const assumptions: string[] = [];
  if (checked.defaulted.length) {
    assumptions.push(
      `The request leaves ${checked.defaulted.join(" and ")} to the provider's default.`,
    );
  }
  assumptions.push(
    "Kling 4.5 Preview is a preview: the provider may change its inputs and prices.",
  );
  if (e.operation === "reference-to-video") {
    const images = req.input.image_urls as string[];
    const mentioned = bindings(req.input.prompt as string);
    const missing = images.map((_, i) => i + 1).filter((n) => !mentioned.has(n));
    assumptions.push(
      `Effective resolution ${checked.resolution}, duration ${checked.seconds === null ? "null (inferred)" : `${checked.seconds} s`}. fal combines ${images.length} ordered references into the first frame. Remote image dimensions, aspect ratio and bytes are unknown until provider validation.`,
    );
    if (missing.length)
      assumptions.push(
        `Missing prompt bindings for ${missing.map((n) => `@Image${n}`).join(", ")}. Images remain in order.`,
      );
  }
  const quote = req.quote;
  if (e.provider === "atlas" && quote && !isQuote(quote)) {
    assumptions.push(`Atlas's price quote for this request could not be read (${quote.error}).`);
  }

  // Atlas's own quote for exactly this request settles the price, the draft's length included.
  if (e.provider === "atlas" && isQuote(quote)) {
    const listed =
      checked.seconds !== null
        ? perSecond(e.provider, e.model, checked.resolution, at, cards)
        : undefined;
    if (listed?.ok && checked.seconds !== null) {
      const list = round(listed.usd_per_s * checked.seconds);
      if (Math.abs(list - quote.price) > 1e-6) {
        assumptions.push(
          `Atlas's listed price for ${checked.seconds} s at ${checked.resolution} is ${fmt(list)}; its quote for this account is ${fmt(quote.price)}.`,
        );
      }
    }
    if (quote.estimated) {
      assumptions.push("Atlas marks this quote as an estimate; the final charge may differ.");
    }
    assumptions.push(
      "Atlas's quote is for your account (discounts applied); it is not shared or cached.",
    );
    return {
      status: "estimated",
      currency: "USD",
      provider: e.provider,
      model: e.model,
      low_usd: quote.price,
      expected_usd: quote.price,
      high_usd: quote.price,
      upper_bound: quote.estimated ? "estimated" : "proven",
      text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
      units: {},
      rate: {
        id: `atlas/${e.model}#calculate`,
        tier: "api",
        components: [],
        label: "Atlas Cloud quote for this request",
        last_checked: quote.quoted_at,
        source: "https://www.atlascloud.ai/docs/billing/model-billing",
      },
      assumptions: [...assumptions, ...draftNote(e, checked, at, cards)],
      at: at.toISOString(),
    };
  }

  if (checked.seconds === null) {
    const draft = e.operation === "draft-completion";
    return unknown(
      head,
      at,
      "unknown_duration",
      draft
        ? `${e.model} bills the draft's duration, which the request does not state and multix cannot verify${e.provider === "atlas" ? " without Atlas's quote (run with ATLASCLOUD_API_KEY set)" : ""}; check the draft's duration and the price on ${cards.find((c) => c.models.includes(e.model))?.source ?? "the provider's model page"}`
        : `duration null lets ${e.model} read the length from the prompt (30 s when none is found), so the billed seconds are not known up front; set duration (${KLING_PREVIEW_DURATION.min}-${KLING_PREVIEW_DURATION.max})`,
      assumptions,
    );
  }
  const rate = perSecond(e.provider, e.model, checked.resolution, at, cards);
  if (!rate.ok) return unknown(head, at, rate.reason, `${rate.detail}`, assumptions);
  const usd = round(rate.usd_per_s * checked.seconds);
  const listPrice = e.provider === "fal";
  if (!listPrice) {
    assumptions.push(
      "Atlas quotes the final price at submit time from the full request; this is its listed per-second price, not a cap.",
    );
  }
  const s = checked.seconds;
  return {
    status: "estimated",
    currency: "USD",
    provider: e.provider,
    model: e.model,
    low_usd: usd,
    expected_usd: usd,
    high_usd: usd,
    upper_bound: listPrice ? "proven" : "estimated",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: { output_video_seconds: { low: s, expected: s, high: s } },
    rate: {
      id: rate.card.id,
      tier: rate.card.tier,
      components: rate.card.windows[0]?.components ?? [],
      label: rate.card.basis === "estimated" ? "provider list price (estimate)" : "list price",
      last_checked: rate.card.last_checked,
      source: rate.card.source,
      ...(rate.card.notes ? { notes: rate.card.notes } : {}),
    },
    assumptions: [...assumptions, ...draftNote(e, checked, at, cards)],
    at: at.toISOString(),
  };
}

/** For a 480p draft: what converting it to 1080p would cost, as a separate charge. */
function draftNote(
  e: KlingPreviewEndpoint,
  checked: Extract<Checked, { ok: true }>,
  at: Date,
  cards: readonly RateCard[],
): string[] {
  if (checked.resolution !== DRAFT_RESOLUTION || checked.seconds === null || !e.completion) {
    return [];
  }
  const plan = klingPreviewDraftPlan(e.model, checked.seconds, { at, cards });
  if (!plan) return [];
  return [
    `Draft Mode: converting this draft to 1080p with ${e.completion} is a separate request billed about ${fmt(plan.completion_usd)} (${fmt(plan.total_usd)} with this draft) at list price; multix never submits it for you.`,
  ];
}
