/**
 * IteraCompute (https://iteracompute.com) — pay-as-you-go multi-model API
 * gateway behind one key and one balance. Constants only: no node:* imports.
 */

export const ITERACOMPUTE_PROVIDER = "iteracompute";
export const DEFAULT_ITERACOMPUTE_BASE_URL = "https://api.iteracompute.com/v1";
export const ITERACOMPUTE_DASHBOARD_LINK = "https://iteracompute.com/console/api-keys";
export const ITERACOMPUTE_DOCS_LINK = "https://iteracompute.com/docs";
export const ITERACOMPUTE_MODELS_LINK = "https://iteracompute.com/models/";
export const ITERACOMPUTE_OPENAPI_LINK = "https://iteracompute.com/openapi.json";
export const ITERACOMPUTE_MODELS_API_URL = "https://api.iteracompute.com/v1/models";

/**
 * Base URL override and the key env names in the order the provider reads
 * them. Shared by key lookup, base URL trust checks and `multix check`.
 */
export const ITERACOMPUTE_ROUTING = {
  name: "ITERACOMPUTE_BASE_URL",
  defaultUrl: DEFAULT_ITERACOMPUTE_BASE_URL,
  keyEnvs: ["ITERACOMPUTE_API_KEY"],
} as const;

export const ITERACOMPUTE_IMAGE_MODEL_ENV = "ITERACOMPUTE_IMAGE_MODEL";

/** Verified default image model from https://iteracompute.com/openapi.json and GET /v1/models. */
export const DEFAULT_ITERACOMPUTE_IMAGE_MODEL = "openai/gpt-image-2.6-sunburst";

/** Image models verified against GET https://api.iteracompute.com/v1/models on 2026-12-16. */
export const ITERACOMPUTE_VERIFIED_IMAGE_MODELS = [
  "openai/gpt-image-2.6-sunburst",
  "openai/gpt-image-2.6-flare",
  "gemini/gemini-nano-banana-2.1",
  "qwen/qwen-image-3.0-pro",
  "minimax/MiniMax-H3-Image",
  "minimax/MiniMax-H3-Image-Highspeed",
] as const;

export const ITERACOMPUTE_IMAGE_OUTPUT_FORMATS = ["png", "jpeg", "webp"] as const;
export type IteraComputeImageOutputFormat = (typeof ITERACOMPUTE_IMAGE_OUTPUT_FORMATS)[number];

export const ITERACOMPUTE_RESPONSE_FORMATS = ["b64_json", "url"] as const;
export type IteraComputeResponseFormat = (typeof ITERACOMPUTE_RESPONSE_FORMATS)[number];

export function extFromIteraComputeFormat(format: string | undefined): string {
  if (format === "jpeg" || format === "jpg") return "jpg";
  if (format === "webp") return "webp";
  return "png";
}
