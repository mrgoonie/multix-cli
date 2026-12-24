/**
 * Pre-flight price of the image and video commands `multix generate` routes
 * to (runtime-neutral, no network): `<provider> generate|image|video|...`.
 * Each command reads its own options (camelCase from commander or kebab-case
 * from MCP), applies the defaults the command itself applies, and prices the
 * run from MEDIA_RATES. Commands whose provider publishes no usable per-run
 * price are listed in UNPRICED_MEDIA with the reason, and stay "unknown".
 */

import {
  DEFAULT_BYTEPLUS_VIDEO_MODEL,
  defaultBytePlusResolution,
  findBytePlusVideoModel,
  resolveBytePlusVideoModel,
} from "../providers/byteplus/models.js";
import type { CostEstimate, UnitRange } from "./cost-estimate.js";
import { type MediaRate, mediaRate } from "./media-rates.js";
import { MAX_PRICE_AGE_DAYS, type PriceMeter } from "./pricing-catalog.js";

type Options = Record<string, unknown>;

export interface MediaDefaults {
  /** The command's default model with env overrides applied (from the CLI). */
  model?: string;
  /** `replicate image|video --input`: the parsed extra input, read by a caller that can read @file. */
  input?: Record<string, unknown>;
  at?: Date;
}

const camel = (name: string) => name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

function raw(o: Options, name: string): unknown {
  return o[name] ?? o[camel(name)];
}

function str(o: Options, name: string): string | undefined {
  const v = raw(o, name);
  if (typeof v === "number") return String(v);
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/** Why a run cannot be priced: reason code and detail. */
class Unpriced {
  constructor(
    readonly reason: "missing_input" | "no_price" | "unsupported",
    readonly detail: string,
  ) {}
}

/** What a command asks for, in billed units of one rate. */
interface MediaPlan {
  provider: string;
  model: string;
  rate: MediaRate;
  /** Tiers the run may be billed at; the expected one first. */
  tiers: string[];
  units: UnitRange;
  /** True when billed units and tier are known up front (a proven ceiling). */
  proven: boolean;
  assumptions: string[];
  /** Multiplies the high end only, when the listed price may undershoot the billed amount. */
  highFactor?: number;
}

type Builder = (o: Options, d: MediaDefaults) => MediaPlan | Unpriced;

/** A whole number in [min, max] from an option, the command default when absent. */
function count(
  o: Options,
  name: string,
  fallback: number,
  bounds: { min: number; max: number },
): number | Unpriced {
  const v = str(o, name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < bounds.min || n > bounds.max) {
    return new Unpriced("missing_input", `--${name} must be ${bounds.min} to ${bounds.max}`);
  }
  return n;
}

const exactly = (n: number): UnitRange => ({ low: n, expected: n, high: n });

function rateFor(provider: string, model: string): MediaRate | Unpriced {
  return (
    mediaRate(provider, model) ??
    new Unpriced(
      "no_price",
      `multix has no verified ${provider} list price for ${model || "(no model)"}`,
    )
  );
}

function plan(
  provider: string,
  model: string,
  rate: MediaRate,
  tiers: string[],
  units: UnitRange,
  proven: boolean,
  assumptions: string[] = [],
): MediaPlan {
  return { provider, model, rate, tiers, units, proven, assumptions };
}

/** All tiers of a rate, or only `tier` when it is set and listed. */
function tiersOf(rate: MediaRate, tier: string | undefined, flag: string): string[] | Unpriced {
  if (rate.usd["*"] !== undefined) return ["*"];
  if (tier !== undefined) {
    if (rate.usd[tier] === undefined) {
      return new Unpriced(
        "no_price",
        `${rate.id} has no list price for ${flag} ${tier}; priced: ${Object.keys(rate.usd).join(", ")}`,
      );
    }
    return [tier];
  }
  return Object.keys(rate.usd);
}

const IMAGE_TOKENS_NOTE =
  "Input and text/thinking output tokens are billed on top of the image price and are not counted, so the high end is not a cap.";

/**
 * `gemini generate` / `openrouter generate`: one request per image, the size picks the price.
 * `maxCount` is the command's own clamp (gemini 1-4); without one (openrouter)
 * every requested image is priced, never fewer than the command sends.
 */
function tokenImage(provider: string, fallbackModel: string, maxCount?: number): Builder {
  return (o, d) => {
    const model = (str(o, "model") ?? d.model ?? fallbackModel).trim();
    const rate = rateFor(provider, model);
    if (rate instanceof Unpriced) return rate;
    const v = str(o, "num-images");
    // The commands clamp (gemini 1-4) or floor (openrouter >= 1) a bad count instead of refusing it.
    const parsed = v === undefined ? 1 : Number.parseInt(v, 10) || 1;
    const n =
      maxCount === undefined ? Math.max(parsed, 1) : Math.min(Math.max(parsed, 1), maxCount);
    const size = str(o, provider === "gemini" ? "size" : "image-size")?.toUpperCase();
    const tiers = tiersOf(rate, size, provider === "gemini" ? "--size" : "--image-size");
    if (tiers instanceof Unpriced) return tiers;
    const assumptions = [IMAGE_TOKENS_NOTE];
    if (tiers.length > 1) {
      assumptions.push("No image size set: priced across the sizes the model may return.");
      // The 1K price is the expected one when the size is left to the model.
      if (tiers.includes("1K")) tiers.unshift(...tiers.splice(tiers.indexOf("1K"), 1));
    }
    return plan(provider, model, rate, tiers, exactly(n), false, assumptions);
  };
}

/** `gemini image-to-image` / `openrouter image-to-image`: one edit, size left to the model. */
function tokenEdit(provider: string, fallbackModel: string): Builder {
  return (o, d) => {
    const model = (str(o, "model") ?? d.model ?? fallbackModel).trim();
    const rate = rateFor(provider, model);
    if (rate instanceof Unpriced) return rate;
    const tiers = tiersOf(rate, undefined, "");
    if (tiers instanceof Unpriced) return tiers;
    if (tiers.includes("1K")) tiers.unshift(...tiers.splice(tiers.indexOf("1K"), 1));
    const assumptions = [IMAGE_TOKENS_NOTE, "Reference images are billed as input tokens."];
    if (tiers.length > 1)
      assumptions.push("The model picks the output size: priced across its sizes.");
    return plan(provider, model, rate, tiers, exactly(1), false, assumptions);
  };
}

function perImage(
  provider: string,
  fallbackModel: string,
  flag: string,
  bounds: { min: number; max: number },
): Builder {
  return (o, d) => {
    const model = (str(o, "model") ?? d.model ?? fallbackModel).trim();
    const rate = rateFor(provider, model);
    if (rate instanceof Unpriced) return rate;
    const n = count(o, flag, 1, bounds);
    if (n instanceof Unpriced) return n;
    const tiers = tiersOf(rate, undefined, "");
    if (tiers instanceof Unpriced) return tiers;
    return plan(provider, model, rate, tiers, exactly(n), tiers.length === 1);
  };
}

const minimaxVideo: Builder = (o, d) => {
  const model = (str(o, "model") ?? d.model ?? "MiniMax-Hailuo-2.3").trim();
  const rate = rateFor("minimax", model);
  if (rate instanceof Unpriced) return rate;
  const resolution = (str(o, "resolution") ?? "1080P").toUpperCase();
  const duration = str(o, "duration") ?? "6";
  const tiers = tiersOf(rate, `${resolution}@${duration}`, "--resolution@--duration");
  if (tiers instanceof Unpriced) return tiers;
  return plan("minimax", model, rate, tiers, exactly(1), true, [
    `One ${resolution} ${duration} s video at MiniMax's per-video list price.`,
  ]);
};

/** fal image_size presets (width x height). */
const FAL_PRESETS: Readonly<Record<string, readonly [number, number]>> = {
  square_hd: [1024, 1024],
  square: [512, 512],
  portrait_4_3: [768, 1024],
  portrait_16_9: [576, 1024],
  landscape_4_3: [1024, 768],
  landscape_16_9: [1024, 576],
};

const falImage: Builder = (o, d) => {
  const model = (str(o, "model") ?? d.model ?? "fal-ai/flux/schnell").trim();
  const rate = rateFor("fal", model);
  if (rate instanceof Unpriced) return rate;
  const n = count(o, "num-images", 1, { min: 1, max: 100 });
  if (n instanceof Unpriced) return n;
  const size = str(o, "image-size") ?? "landscape_4_3";
  const wh = size.match(/^(\d+)\s*[x*]\s*(\d+)$/i);
  const dims = wh ? ([Number(wh[1]), Number(wh[2])] as const) : FAL_PRESETS[size];
  if (!dims) return new Unpriced("missing_input", `Unknown fal --image-size ${size}`);
  const px = dims[0] * dims[1];
  // "Rounded up to the nearest megapixel": 2^20 or 10^6 pixels; the high end takes the larger count.
  const low = Math.max(1, Math.ceil(px / 2 ** 20));
  const high = Math.max(1, Math.ceil(px / 1e6));
  return plan(
    "fal",
    model,
    rate,
    ["*"],
    { low: low * n, expected: high * n, high: high * n },
    low === high,
    [`${n} image(s) of ${dims[0]}x${dims[1]} (${size}), billed per started megapixel.`],
  );
};

const falVideo: Builder = (o, d) => {
  const i2v = str(o, "image-url") !== undefined;
  const fallback = `fal-ai/kling-video/v1.6/standard/${i2v ? "image" : "text"}-to-video`;
  const model = (str(o, "model") ?? d.model ?? fallback).trim();
  const rate = rateFor("fal", model);
  if (rate instanceof Unpriced) return rate;
  const duration = str(o, "duration") ?? "5";
  if (duration !== "5" && duration !== "10") {
    return new Unpriced("missing_input", `${model} takes --duration 5 or 10, got ${duration}`);
  }
  return plan("fal", model, rate, ["*"], exactly(Number(duration)), true);
};

/** Replicate model ref without its ":version". */
const modelRef = (ref: string) => ref.split(":")[0]?.trim() ?? "";

function replicateInput(o: Options, d: MediaDefaults): Record<string, unknown> | Unpriced {
  if (d.input) return d.input;
  const inline = str(o, "input");
  if (inline === undefined) return {};
  if (!inline.startsWith("{")) {
    return new Unpriced("missing_input", "--input from a file is read only by the multix CLI");
  }
  try {
    const parsed = JSON.parse(inline) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return new Unpriced("missing_input", "--input is not a JSON object");
}

const replicateImage: Builder = (o, d) => {
  const model = modelRef(str(o, "model") ?? d.model ?? "black-forest-labs/flux-schnell");
  const rate = rateFor("replicate", model);
  if (rate instanceof Unpriced) return rate;
  const input = replicateInput(o, d);
  if (input instanceof Unpriced) return input;
  const fromInput = input.num_outputs;
  const flag = str(o, "num-outputs");
  // An --input num_outputs that is present but not a positive whole number is never
  // assumed to be 1: Replicate (or the model) decides what it means.
  const value =
    flag ??
    (fromInput === undefined
      ? "1"
      : typeof fromInput === "number" || typeof fromInput === "string"
        ? String(fromInput).trim()
        : "");
  const n = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1) {
    return new Unpriced(
      "missing_input",
      flag !== undefined
        ? "--num-outputs must be a positive integer"
        : "--input num_outputs must be a positive integer",
    );
  }
  return plan("replicate", model, rate, ["*"], exactly(n), true);
};

/** prunaai/p-video, on Replicate or through Cloudflare AI Gateway (billed by Replicate). */
function pVideo(
  provider: string,
  o: Options,
  d: MediaDefaults,
  fallback: string,
): MediaPlan | Unpriced {
  const model = modelRef(str(o, "model") ?? d.model ?? fallback);
  const rate = rateFor("replicate", model);
  if (rate instanceof Unpriced) return rate;
  const input = provider === "replicate" ? replicateInput(o, d) : {};
  if (input instanceof Unpriced) return input;
  // `--image-key audio` sends --image as the audio input.
  const imageIsAudio =
    provider === "replicate" && str(o, "image") !== undefined && str(o, "image-key") === "audio";
  if (input.audio !== undefined || imageIsAudio) {
    return new Unpriced("missing_input", "With an audio input p-video takes the audio's length");
  }
  const durationRaw =
    str(o, "duration") ?? (input.duration !== undefined ? String(input.duration) : "5");
  const duration = Number(durationRaw);
  if (!Number.isInteger(duration) || duration < 1 || duration > 20) {
    return new Unpriced("missing_input", "p-video --duration must be 1 to 20 seconds");
  }
  const res = (
    str(o, "resolution") ?? (typeof input.resolution === "string" ? input.resolution : "720p")
  ).toLowerCase();
  const tier = input.draft === true ? `${res}-draft` : res;
  const tiers = tiersOf(rate, tier, "--resolution");
  if (tiers instanceof Unpriced) return tiers;
  const assumptions =
    provider === "cloudflare"
      ? [
          "Cloudflare AI Gateway forwards the prediction to Replicate, which bills it; the gateway's core features are free.",
        ]
      : [];
  return { ...plan(provider, model, rate, tiers, exactly(duration), true, assumptions) };
}

/** Runway gen4_image: a 720p image has a 720 px short side; larger outputs are 1080p. */
function runwayTier(ratio: string): string | undefined {
  const m = ratio.match(/^(\d+):(\d+)$/);
  if (!m) return undefined;
  return Math.min(Number(m[1]), Number(m[2])) <= 720 ? "720p" : "1080p";
}

const runwayImage: Builder = (o, d) => {
  const model = (str(o, "model") ?? d.model ?? "gen4_image").trim();
  const rate = rateFor("runway", model);
  if (rate instanceof Unpriced) return rate;
  const ratio = str(o, "ratio") ?? "1280:720";
  const tiers = tiersOf(
    rate,
    rate.usd["*"] === undefined ? runwayTier(ratio) : undefined,
    "--ratio",
  );
  if (tiers instanceof Unpriced) return tiers;
  return plan("runway", model, rate, tiers, exactly(1), tiers.length === 1, [
    `One image at ${ratio}.`,
  ]);
};

const runwayVideo: Builder = (o, d) => {
  const model = (str(o, "model") ?? d.model ?? "gen4.5").trim();
  const rate = rateFor("runway", model);
  if (rate instanceof Unpriced) return rate;
  const duration = count(o, "duration", 5, { min: 2, max: 10 });
  if (duration instanceof Unpriced) return duration;
  return plan("runway", model, rate, ["*"], exactly(duration), true);
};

/** Longest video Gemini Omni 1.2 Flash may generate when no duration is sent. */
const OMNI_MAX_AUTO_SECONDS = 15;

const GEMINI_VIDEO =
  "Google's Gemini API pricing page (https://aistudio.google.com/docs/pricing) prices gemini-omni-1.2-flash by video output tokens but lists no price for the default gemini-omni-1.1-flash; pass --model gemini-omni-1.2-flash for a price";
const LEONARDO =
  "Leonardo bills API credits: the credits a generation uses come only from its signed-in pricing calculator (https://docs.leonardo.ai/docs/plan-with-the-pricing-calculator), and it publishes no USD price per credit or per run";
const HEYGEN =
  "HeyGen's API price table opens only after sign-in (app.heygen.com/developers/api), its public pricing article carries no rates as text, and its quote endpoint (POST /v3/pricing/estimate) answers per account";

/**
 * `gemini generate-video|image-to-video` (Omni): seconds of output at the
 * resolution's video-token rate. The default gemini-omni-1.1-flash has no
 * published price; Veo models are not priced.
 */
const geminiVideo: Builder = (o, d) => {
  const model = (str(o, "model") ?? d.model ?? "gemini-omni-1.1-flash").trim();
  const rate = mediaRate("gemini", model.replace(/^models\//, ""));
  if (!rate) {
    return new Unpriced(
      "no_price",
      /^(models\/)?gemini-omni-1\.1/.test(model)
        ? GEMINI_VIDEO
        : `multix has no verified Gemini list price for ${model}`,
    );
  }
  const tiers = tiersOf(rate, (str(o, "resolution") ?? "720p").toLowerCase(), "--resolution");
  if (tiers instanceof Unpriced) return tiers;
  const assumptions = [
    "Text, image and video input tokens are billed on top of the video output and are not counted.",
  ];
  const duration = str(o, "duration");
  if (duration === undefined) {
    // --duration accepts 3-10, but left to itself the model may generate up to 15 s.
    assumptions.push("No --duration: the model picks 3 to 15 seconds; priced at up to 15.");
    return plan(
      "gemini",
      model,
      rate,
      tiers,
      { low: 3, expected: OMNI_MAX_AUTO_SECONDS, high: OMNI_MAX_AUTO_SECONDS },
      false,
      assumptions,
    );
  }
  const n = /^\d+$/.test(duration) ? Number(duration) : Number.NaN;
  if (!(n >= 3 && n <= 10)) {
    return new Unpriced("missing_input", "--duration must be 3 to 10 whole seconds");
  }
  return plan("gemini", model, rate, tiers, exactly(n), false, assumptions);
};

/** `openai generate|image-to-image`: OpenAI's published output cost per image by quality and size. */
function openaiImage(edit: boolean): Builder {
  return (o, d) => {
    if ((str(o, "driver") ?? "auto") === "codex") {
      return new Unpriced(
        "unsupported",
        "--driver codex runs through a Codex (ChatGPT) sign-in and its plan limits, not the billed Image API",
      );
    }
    const model = (str(o, "model") ?? d.model ?? "gpt-image-2").trim();
    const rate = rateFor("openai", model);
    if (rate instanceof Unpriced) return rate;
    const quality = (str(o, "quality") ?? "medium").toLowerCase();
    const size = (str(o, "size") ?? "1024x1024").toLowerCase();
    if (size === "auto") {
      // gpt-image-2 may pick any size up to a 3840 px edge, which OpenAI's per-size table does not cover.
      return new Unpriced(
        "missing_input",
        "--size auto lets the model pick sizes up to a 3840 px edge, beyond the priced sizes; pass --size",
      );
    }
    const tiers = [`${quality}@${size}`];
    if (rate.usd[tiers[0] as string] === undefined) {
      return new Unpriced(
        "no_price",
        `${rate.id} has no list price for --quality ${quality} --size ${size}; priced: ${Object.keys(rate.usd).join(", ")}`,
      );
    }
    const n = edit ? 1 : count(o, "num-images", 1, { min: 1, max: 10 });
    if (n instanceof Unpriced) return n;
    const assumptions = [
      `Text input${edit ? " and the input images (image input tokens)" : ""} are billed on top of OpenAI's per-image output cost and are not counted.`,
      "Priced for the Image API; with --driver auto it runs there when OPENAI_API_KEY is set.",
    ];
    return plan("openai", model, rate, tiers, exactly(n), false, assumptions);
  };
}

/** Output lengths an OpenRouter video model accepts (its /videos/models supported_durations). */
const OPENROUTER_VIDEO_DURATIONS: Readonly<Record<string, readonly number[]>> = {
  "google/veo-3.1": [4, 6, 8],
  "meta/muse-video-2": Array.from({ length: 27 }, (_, i) => i + 4),
};

/** `openrouter image-to-video`: seconds of output at the model's per-second SKU. */
const openrouterVideo: Builder = (o, d) => {
  const model = (str(o, "model") ?? d.model ?? "google/veo-3.1").trim().toLowerCase();
  const listed = rateFor("openrouter", model);
  if (listed instanceof Unpriced) return listed;
  // Commander gives generateAudio=false. The hosted runner emits only flags set to true.
  const silent = o.generateAudio === false || o["no-generate-audio"] === true;
  if (silent && !listed.usdWithoutAudio) {
    return new Unpriced("no_price", `No silent video price for ${model}`);
  }
  const rate =
    silent && listed.usdWithoutAudio ? { ...listed, usd: listed.usdWithoutAudio } : listed;
  const res = str(o, "resolution");
  const tier =
    res === undefined
      ? undefined
      : (Object.keys(rate.usd).find((t) => t.toLowerCase() === res.toLowerCase()) ?? res);
  const tiers = tiersOf(rate, tier, "--resolution");
  if (tiers instanceof Unpriced) return tiers;
  const allowed = OPENROUTER_VIDEO_DURATIONS[model] ?? [];
  const assumptions: string[] = silent ? ["Priced without generated audio."] : [];
  if (res === undefined)
    assumptions.push("No --resolution: priced across the model's resolutions.");
  const duration = str(o, "duration");
  if (duration === undefined) {
    if (allowed.length === 0) {
      return new Unpriced("missing_input", `Pass --duration to price ${model}`);
    }
    assumptions.push(
      `No --duration: the model picks ${allowed.join(", ")} s; priced at up to ${Math.max(...allowed)}.`,
    );
    return plan(
      "openrouter",
      model,
      rate,
      tiers,
      { low: Math.min(...allowed), expected: Math.max(...allowed), high: Math.max(...allowed) },
      false,
      assumptions,
    );
  }
  // The command sends parseInt(--duration).
  const n = Number.parseInt(duration, 10);
  if (!Number.isInteger(n) || (allowed.length > 0 && !allowed.includes(n)) || n < 1) {
    return new Unpriced(
      "missing_input",
      `${model} takes --duration ${allowed.length ? allowed.join(", ") : "in whole seconds"}, got ${duration}`,
    );
  }
  return plan("openrouter", model, rate, tiers, exactly(n), tiers.length === 1, assumptions);
};

/**
 * Seedance 2.x output frame pixels (width x height) by resolution and aspect
 * ratio, from the `ratio` table of BytePlus's create-task API
 * (https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api,
 * read 2026-12-23). Portrait ratios swap width and height, so they have the
 * same pixel count. The series differ only in 480p 16:9: 864x496 on Seedance
 * 2.0, 854x480 on 2.5 and 2.6; the smaller one gives the higher ceiling.
 */
const SEEDANCE_FRAME_PIXELS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "480p": { "16:9": 854 * 480, "4:3": 752 * 560, "1:1": 640 * 640, "21:9": 992 * 432 },
  "720p": { "16:9": 1280 * 720, "4:3": 1112 * 834, "1:1": 960 * 960, "21:9": 1470 * 630 },
  "1080p": { "16:9": 1920 * 1080, "4:3": 1664 * 1248, "1:1": 1440 * 1440, "21:9": 2206 * 946 },
  "4k": { "16:9": 3840 * 2160, "4:3": 3326 * 2494, "1:1": 2880 * 2880, "21:9": 4398 * 1886 },
};

/** `byteplus video|image-to-video`: seconds of output at BytePlus's per-second price examples. */
const byteplusVideo: Builder = (o, d) => {
  // The command sends the documented ID for a legacy name, so price that ID.
  const { model } = resolveBytePlusVideoModel(
    str(o, "model") ?? d.model ?? DEFAULT_BYTEPLUS_VIDEO_MODEL,
  );
  const rate = mediaRate("byteplus", model);
  if (!rate) {
    return new Unpriced("no_price", `multix has no verified BytePlus list price for ${model}`);
  }
  const tiers = tiersOf(
    rate,
    (str(o, "resolution") ?? defaultBytePlusResolution(model)).toLowerCase(),
    "--resolution",
  );
  if (tiers instanceof Unpriced) return tiers;
  const spec = findBytePlusVideoModel(model);
  const bounds = { min: spec?.minSeconds ?? 4, max: spec?.maxSeconds ?? 15 };
  // --duration -1 lets the model pick any length it supports.
  const auto = Number(str(o, "duration")) === -1;
  const duration = auto ? bounds.max : count(o, "duration", 8, bounds);
  if (duration instanceof Unpriced) return duration;
  const units = auto ? { low: bounds.min, expected: duration, high: duration } : exactly(duration);
  const frames = SEEDANCE_FRAME_PIXELS[tiers[0] as string];
  if (!frames) {
    return new Unpriced("no_price", `no BytePlus frame size table for --resolution ${tiers[0]}`);
  }
  const highFactor = Math.max(...Object.values(frames)) / (frames["16:9"] as number);
  return {
    ...plan("byteplus", model, rate, tiers, units, false, [
      "BytePlus bills the video tokens it reports (usage.completion_tokens), which grow with the frame size; the per-second price is its 16:9 example, and the high end is scaled to the largest frame any aspect ratio has at this resolution.",
    ]),
    highFactor,
  };
};

const BUILDERS: Readonly<Record<string, Builder>> = {
  "gemini generate": tokenImage("gemini", "gemini-3.1-flash-image", 4),
  "gemini image-to-image": tokenEdit("gemini", "gemini-2.5-flash-image"),
  "minimax generate": perImage("minimax", "image-01", "num-images", { min: 1, max: 9 }),
  "minimax image-to-image": perImage("minimax", "image-01", "num-images", { min: 1, max: 9 }),
  "minimax generate-video": minimaxVideo,
  "openrouter generate": tokenImage("openrouter", "google/gemini-3.1-flash-image"),
  "openrouter image-to-image": tokenEdit("openrouter", "google/gemini-2.5-flash-image"),
  "fal image": falImage,
  "fal video": falVideo,
  "replicate image": replicateImage,
  "replicate video": (o, d) => pVideo("replicate", o, d, "prunaai/p-video"),
  "cloudflare generate-video": (o, d) => pVideo("cloudflare", o, d, "prunaai/p-video"),
  "byteplus generate": perImage("byteplus", "seedream-4-0-250828", "num-images", {
    min: 1,
    max: 15,
  }),
  "byteplus image-to-image": perImage("byteplus", "seedream-4-0-250828", "num-images", {
    min: 1,
    max: 15,
  }),
  "runway image": runwayImage,
  "runway video": runwayVideo,
  "gemini generate-video": geminiVideo,
  "gemini image-to-video": geminiVideo,
  "openai generate": openaiImage(false),
  "openai image-to-image": openaiImage(true),
  "openrouter image-to-video": openrouterVideo,
  "byteplus video": byteplusVideo,
  "byteplus image-to-video": byteplusVideo,
};

/**
 * Commands `multix generate` routes to whose price multix cannot verify, with
 * the reason. They stay "unknown"; --max-cost refuses them. Commands that are
 * also in BUILDERS are priced for some models only; the builder says which.
 */
export const UNPRICED_MEDIA: Readonly<Record<string, string>> = {
  "leonardo generate": LEONARDO,
  "leonardo image-to-image": LEONARDO,
  "leonardo video": LEONARDO,
  "leonardo image-to-video": LEONARDO,
  "leonardo upscale": LEONARDO,
  "cloudflare generate":
    "Workers AI bills flux-1-schnell per 512x512 tile ($0.0000528) and per step ($0.0001056), but its model page (https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/) states no output size, so the tile count is not known up front",
  "heygen model-video": HEYGEN,
  "heygen lipsync": HEYGEN,
};

export function mediaCommands(): string[] {
  return Object.keys(BUILDERS);
}

export function isMediaCommand(command: string): boolean {
  return command in BUILDERS || command in UNPRICED_MEDIA;
}

function unknown(
  command: string,
  model: string,
  at: Date,
  reason: string,
  detail: string,
): CostEstimate {
  return {
    status: "unknown",
    reason,
    detail,
    currency: "USD",
    provider: command.split(" ")[0] ?? "",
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

const METER: Readonly<Record<MediaRate["unit"], PriceMeter | undefined>> = {
  image: "output_images",
  second: "output_video_seconds",
  video: "requests",
  megapixel: undefined,
};

const usd6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Price a media command from its options. Never $0 without a price. */
export function estimateMediaCost(
  command: string,
  options: Options,
  defaults: MediaDefaults = {},
): CostEstimate {
  const at = defaults.at ?? new Date();
  const model = str(options, "model") ?? defaults.model ?? "";
  const reason = UNPRICED_MEDIA[command];
  const builder = BUILDERS[command];
  if (!builder) {
    return unknown(
      command,
      model,
      at,
      reason ? "no_price" : "unsupported",
      reason ? `Cannot price ${command}: ${reason}` : `No media estimator for ${command}`,
    );
  }
  const p = builder(options, defaults);
  if (p instanceof Unpriced) {
    return unknown(command, model, at, p.reason, `Cannot price ${command}: ${p.detail}`);
  }
  const { rate } = p;
  const age = (at.getTime() - Date.parse(`${rate.last_checked}T00:00:00Z`)) / 86_400_000;
  if (age > MAX_PRICE_AGE_DAYS) {
    return unknown(
      command,
      p.model,
      at,
      "stale",
      `Price ${rate.id} was last checked ${rate.last_checked}, over ${MAX_PRICE_AGE_DAYS} days ago`,
    );
  }
  const prices = p.tiers.map((t) => rate.usd[t] as number);
  const expectedPrice = prices[0] as number;
  const meter = METER[rate.unit];
  return {
    status: "estimated",
    currency: "USD",
    provider: p.provider,
    model: p.model,
    low_usd: usd6(Math.min(...prices) * p.units.low),
    expected_usd: usd6(expectedPrice * p.units.expected),
    high_usd: usd6(Math.max(...prices) * p.units.high * (p.highFactor ?? 1)),
    upper_bound: p.proven ? "proven" : "estimated",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: meter ? { [meter]: p.units } : {},
    rate: {
      id: rate.id,
      tier: "api",
      components: meter
        ? [{ meter, usd: usd6(Math.max(...prices) * (p.highFactor ?? 1)), per: 1 }]
        : [],
      last_checked: rate.last_checked,
      source: rate.source,
      ...(rate.notes ? { notes: rate.notes } : {}),
    },
    assumptions: [
      ...p.assumptions,
      ...(p.tiers.length > 1
        ? [
            `Listed prices: ${p.tiers.map((t) => `${t} $${rate.usd[t]}`).join(", ")} per ${rate.unit}.`,
          ]
        : []),
    ],
    at: at.toISOString(),
  };
}
