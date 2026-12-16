/**
 * BytePlus ModelArk model registry and defaults.
 * - Seedream 4.0 — image generation (sync, OpenAI-compat /images/generations)
 * - Seedance 2.0 family — async video generation (/contents/generations/tasks)
 * Sourced from BytePlus ModelArk docs; keep in sync when new model variants ship.
 */

import { envDefault } from "../../core/env-default.js";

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
/**
 * Seedance 2.0 model IDs as BytePlus documents them for the `model` field
 * (ModelArk model list https://docs.byteplus.com/en/docs/ModelArk/1330310,
 * Seedance 2.0 tutorial https://docs.byteplus.com/en/docs/ModelArk/seedance-2-0,
 * pricing https://docs.byteplus.com/en/docs/ModelArk/model-pricing; read 2026-12-16).
 */
export const DEFAULT_BYTEPLUS_VIDEO_MODEL = "dreamina-seedance-2-0-260128";
export const DEFAULT_BYTEPLUS_3D_MODEL = "hyper3d-gen2-260112";

export const BYTEPLUS_VIDEO_MODELS = [
  { id: "dreamina-seedance-2-0-fast-260128", name: "Seedance 2.0 Fast" },
  { id: "dreamina-seedance-2-0-260128", name: "Seedance 2.0" },
] as const;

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
 *   "structured" — emit top-level `parameters` object
 * Override via env BYTEPLUS_VIDEO_PARAMS_MODE.
 */
export type VideoParamsMode = "flags" | "structured";

export function bytePlusVideoParamsMode(): VideoParamsMode {
  const m = process.env.BYTEPLUS_VIDEO_PARAMS_MODE;
  return m === "structured" ? "structured" : "flags";
}
