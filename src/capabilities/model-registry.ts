/**
 * Models verified to run through a multix command, with the inputs their
 * provider schema accepts. Only ids checked against the provider's own schema
 * belong here; everything else a catalog lists stays "unverified" in discovery.
 *
 * `command` is the multix command to use: `fal tts` maps typed flags onto the
 * ids it lists; other verified fal ids run through `fal run --input`.
 *
 * fal entries: fields from https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=<id>.
 * Atlas Cloud entries: fields from the model's published schema
 * (https://static.atlascloud.ai/model/schema/<id with / as ->.json), run through `atlas run`.
 * Re-check them (and bump verified_at) when an endpoint changes or disappears
 * from `multix models --task speech --live`.
 */

import {
  ELEVENLABS_FORMATS as ELEVEN_FORMATS,
  GEMINI_VOICES as GEMINI_TTS_VOICES,
} from "../providers/fal/speech-models.js";
import { FAL_3D_PRESETS } from "../providers/fal/three-d-models.js";
import { WAVESPEED_3D_MODELS } from "../providers/wavespeed/models.js";
import type { InputSpec, ModelCapability, Task } from "./capability-types.js";

import { GEMINI_CAPABILITIES, geminiTaskRoute } from "./gemini-models.js";

const falSchema = (id: string) => `https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${id}`;
const VERIFIED = "2026-10-26";

const MINIMAX_LANGUAGES = [
  "Chinese",
  "Chinese,Yue",
  "English",
  "Arabic",
  "Russian",
  "Spanish",
  "French",
  "Portuguese",
  "German",
  "Turkish",
  "Dutch",
  "Ukrainian",
  "Vietnamese",
  "Indonesian",
  "Japanese",
  "Italian",
  "Korean",
  "Thai",
  "Polish",
  "Romanian",
  "Greek",
  "Czech",
  "Finnish",
  "Hindi",
  "Bulgarian",
  "Danish",
  "Hebrew",
  "Malay",
  "Slovak",
  "Swedish",
  "Croatian",
  "Hungarian",
  "Norwegian",
  "Slovenian",
  "Catalan",
  "Nynorsk",
  "Afrikaans",
  "auto",
] as const;

function elevenV4(model: string, name: string): ModelCapability {
  return {
    provider: "fal",
    model,
    name,
    tasks: ["speech"],
    command: "fal tts",
    example: `multix fal tts "Hello from multix" --model ${model} --voice Rachel`,
    inputs: {
      text: {
        type: "string",
        required: true,
        max_length: 5000,
        note: "audio tags like [whispering]",
      },
      voice: { type: "string", default: "Rachel", note: "ElevenLabs voice name or id" },
      stability: { type: "number", default: 0.5 },
      similarity_boost: { type: "number", default: 0.75 },
      seed: { type: "integer" },
      language_code: { type: "string", note: "ISO 639-1" },
      apply_text_normalization: { type: "string", values: ["auto", "on", "off"], default: "auto" },
      output_format: { type: "string", values: ELEVEN_FORMATS, default: "mp3_44100_128" },
      timestamps: { type: "boolean", default: false },
    },
    outputs: [
      { field: "audio", modality: "audio", formats: ["mp3", "pcm", "ulaw", "alaw", "opus"] },
    ],
    voices: {
      examples: ["Rachel", "Aria", "Roger", "Sarah", "George"],
      note: "any ElevenLabs voice name or id",
    },
    languages: "auto",
    async: true,
    limits: { max_chars: 5000 },
    source: { url: falSchema(model), verified_at: VERIFIED },
  };
}

function geminiTts(model: string, name: string): ModelCapability {
  const inputs: Record<string, InputSpec> = {
    prompt: { type: "string", note: "verbatim text for one speaker" },
    voice: { type: "string", values: GEMINI_TTS_VOICES, default: "Kore" },
    style_instructions: { type: "string", note: "delivery style, not spoken" },
    speakers: { type: "array", note: "exactly two {alias, voice} for dialogue" },
    turns: { type: "array", note: "dialogue turns naming a speaker alias" },
    enable_safety_checker: { type: "boolean", default: true },
  };
  return {
    provider: "fal",
    model,
    name,
    tasks: ["speech"],
    command: "fal tts",
    example: `multix fal tts "Have a wonderful day!" --model ${model} --voice Kore`,
    inputs,
    required_any: [["prompt"], ["speakers", "turns"]],
    outputs: [{ field: "audio", modality: "audio", formats: ["wav"] }],
    voices: GEMINI_TTS_VOICES,
    languages: "auto",
    async: true,
    limits: { max_input_tokens: 8192 },
    source: { url: falSchema(model), verified_at: VERIFIED },
  };
}

const LYRIA_DOCS = "https://aistudio.google.com/docs/music-generation";
const ITERACOMPUTE_SCHEMA_URL = "https://api.iteracompute.com/v1/models";
const ITERACOMPUTE_VERIFIED = "2026-12-16";

function iteraGptImage(model: string, name: string): ModelCapability {
  return {
    provider: "iteracompute",
    model,
    name,
    tasks: ["image"],
    command: "iteracompute image",
    example: `multix iteracompute image "Studio product photo of ceramic pour-over dripper" -m ${model} --size 1024x1024`,
    inputs: {
      prompt: { type: "string", required: true },
      n: { type: "integer", default: 1, note: "1-4" },
      size: { type: "string", note: "e.g. 1024x1024, 1024x1536, 1536x1024" },
      quality: { type: "string", values: ["auto", "low", "medium", "high", "xhigh", "max"] },
      output_format: { type: "string", values: ["png", "jpeg", "webp"] },
      output_compression: { type: "integer", note: "0-100" },
      background: { type: "string", values: ["auto", "opaque", "transparent"] },
      moderation: { type: "string", values: ["auto", "low"] },
      response_format: { type: "string", values: ["b64_json"] },
    },
    outputs: [{ field: "data", modality: "image", formats: ["png", "jpeg", "webp"] }],
    async: false,
    limits: { max_images: 4 },
    source: { url: ITERACOMPUTE_SCHEMA_URL, verified_at: ITERACOMPUTE_VERIFIED },
  };
}

function iteraMinimaxImage(model: string, name: string): ModelCapability {
  return {
    provider: "iteracompute",
    model,
    name,
    tasks: ["image"],
    command: "iteracompute image",
    example: `multix iteracompute image "Warm editorial portrait in soft window light" -m ${model} --area 1K --aspect-ratio 1:1`,
    inputs: {
      prompt: { type: "string", required: true },
      n: { type: "integer", default: 1, note: "1-10" },
      area: { type: "string", values: ["1K", "2K", "4K"] },
      size: { type: "string" },
      aspect_ratio: { type: "string" },
      output_format: { type: "string", values: ["png", "jpeg", "jpg", "webp"] },
      output_compression: { type: "integer", note: "0-100" },
      response_format: { type: "string", values: ["url", "b64_json"] },
      aigc_watermark: { type: "boolean" },
      disable_prompt_enhanced: { type: "boolean" },
    },
    outputs: [{ field: "data", modality: "image", formats: ["png", "jpeg", "webp"] }],
    async: false,
    limits: { max_images: 10 },
    source: { url: ITERACOMPUTE_SCHEMA_URL, verified_at: ITERACOMPUTE_VERIFIED },
  };
}

function lyria(
  model: string,
  name: string,
  formats: string[],
  opts: { images: boolean; audio?: boolean; edits?: boolean; verifiedAt: string },
): ModelCapability {
  return {
    provider: "gemini",
    model,
    name,
    tasks: ["music"],
    command: "gemini generate-music",
    example: `multix gemini generate-music --model ${model} --prompt "Warm lo-fi jazz piano, instrumental only" --output song.${formats[0]}`,
    inputs: {
      prompt: {
        type: "string",
        required: true,
        note: "genre, mood, instruments, structure, timing",
      },
      lyrics: { type: "string", note: "[Verse]/[Chorus] tags; sent in the prompt text" },
      ...(opts.images ? { image: { type: "array", note: "up to 10 reference images" } } : {}),
      ...(opts.audio
        ? {
            audio: {
              type: "string",
              note: "one instrumental MP3/WAV reference, 3-307 s, no vocals",
            },
            audio_mode: { type: "string", values: ["style", "arrange"] },
          }
        : {}),
      ...(opts.edits
        ? {
            previous_interaction_id: {
              type: "string",
              note: "edit an earlier song of this model; each turn is billed",
            },
          }
        : {}),
      output_format: { type: "string", values: formats, default: "mp3" },
    } as Record<string, InputSpec>,
    outputs: [{ field: "audio", modality: "audio", formats }],
    languages: "auto",
    async: true,
    ...(opts.images ? { limits: { max_images: 10 } } : { limits: { max_audio_seconds: 307 } }),
    source: { url: LYRIA_DOCS, verified_at: opts.verifiedAt },
  };
}

/** Kling 4.5 Preview, read from each provider's own schema on this date. */
const KLING_PREVIEW_VERIFIED = "2026-12-16";
const atlasSchema = (id: string) =>
  `https://static.atlascloud.ai/model/schema/${id.replace(/\//g, "-")}.json`;
const KLING_PREVIEW_DURATION: InputSpec = {
  type: "integer",
  default: 10,
  note: "3-45 seconds; billed per second of this duration",
};
const KLING_PREVIEW_RESOLUTION: InputSpec = {
  type: "string",
  values: ["480p", "1080p"],
  default: "1080p",
  note: "480p is Draft Mode: a cheaper draft whose draft_id converts to 1080p in a separate, separately billed request within 14 days",
};
const KLING_PREVIEW_PROMPT_NOTE =
  "English characters / 52000 + other characters / 22000 must not exceed 1";

type KlingPreviewShape = Pick<
  ModelCapability,
  "name" | "tasks" | "example" | "inputs" | "required_any"
>;

/** fal Kling 4.5 Preview: https://fal.ai/models/kling/v4.5-preview/<operation>. */
function falKlingPreview(
  operation: "text-to-video" | "image-to-video" | "reference-to-video" | "draft-to-video",
): ModelCapability {
  const model = `kling/v4.5-preview/${operation}`;
  const falDuration: InputSpec = {
    ...KLING_PREVIEW_DURATION,
    note: "3-45 seconds; null lets the model read it from the prompt (30 s when none is found), which multix cannot price",
  };
  const falResolution: InputSpec = {
    ...KLING_PREVIEW_RESOLUTION,
    note: "480p returns draft_id and draft_expires_at (Unix ms). Request 1080p conversion separately before expiry for an additional charge.",
  };
  const safety: InputSpec = { type: "boolean", default: true };
  const shapes: Record<typeof operation, KlingPreviewShape> = {
    "text-to-video": {
      name: "Kling 4.5 Preview Text-to-Video (fal)",
      tasks: ["video"],
      example: `multix fal run ${model} --input '{"prompt":"A red fox trots across a snowy meadow at sunrise","duration":5,"resolution":"480p"}'`,
      inputs: {
        prompt: { type: "string", required: true, note: KLING_PREVIEW_PROMPT_NOTE },
        duration: falDuration,
        aspect_ratio: {
          type: "string",
          values: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
          default: "16:9",
        },
        resolution: falResolution,
        enable_safety_checker: safety,
      },
    },
    "image-to-video": {
      name: "Kling 4.5 Preview Image-to-Video (fal)",
      tasks: ["image-to-video"],
      example: `multix fal run ${model} --file start_image_url=frame.png --input '{"prompt":"The camera slowly pushes in","duration":5,"resolution":"480p"}'`,
      inputs: {
        prompt: {
          type: "string",
          note: `required with end_image_url, otherwise optional. @image_1 / @image_2 name the frames. ${KLING_PREVIEW_PROMPT_NOTE}`,
        },
        start_image_url: {
          type: "string",
          note: "first frame: >=300 px per side, <=30 MB, aspect 2:5 to 5:2",
        },
        end_image_url: { type: "string", note: "last frame; same limits as the first frame" },
        duration: falDuration,
        resolution: falResolution,
        enable_safety_checker: safety,
      },
      required_any: [["start_image_url"], ["end_image_url"]],
    },
    "reference-to-video": {
      name: "Kling 4.5 Preview Reference-to-Video (fal)",
      tasks: ["image-to-video"],
      example: `multix fal run ${model} --dry-run --json --input '{"prompt":"@Image1 rolls down a hill","image_urls":["https://example.invalid/ball.png"],"resolution":"480p"}'`,
      inputs: {
        prompt: {
          type: "string",
          required: true,
          note: `Bind by position with @Image1 or @image_1. ${KLING_PREVIEW_PROMPT_NOTE}`,
        },
        image_urls: {
          type: "array",
          required: true,
          note: "1–9 ordered images combined into a composite first frame, without timed keyframes. Each side >=300 px, <=30 MiB, aspect 2:5 to 5:2.",
        },
        duration: falDuration,
        resolution: falResolution,
        aspect_ratio: {
          type: "string",
          values: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
          default: "auto",
        },
        enable_safety_checker: safety,
      },
    },
    "draft-to-video": {
      name: "Kling 4.5 Preview Draft-to-Video (fal)",
      tasks: ["video-edit"],
      example: `multix fal run ${model} --input '{"draft_id":"<draft_id of a 480p run>"}'`,
      inputs: {
        draft_id: {
          type: "string",
          required: true,
          note: "draft_id from a 480p text, frame or reference run of the same account before draft_expires_at (Unix milliseconds). Completion is billed per second of that draft at the 1080p rate",
        },
      },
    },
  };
  const byOperation = shapes[operation];
  return {
    provider: "fal",
    model,
    name: byOperation.name,
    tasks: byOperation.tasks,
    command: "fal run",
    example: byOperation.example,
    inputs: byOperation.inputs,
    ...(byOperation.required_any ? { required_any: byOperation.required_any } : {}),
    outputs: [{ field: "video", modality: "video" }],
    async: true,
    preview: true,
    ...(operation === "reference-to-video"
      ? {
          limits: {
            min_images: 1,
            max_images: 9,
            min_width: 300,
            min_height: 300,
            max_file_size: 31457280,
            min_aspect_ratio: 0.4,
            max_aspect_ratio: 2.5,
          },
        }
      : {}),
    source: { url: falSchema(model), verified_at: "2026-12-27" },
  };
}

/** Atlas Cloud Kling 4.5 Preview: https://www.atlascloud.ai/models/kwaivgi/kling-v4.5-preview/<operation>. */
function atlasKlingPreview(
  operation: "text-to-video" | "image-to-video" | "draft-complete",
): ModelCapability {
  const model = `kwaivgi/kling-v4.5-preview/${operation}`;
  const shapes: Record<typeof operation, KlingPreviewShape> = {
    "text-to-video": {
      name: "Kling 4.5 Preview Text-to-Video (Atlas Cloud)",
      tasks: ["video"],
      example: `multix atlas run ${model} --input '{"prompt":"A red fox trots across a snowy meadow at sunrise","duration":5,"resolution":"480p"}'`,
      inputs: {
        prompt: { type: "string", required: true, note: KLING_PREVIEW_PROMPT_NOTE },
        duration: KLING_PREVIEW_DURATION,
        aspect_ratio: {
          type: "string",
          values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
          default: "16:9",
        },
        resolution: KLING_PREVIEW_RESOLUTION,
      },
    },
    "image-to-video": {
      name: "Kling 4.5 Preview Image-to-Video (Atlas Cloud)",
      tasks: ["image-to-video"],
      example: `multix atlas run ${model} --input '{"image":"https://example.com/frame.png","duration":5,"resolution":"480p"}'`,
      inputs: {
        prompt: { type: "string", note: `optional; ${KLING_PREVIEW_PROMPT_NOTE}` },
        image: {
          type: "string",
          note: "first keyframe (URL or Base64): JPG/PNG, <=30 MB, >=300 px, aspect 2:5 to 5:2",
        },
        last_image: { type: "string", note: "last keyframe; same limits as image" },
        duration: KLING_PREVIEW_DURATION,
        resolution: KLING_PREVIEW_RESOLUTION,
      },
      required_any: [["image"], ["last_image"]],
    },
    "draft-complete": {
      name: "Kling 4.5 Preview Draft Complete (Atlas Cloud)",
      tasks: ["video-edit"],
      example: `multix atlas run ${model} --input '{"draft_id":"<prediction id of a 480p run>"}'`,
      inputs: {
        draft_id: {
          type: "string",
          required: true,
          note: "prediction id of a completed 480p text-to-video or image-to-video run of this account, at most 14 days old; billed per second of that draft at the 1080p rate",
        },
        resolution: { type: "string", values: ["1080p"], default: "1080p" },
      },
    },
  };
  const byOperation = shapes[operation];
  return {
    provider: "atlas",
    model,
    name: byOperation.name,
    tasks: byOperation.tasks,
    command: "atlas run",
    example: byOperation.example,
    inputs: byOperation.inputs,
    ...(byOperation.required_any ? { required_any: byOperation.required_any } : {}),
    outputs: [{ field: "outputs", modality: "video" }],
    async: true,
    preview: true,
    source: { url: atlasSchema(model), verified_at: KLING_PREVIEW_VERIFIED },
  };
}

const THREE_D_VERIFIED_DATE = "2026-12-16";
const WAVE_3D_CAPABILITIES: readonly ModelCapability[] = WAVESPEED_3D_MODELS.map((spec) => ({
  provider: "wavespeed",
  model: spec.id,
  name: spec.id,
  tasks: ["3d"],
  command: "wavespeed 3d",
  example:
    spec.mode === "text"
      ? `multix wavespeed 3d \"a wooden chest\" --model ${spec.id}`
      : `multix wavespeed 3d --ref ./object.png --model ${spec.id}`,
  inputs:
    spec.mode === "text"
      ? { prompt: { type: "string", required: true } }
      : { [spec.field]: { type: spec.field === "images" ? "array" : "string", required: true } },
  outputs: [{ field: "outputs", modality: "3d", formats: [...spec.formats] }],
  async: true,
  source: { url: spec.source, verified_at: THREE_D_VERIFIED_DATE },
}));
const FAL_3D_CAPABILITIES: readonly ModelCapability[] = FAL_3D_PRESETS.map((spec) => ({
  provider: "fal",
  model: spec.id,
  name: spec.id,
  tasks: ["3d"],
  command: "fal 3d",
  example:
    spec.mode === "text"
      ? `multix fal 3d \"a wooden chest\" --model ${spec.id}`
      : `multix fal 3d --ref ./object.png --model ${spec.id}`,
  inputs: {
    [spec.field]: {
      type: spec.field === "image_urls" ? "array" : "string",
      required: true,
      max_length: spec.maxPromptLength,
    },
    ...spec.options,
  },
  outputs: [{ field: spec.output, modality: "3d", formats: [...spec.formats] }],
  async: true,
  source: { url: falSchema(spec.id), verified_at: spec.verifiedAt ?? THREE_D_VERIFIED_DATE },
}));

export const MODEL_CAPABILITIES: readonly ModelCapability[] = [
  ...GEMINI_CAPABILITIES,
  ...WAVE_3D_CAPABILITIES,
  ...FAL_3D_CAPABILITIES,
  lyria("lyria-3-clip-preview", "Lyria 3 Clip (30 s)", ["mp3"], {
    images: true,
    verifiedAt: "2026-10-31",
  }),
  lyria("lyria-3.5", "Lyria 3.5 (full song)", ["mp3", "wav"], {
    images: true,
    verifiedAt: "2026-10-31",
  }),
  lyria("lyria-4", "Lyria 4 (full song, paid tier)", ["mp3", "wav"], {
    images: false,
    audio: true,
    edits: true,
    verifiedAt: "2026-12-16",
  }),
  elevenV4("elevenlabs/tts/eleven-v4", "Eleven v4 (fal)"),
  elevenV4("elevenlabs/tts/eleven-v4-turbo", "Eleven v4 Turbo (fal)"),
  geminiTts("google/gemini-3.8-flash-tts", "Gemini 3.8 Flash TTS (fal)"),
  geminiTts("google/gemini-3.8-flash-lite-tts", "Gemini 3.8 Flash Lite TTS (fal)"),
  {
    provider: "fal",
    model: "fal-ai/minimax/speech-2.8-hd",
    name: "MiniMax Speech 2.8 HD (fal)",
    tasks: ["speech"],
    command: "fal run",
    example:
      'multix fal run fal-ai/minimax/speech-2.8-hd --input \'{"prompt":"Hello from multix","voice_setting":{"voice_id":"Wise_Woman"}}\'',
    inputs: {
      prompt: { type: "string", required: true, max_length: 10000 },
      voice_setting: {
        type: "object",
        note: "{voice_id, speed, vol, pitch, english_normalization}; voice_id default Wise_Woman",
      },
      audio_setting: {
        type: "object",
        note: "{format: mp3|pcm|flac, sample_rate, bitrate, channel}",
      },
      language_boost: { type: "string", values: MINIMAX_LANGUAGES },
      output_format: { type: "string", values: ["url", "hex"], default: "hex" },
      voice_modify: { type: "object" },
      pronunciation_dict: { type: "object" },
      normalization_setting: { type: "object" },
      enable_safety_checker: { type: "boolean", default: true },
    },
    outputs: [{ field: "audio", modality: "audio", formats: ["mp3", "pcm", "flac"] }],
    voices: {
      examples: ["Wise_Woman", "Friendly_Person", "Deep_Voice_Man", "Calm_Woman", "Casual_Guy"],
      note: "MiniMax system or cloned voice id in voice_setting.voice_id",
    },
    languages: MINIMAX_LANGUAGES.filter((l) => l !== "auto"),
    async: true,
    limits: { max_chars: 10000 },
    source: { url: falSchema("fal-ai/minimax/speech-2.8-hd"), verified_at: VERIFIED },
  },
  iteraGptImage("openai/gpt-image-2.6-sunburst", "GPT-Image 2.6 Sunburst (IteraCompute)"),
  iteraGptImage("openai/gpt-image-2.6-flare", "GPT-Image 2.6 Flare (IteraCompute)"),
  {
    provider: "iteracompute",
    model: "gemini/gemini-nano-banana-2.1",
    name: "Gemini Nano Banana 2.1 (IteraCompute)",
    tasks: ["image"],
    command: "iteracompute image",
    example:
      'multix iteracompute image "Isometric architectural cutaway of a greenhouse" -m gemini/gemini-nano-banana-2.1 --size 1024x1024',
    inputs: {
      prompt: { type: "string", required: true },
      n: { type: "integer", default: 1, note: "1-4" },
      size: { type: "string", values: ["1024x1024"] },
      response_format: { type: "string", values: ["b64_json"] },
    },
    outputs: [{ field: "data", modality: "image", formats: ["png"] }],
    async: false,
    limits: { max_images: 4 },
    source: { url: ITERACOMPUTE_SCHEMA_URL, verified_at: ITERACOMPUTE_VERIFIED },
  },
  {
    provider: "iteracompute",
    model: "qwen/qwen-image-3.0-pro",
    name: "Qwen Image 3.0 Pro (IteraCompute)",
    tasks: ["image"],
    command: "iteracompute image",
    example:
      'multix iteracompute image "Minimalist poster with crisp typography" -m qwen/qwen-image-3.0-pro --size 1024x1024',
    inputs: {
      prompt: { type: "string", required: true },
      n: { type: "integer", default: 1, note: "1-6" },
      size: { type: "string" },
      seed: { type: "integer", note: "0-2147483647" },
      watermark: { type: "boolean" },
    },
    outputs: [{ field: "data", modality: "image", formats: ["png"] }],
    async: false,
    limits: { max_images: 6 },
    source: { url: ITERACOMPUTE_SCHEMA_URL, verified_at: ITERACOMPUTE_VERIFIED },
  },
  iteraMinimaxImage("minimax/MiniMax-H3-Image", "MiniMax H3 Image (IteraCompute)"),
  iteraMinimaxImage(
    "minimax/MiniMax-H3-Image-Highspeed",
    "MiniMax H3 Image Highspeed (IteraCompute)",
  ),
  {
    provider: "meta",
    model: "muse-image-2.0",
    name: "Muse Image 2 (Meta)",
    tasks: ["image"],
    command: "meta image",
    example:
      'multix meta image "Studio photo of a ceramic pour-over dripper on oak" --size 1280x720 -m muse-image-2.0',
    inputs: {
      prompt: { type: "string", required: true },
      n: { type: "integer", default: 1, note: "1-10" },
      size: {
        type: "string",
        note: "WxH returned exactly (aspect 1:4 to 4:1, up to ~4.6 MP), or auto",
      },
      output_format: { type: "string", values: ["png", "jpeg", "webp"], default: "webp" },
      reasoning_strength: { type: "string", values: ["low", "high"], default: "high" },
      moderation: { type: "string", values: ["auto", "low"] },
    },
    outputs: [{ field: "data", modality: "image", formats: ["png", "jpeg", "webp"] }],
    async: false,
    limits: { max_images: 10, max_input_images: 10 },
    source: {
      url: "https://dev.meta.ai/docs/api-reference/images/schemas.md",
      verified_at: "2026-12-17",
    },
  },
  {
    provider: "meta",
    model: "muse-video-2.0",
    name: "Muse Video 2 (Meta)",
    tasks: ["video", "image-to-video", "video-edit"],
    command: "meta video",
    example:
      'multix meta video "Night, a roadside diner. A trucker slams his plate down and grumbles" --duration 10 --ratio 16:9 -m muse-video-2.0',
    inputs: {
      prompt: { type: "string", required: true, max_length: 32000 },
      reference_images: {
        type: "array",
        note: "up to 20 images (image_url or file_id), @Image1..",
      },
      reference_videos: { type: "array", note: "up to 5 MP4/MOV at 24 fps, >= 4 s, @Video1.." },
      reference_audios: { type: "array", note: "up to 5 MP3/WAV/OGG/FLAC/M4A, @Audio1.." },
      previous_video: { type: "object", note: "clip to continue from its last frame" },
      duration: { type: "integer", default: 10, note: "4-30 seconds, or auto" },
      resolution: { type: "string", values: ["720p"], default: "720p" },
      ratio: {
        type: "string",
        values: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "auto"],
        default: "16:9",
      },
      moderation: { type: "string", values: ["low", "auto"] },
    },
    outputs: [{ field: "content", modality: "video", formats: ["mp4"] }],
    async: true,
    limits: { min_seconds: 4, max_seconds: 30, max_reference_images: 20 },
    source: {
      url: "https://dev.meta.ai/docs/api-reference/videos/schemas.md",
      verified_at: "2026-12-17",
    },
  },
  {
    provider: "meta",
    model: "muse-voice-transcribe-1.0",
    name: "Muse Voice Transcribe (Meta)",
    tasks: ["transcription"],
    command: "meta transcribe",
    example:
      "multix meta transcribe --input meeting.wav --mode DIARIZATION -m muse-voice-transcribe-1.0",
    inputs: {
      audio: {
        type: "string",
        required: true,
        note: "mono 16-bit PCM WAV at 16/24 kHz or Ogg Opus; multix converts other formats",
      },
      mode: {
        type: "string",
        values: ["PUSH_TO_TALK", "ENDPOINTING", "DIARIZATION"],
        default: "PUSH_TO_TALK",
      },
      keywords: { type: "array", note: "terms to bias recognition toward" },
      languageBias: { type: "array", note: "language names, e.g. English" },
    },
    outputs: [{ field: "transcript", modality: "text" }],
    languages: "auto",
    async: false,
    limits: { max_seconds: 600, max_bytes: 33554432 },
    source: {
      url: "https://dev.meta.ai/docs/api-reference/voice/schemas.md",
      verified_at: "2026-12-17",
    },
  },
  {
    provider: "meta",
    model: "sam-3.1",
    name: "Segment Anything Model 3.1 (Meta)",
    tasks: ["analysis"],
    command: "meta segment",
    example: 'multix meta segment "yellow school bus" --image street.png -m sam-3.1',
    inputs: {
      prompt: { type: "string", required: true, note: "a short noun phrase naming one object" },
      image: { type: "string", note: "input_image (URL or data URL)" },
      video: {
        type: "string",
        note: "input_video: MP4/MOV, H.264/H.265/MPEG-4, up to 15,000 frames",
      },
      mask_encoding: { type: "string", values: ["lossless", "one_bit"], default: "lossless" },
      include_confidence: { type: "boolean", default: false },
      propagation_direction: {
        type: "string",
        values: ["both", "forward", "backward"],
        default: "both",
      },
    },
    required_any: [
      ["prompt", "image"],
      ["prompt", "video"],
    ],
    outputs: [{ field: "frames", modality: "text", formats: ["json"] }],
    async: false,
    streaming: true,
    limits: { max_video_frames: 15000, max_objects_per_frame: 16 },
    source: {
      url: "https://dev.meta.ai/docs/sam/reading-segmentation.md",
      verified_at: "2026-12-17",
    },
  },
  falKlingPreview("text-to-video"),
  falKlingPreview("image-to-video"),
  falKlingPreview("reference-to-video"),
  falKlingPreview("draft-to-video"),
  atlasKlingPreview("text-to-video"),
  atlasKlingPreview("image-to-video"),
  atlasKlingPreview("draft-complete"),
];

export function findModelCapability(
  model: string,
  provider?: string,
  task?: Task,
): ModelCapability | undefined {
  return verifiedModels({ provider, task }).find((m) => m.model === model);
}

export function verifiedModels(filter: { task?: Task; provider?: string } = {}): ModelCapability[] {
  return MODEL_CAPABILITIES.filter(
    (m) =>
      (!filter.task || m.tasks.includes(filter.task)) &&
      (!filter.provider || m.provider === filter.provider),
  ).map((m) => (filter.task && m.provider === "gemini" ? geminiTaskRoute(m, filter.task) : m));
}

export interface InputCheck {
  /** Fields the endpoint does not accept (typos or another model's options). */
  unsupported: string[];
  /** Required fields that are missing. */
  missing: string[];
  /** Fields whose value is outside the provider's listed values. */
  invalid: { field: string; value: unknown; allowed: readonly (string | number)[] }[];
}

/** Compare an input object with a verified model's schema; never throws. */
export function checkModelInput(cap: ModelCapability, input: Record<string, unknown>): InputCheck {
  const unsupported = Object.keys(input).filter((k) => !(k in cap.inputs));
  const missing = Object.entries(cap.inputs)
    .filter(([name, spec]) => spec.required && input[name] === undefined)
    .map(([name]) => name);
  if (cap.required_any && !cap.required_any.some((g) => g.every((f) => input[f] !== undefined))) {
    missing.push(cap.required_any.map((g) => g.join("+")).join(" or "));
  }
  const invalid = Object.entries(cap.inputs)
    .filter(([name, spec]) => {
      const value = input[name];
      return (
        spec.values !== undefined &&
        value !== undefined &&
        value !== null &&
        !spec.values.includes(value as string | number)
      );
    })
    .map(([name, spec]) => ({ field: name, value: input[name], allowed: spec.values ?? [] }));
  return { unsupported, missing, invalid };
}
