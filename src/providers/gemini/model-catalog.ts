/** Shared CLI and Worker model metadata. Keep environment access in models.ts. */

/** Native image and video defaults recommended at https://aistudio.google.com/docs/latest-model. */
export const IMAGE_MODEL_DEFAULT = "gemini-nano-banana-3";
export const GEMINI_OMNI_MODEL_DEFAULT = "gemini-omni-1.2-flash";

/** Default video generation model. */
export const VIDEO_MODEL_DEFAULT = GEMINI_OMNI_MODEL_DEFAULT;

/** Google shuts the Veo 3.1 preview models down on the Gemini API on this date. */
export const VEO_PREVIEW_SHUTDOWN_DATE = "2026-10-22";

/** Gemini Omni video models go through the Interactions API (`omni.ts`). */
export function isOmniVideoModel(model: string): boolean {
  return /^(models\/)?gemini-omni-/.test(model);
}

/** Veo models go through predictLongRunning (`veo.ts`). */
export function isVeoVideoModel(model: string): boolean {
  return /^(models\/)?veo-/.test(model);
}

/** Default text-output model for multimodal analysis, transcription, extraction, and docs. */
export const TEXT_MODEL_DEFAULT = "gemini-helium";

/** General-purpose models with image, audio, video and document inputs. */
export const GEMINI_ANALYSIS_MODELS = [
  TEXT_MODEL_DEFAULT,
  "gemini-4-carbon",
  "gemini-4-neon",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
] as const;

export const ANALYSIS_MODEL_HELP = `Gemini model (default ${TEXT_MODEL_DEFAULT}). Options: ${GEMINI_ANALYSIS_MODELS.slice(1).join(", ")}`;

/** Default multimodal analysis/transcription model. */
export const ANALYSIS_MODEL_DEFAULT = TEXT_MODEL_DEFAULT;

/** Default document conversion model. */
export const DOC_MODEL_DEFAULT = TEXT_MODEL_DEFAULT;

/** Stable image models offered in the picker. Explicit model IDs are still accepted. */
export const GEMINI_IMAGE_MODELS = new Set([
  IMAGE_MODEL_DEFAULT,
  "gemini-nano-banana-2.1",
  "gemini-3.1-flash-image",
  "gemini-3.1-flash-lite-image",
  "gemini-3-pro-image",
  "gemini-2.5-flash-image",
]);

/** Supported aspect ratios for image generation (video models have their own lists). */
export const ASPECT_RATIOS = [
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
  "1:4",
  "1:8",
  "4:1",
  "8:1",
] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

/** Supported image sizes (Nano Banana). */
export const IMAGE_SIZES = ["1K", "2K", "4K", "8K"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];
