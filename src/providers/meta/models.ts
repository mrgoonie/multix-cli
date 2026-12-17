/**
 * Meta Model API (https://dev.meta.ai) — Muse Image, Muse Video, Muse Voice
 * Transcribe and Segment Anything Model behind one bearer key. Constants only:
 * no node:* imports.
 *
 * Contract checked against https://dev.meta.ai/docs/api-reference.md and the
 * per-model guides on META_VERIFIED_AT.
 */

export const META_PROVIDER = "meta";
export const META_VERIFIED_AT = "2026-12-17";
export const DEFAULT_META_BASE_URL = "https://api.meta.ai/v1";
export const META_DASHBOARD_LINK = "https://dev.meta.ai/";
export const META_DOCS_LINK = "https://dev.meta.ai/docs";
export const META_PRICING_LINK = "https://dev.meta.ai/docs/pricing-rate-limits";
export const META_MODELS_URL = `${DEFAULT_META_BASE_URL}/models`;

/**
 * Base URL override and the key env name. Meta's own docs call the key
 * MODEL_API_KEY; multix reads META_API_KEY only, because a name that generic
 * could hold another service's key and send it to Meta.
 */
export const META_ROUTING = {
  name: "META_BASE_URL",
  defaultUrl: DEFAULT_META_BASE_URL,
  keyEnvs: ["META_API_KEY"],
} as const;

export const META_IMAGE_MODEL_ENV = "META_IMAGE_MODEL";
export const META_VIDEO_MODEL_ENV = "META_VIDEO_MODEL";

export const META_MODELS = {
  image: "muse-image-2.0",
  video: "muse-video-2.0",
  transcribe: "muse-voice-transcribe-1.0",
  segment: "sam-3.1",
} as const;

export const META_IMAGE_MODELS = ["muse-image-2.0", "muse-image-1.0"] as const;

export const META_IMAGE_OUTPUT_FORMATS = ["png", "jpeg", "webp"] as const;
export const META_REASONING_STRENGTHS = ["low", "high"] as const;
export const META_MODERATION_LEVELS = ["auto", "low"] as const;
/** Images per request, edit inputs per request (both 1..10). */
export const META_MAX_IMAGES = 10;

export const META_VIDEO_RATIOS = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "auto"] as const;
export const META_VIDEO_RESOLUTIONS = ["720p"] as const;
export const META_VIDEO_DURATION = { min: 4, max: 30, default: 10 } as const;
/** Reference media limits of CreateVideoRequest (some models allow fewer). */
export const META_VIDEO_LIMITS = { images: 20, videos: 5, audios: 5 } as const;

export const META_TRANSCRIBE_MODES = ["PUSH_TO_TALK", "ENDPOINTING", "DIARIZATION"] as const;
export type MetaTranscribeMode = (typeof META_TRANSCRIBE_MODES)[number];
/** POST /v1/asr/transcribe: at most 10 minutes of audio in a body of at most 32 MB (less multipart overhead). */
export const META_TRANSCRIBE_LIMITS = { seconds: 600, bytes: 31_900_000 } as const;

export const META_SAM_DIRECTIONS = ["both", "forward", "backward"] as const;
export const META_SAM_MASK_ENCODINGS = ["lossless", "one_bit"] as const;

/** Pay-as-you-go list prices (USD) from META_PRICING_LINK on META_VERIFIED_AT. */
export const META_PRICES = {
  /** Per image returned, muse-image-2.0 and muse-image-1.0. */
  image: 0.01,
  /** Per second of video generated, and per second of input video. */
  videoSecond: 0.08,
  /** Per hour of audio processed, metered in whole seconds. */
  transcribeHour: 0.18,
  /** Per image segmented. */
  segmentImage: 0.0025,
  /** Per video frame segmented; each video request is billed for at least 50 frames. */
  segmentFrame: 0.0002,
  segmentMinFrames: 50,
} as const;

/** Tasks a Meta model id serves, by family; undefined for families multix does not run. */
export function metaModelTasks(
  model: string,
):
  | readonly (
      | "image"
      | "image-edit"
      | "video"
      | "image-to-video"
      | "video-edit"
      | "transcription"
      | "analysis"
    )[]
  | undefined {
  if (/^muse-image-/.test(model)) return ["image", "image-edit"];
  if (/^muse-video-/.test(model)) return ["video", "image-to-video", "video-edit"];
  if (/^muse-voice-transcribe-/.test(model)) return ["transcription"];
  if (/^sam-/.test(model)) return ["analysis"];
  return undefined;
}

/** The `multix meta` command that runs a model id for a task, if any. */
export function metaCommandFor(model: string, task: string): string | undefined {
  if (/^muse-image-/.test(model)) {
    if (task === "image") return "meta image";
    if (task === "image-edit") return "meta edit";
  }
  if (/^muse-video-/.test(model) && ["video", "image-to-video", "video-edit"].includes(task)) {
    return "meta video";
  }
  if (/^muse-voice-transcribe-/.test(model) && task === "transcription") return "meta transcribe";
  if (/^sam-/.test(model) && task === "analysis") return "meta segment";
  return undefined;
}

export function extFromMetaFormat(format: string | undefined): string {
  const f = format?.toLowerCase();
  if (f === "jpeg" || f === "jpg") return "jpg";
  if (f === "png") return "png";
  return "webp";
}
