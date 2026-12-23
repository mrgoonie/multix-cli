/**
 * BytePlus ModelArk model registry and defaults.
 * - Seedream 4.0 — image generation (sync, OpenAI-compat /images/generations)
 * - Seedance 2.0, 2.5 and 2.6 series — async video generation (/contents/generations/tasks)
 * Sourced from BytePlus ModelArk docs; keep in sync when new model variants ship.
 */

import { envDefault } from "../../core/env-default.js";
import { ValidationError } from "../../core/errors.js";

export const DEFAULT_BYTEPLUS_BASE_URL = "https://ark.ap-southeast.bytepluses.com/api/v3";

/**
 * Base URL override and the key env names in the order the provider reads
 * them (first non-blank wins). Shared by the key lookup, the base URL trust
 * check and `multix check`, so the three cannot drift apart.
 */
export const BYTEPLUS_ROUTING = {
  name: "BYTEPLUS_BASE_URL",
  defaultUrl: DEFAULT_BYTEPLUS_BASE_URL,
  keyEnvs: ["BYTEPLUS_API_KEY", "ARK_API_KEY"],
} as const;

export const DEFAULT_BYTEPLUS_IMAGE_MODEL = "seedream-4-0-250828";
export const DEFAULT_BYTEPLUS_VIDEO_MODEL = "dreamina-seedance-2-0-260128";
export const DEFAULT_BYTEPLUS_3D_MODEL = "hyper3d-gen2-260112";

export interface BytePlusRefLimits {
  image: number;
  video: number;
  audio: number;
}

export interface BytePlusVideoModel {
  /** The model ID BytePlus documents for the `model` field. */
  id: string;
  name: string;
  /** Output resolutions the model takes, lowest first. */
  resolutions: readonly string[];
  minSeconds: number;
  maxSeconds: number;
  /** Most reference assets one reference-to-video request takes. */
  refs: BytePlusRefLimits;
  /**
   * First-frame and first-last-frame video always keeps the first frame's
   * aspect ratio: BytePlus fails the task for any ratio but `adaptive`.
   */
  framesKeepRatio: boolean;
}

const SEEDANCE_20 = {
  minSeconds: 4,
  maxSeconds: 15,
  refs: { image: 9, video: 3, audio: 3 },
  framesKeepRatio: false,
} as const;
const SEEDANCE_25 = {
  minSeconds: 4,
  maxSeconds: 30,
  refs: { image: 30, video: 10, audio: 10 },
  framesKeepRatio: true,
} as const;
const SEEDANCE_25_FLASH = { ...SEEDANCE_25, refs: { image: 10, video: 5, audio: 5 } } as const;

/**
 * Seedance models with the IDs, resolutions, durations and reference limits
 * BytePlus documents (read 2026-12-23): the model list
 * https://docs.byteplus.com/en/docs/ModelArk/1330310, the create-task API
 * https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api, the
 * 2.0 tutorial https://docs.byteplus.com/en/docs/ModelArk/seedance-2-0 and the
 * 2.6/2.5 tutorial https://docs.byteplus.com/en/docs/modelark/seedance-2-6.
 */
export const BYTEPLUS_VIDEO_MODELS: readonly BytePlusVideoModel[] = [
  {
    id: "dreamina-seedance-2-0-fast-260128",
    name: "Seedance 2.0 Fast",
    resolutions: ["480p", "720p"],
    ...SEEDANCE_20,
  },
  {
    id: "dreamina-seedance-2-0-260128",
    name: "Seedance 2.0",
    resolutions: ["480p", "720p", "1080p", "4k"],
    ...SEEDANCE_20,
  },
  {
    id: "dreamina-seedance-2-0-mini-260615",
    name: "Seedance 2.0 Mini",
    resolutions: ["480p", "720p"],
    ...SEEDANCE_20,
  },
  {
    id: "dreamina-seedance-2-5-260628",
    name: "Seedance 2.5",
    resolutions: ["480p", "720p", "1080p", "4k"],
    ...SEEDANCE_25,
  },
  {
    id: "dreamina-seedance-2-5-flash-261115",
    name: "Seedance 2.5 Flash",
    resolutions: ["480p", "720p"],
    ...SEEDANCE_25_FLASH,
  },
  {
    id: "dreamina-seedance-2-6-261215",
    name: "Seedance 2.6",
    resolutions: ["720p", "1080p", "4k"],
    ...SEEDANCE_25,
  },
  {
    id: "dreamina-seedance-2-6-flash-261215",
    name: "Seedance 2.6 Flash",
    resolutions: ["480p", "720p", "1080p"],
    ...SEEDANCE_25_FLASH,
  },
];

/** Reference limits for ids that are not listed above. */
export const DEFAULT_BYTEPLUS_REF_LIMITS: BytePlusRefLimits = SEEDANCE_20.refs;

/** The listed model, or undefined for an id multix passes through unchecked (an endpoint id). */
export function findBytePlusVideoModel(id: string): BytePlusVideoModel | undefined {
  return BYTEPLUS_VIDEO_MODELS.find((m) => m.id === id);
}

/** `--resolution` when it is omitted: 1080p, or the highest a listed model without 1080p takes. */
export function defaultBytePlusResolution(model: string): string {
  const { videoResolution } = BYTEPLUS_DEFAULTS;
  const resolutions = findBytePlusVideoModel(model)?.resolutions;
  if (!resolutions || resolutions.includes(videoResolution)) return videoResolution;
  return resolutions[resolutions.length - 1] ?? videoResolution;
}

export interface BytePlusVideoSettings {
  resolution: string;
  duration: number;
  aspectRatio: string;
}

/**
 * Fill the settings a caller left out and refuse the ones a listed model does
 * not take, before anything is submitted. In the prompt-flag encoding BytePlus
 * may ignore an invalid value instead of failing, which would bill a video
 * nobody asked for. Ids that are not listed pass through unchecked.
 */
export function bytePlusVideoSettings(
  model: string,
  given: { resolution?: string; duration?: string; aspectRatio?: string },
  /** True when the request carries a first (and last) frame image. */
  frames = false,
): BytePlusVideoSettings {
  const spec = findBytePlusVideoModel(model);
  let resolution = given.resolution ?? defaultBytePlusResolution(model);
  const seconds = given.duration ?? String(BYTEPLUS_DEFAULTS.videoDuration);
  let duration = Number.parseInt(seconds, 10);
  const keepsRatio = frames && spec?.framesKeepRatio === true;
  const aspectRatio =
    given.aspectRatio ?? (keepsRatio ? "adaptive" : BYTEPLUS_DEFAULTS.videoAspectRatio);
  if (spec) {
    resolution = resolution.trim().toLowerCase();
    if (!spec.resolutions.includes(resolution)) {
      throw new ValidationError(
        `${model} does not support --resolution ${resolution}; use ${spec.resolutions.join(", ")}`,
      );
    }
    duration = Number(seconds);
    const { minSeconds: min, maxSeconds: max } = spec;
    if (duration !== -1 && !(Number.isInteger(duration) && duration >= min && duration <= max)) {
      throw new ValidationError(
        `${model} takes --duration ${min}-${max} (whole seconds) or -1 (the model picks), got ${seconds}`,
      );
    }
    if (keepsRatio && aspectRatio !== "adaptive") {
      throw new ValidationError(
        `${model} keeps the first frame's aspect ratio for image-to-video; omit --aspect-ratio or pass adaptive`,
      );
    }
  }
  return { resolution, duration, aspectRatio };
}

/**
 * Names older multix versions sent, which BytePlus does not document as model
 * IDs or aliases. They map to the documented ID so existing scripts and
 * `BYTEPLUS_VIDEO_MODEL` values keep working. BytePlus has no Seedance 2.0 Pro,
 * so `seedance-2.0-pro` maps to Seedance 2.0.
 */
const LEGACY_BYTEPLUS_VIDEO_MODELS: Readonly<Record<string, string>> = {
  "seedance-2.0": "dreamina-seedance-2-0-260128",
  "seedance-2.0-fast": "dreamina-seedance-2-0-fast-260128",
  "seedance-2.0-pro": "dreamina-seedance-2-0-260128",
};

export interface ResolvedBytePlusVideoModel {
  /** The model ID to send. */
  model: string;
  /** Set when `model` replaced an undocumented legacy name: the warning to show. */
  deprecation?: string;
}

/** Map a legacy multix Seedance name to its documented BytePlus model ID. */
export function resolveBytePlusVideoModel(id: string): ResolvedBytePlusVideoModel {
  const trimmed = id.trim();
  const mapped = LEGACY_BYTEPLUS_VIDEO_MODELS[trimmed];
  if (!mapped) return { model: trimmed };
  return {
    model: mapped,
    deprecation: `BytePlus model "${trimmed}" is not a documented BytePlus model ID; sending "${mapped}" instead. Pass --model ${mapped} (or set BYTEPLUS_VIDEO_MODEL) to silence this warning.`,
  };
}

/**
 * 3D generation models on the ARK tasks endpoint.
 * - Hyper3D Gen2: text-to-3D and image-to-3D (1–5 reference images), supports
 *   `--mesh_mode`, `--hd_texture`, `--material`, `--addons`, `--quality_override`,
 *   `--use_original_alpha`, `--bbox_condition`, `--TAPose` flags inside the prompt.
 * - Hitem3d 2.0: image-to-3D, supports `--ff` and `--resolution` flags.
 */
export const BYTEPLUS_3D_MODELS = [
  { id: "hyper3d-gen2-260112", name: "Hyper3D Gen2", family: "hyper3d" },
  { id: "hitem3d-2-0-251223", name: "Hitem3d 2.0", family: "hitem3d" },
] as const;

// Env-backed fields are getters: read when a command runs, after loadEnv().
export const BYTEPLUS_DEFAULTS = {
  get imageModel() {
    return envDefault("BYTEPLUS_IMAGE_MODEL", DEFAULT_BYTEPLUS_IMAGE_MODEL);
  },
  get videoModel() {
    return envDefault("BYTEPLUS_VIDEO_MODEL", DEFAULT_BYTEPLUS_VIDEO_MODEL);
  },
  get threeDModel() {
    return envDefault("BYTEPLUS_3D_MODEL", DEFAULT_BYTEPLUS_3D_MODEL);
  },
  videoResolution: "1080p",
  videoDuration: 8,
  videoAspectRatio: "16:9",
  imageSize: "2K",
} as const;

/**
 * Video param encoding mode.
 *   "flags"      — append `--rs 1080p --dur 8 --rt 16:9 ...` inside content[0].text (default)
 *   "structured" — send `resolution`, `ratio`, `duration`, ... as request fields
 * Override via env BYTEPLUS_VIDEO_PARAMS_MODE.
 */
export type VideoParamsMode = "flags" | "structured";

export function bytePlusVideoParamsMode(): VideoParamsMode {
  const m = process.env.BYTEPLUS_VIDEO_PARAMS_MODE;
  return m === "structured" ? "structured" : "flags";
}
