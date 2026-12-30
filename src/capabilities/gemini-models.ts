/** Native Gemini routes verified against Google AI Studio and the Models API. */
import { DECISION_MAX_INPUT_TOKENS, DECISION_MODELS } from "../providers/gemini/decisions.js";
import {
  ASPECT_RATIOS,
  GEMINI_ANALYSIS_MODELS,
  IMAGE_SIZES,
} from "../providers/gemini/model-catalog.js";
import {
  OMNI_ASPECT_RATIOS,
  OMNI_DEFAULT_DURATION_SECONDS,
  OMNI_MAX_DURATION_SECONDS,
  OMNI_MAX_INTERPOLATION_SECONDS,
  OMNI_MAX_REFERENCE_IMAGES,
  OMNI_MIN_DURATION_SECONDS,
  OMNI_RESOLUTIONS,
} from "../providers/gemini/omni.js";
import { GEMINI_TRANSCRIBE_MODEL } from "../providers/gemini/transcription.js";
import {
  GEMINI_INTERACTIONS_TTS_MODELS,
  GEMINI_TTS_VOICES,
  TTS_OUTPUT_FORMATS,
  TTS_VOICE_DEFAULT,
} from "../providers/gemini/voices.js";
import type { ModelCapability, Task } from "./capability-types.js";

const source = (page: string) => ({
  url: `https://aistudio.google.com/docs/${page}`,
  verified_at: "2026-12-26",
});

function analysis(model: string): ModelCapability {
  return {
    provider: "gemini",
    model,
    name: model
      .replace(/^gemini-(?:4-)?/, "Gemini ")
      .replaceAll("-", " ")
      .replace(/\b[a-z]/g, (s) => s.toUpperCase()),
    tasks: ["analysis", "transcription"],
    command: "gemini analyze",
    example: `multix gemini analyze --files photo.jpg --model ${model}`,
    inputs: {
      files: {
        type: "array",
        required: true,
        note: "Images, video, audio or documents. Use gemini transcribe for audio/video transcripts.",
      },
      prompt: { type: "string" },
    },
    outputs: [{ field: "response", modality: "text" }],
    async: false,
    source: source(`models/${model}`),
  };
}

function banana(model: string, version: string): ModelCapability {
  return {
    provider: "gemini",
    model,
    name: `Nano Banana ${version}`,
    tasks: ["image", "image-edit"],
    command: "gemini generate",
    example: `multix gemini generate --prompt "A glass greenhouse" --model ${model}`,
    inputs: {
      prompt: { type: "string", required: true },
      size: { type: "string", values: version === "3" ? IMAGE_SIZES : ["1K", "2K", "4K"] },
      aspect_ratio: { type: "string", values: ASPECT_RATIOS },
      num_images: { type: "integer", default: 1, note: "1 to 4 images" },
    },
    outputs: [{ field: "image", modality: "image" }],
    async: false,
    source: source(`models/${model}`),
  };
}

function speech(model: string): ModelCapability {
  return {
    provider: "gemini",
    model,
    name: model.includes("lite") ? "Gemini 3.8 Flash-Lite TTS" : "Gemini 3.8 Flash TTS",
    tasks: ["speech"],
    command: "gemini generate-speech",
    example: `multix gemini generate-speech --text "Good morning" --model ${model}`,
    inputs: {
      text: { type: "string", required: true, note: "Verbatim speech" },
      voice: { type: "string", default: TTS_VOICE_DEFAULT },
      style: { type: "string" },
      speaker: { type: "array", note: "Up to two name:voice pairs" },
      output_format: { type: "string", values: TTS_OUTPUT_FORMATS, default: "wav" },
    },
    voices: GEMINI_TTS_VOICES,
    outputs: [{ field: "audio", modality: "audio", formats: TTS_OUTPUT_FORMATS }],
    async: false,
    source: source(`models/${model}`),
  };
}

export const GEMINI_CAPABILITIES: readonly ModelCapability[] = [
  ...GEMINI_ANALYSIS_MODELS.map(analysis),
  ...DECISION_MODELS.map(
    (model): ModelCapability => ({
      provider: "gemini",
      model,
      name: `Gemini Decision ${model.slice(-1)}`,
      tasks: ["analysis"],
      command: "gemini decide",
      example: `multix gemini decide --text "A bird flies." --questions '{"bird":{"type":"noul","instructions":"Is a bird mentioned?"}}' --model ${model}`,
      inputs: {
        text: { type: "string", note: "Shared text or serialized JSON" },
        files: { type: "array", note: "Ordered images, audio, video or PDFs" },
        questions: {
          type: "string",
          required: true,
          note: "Inline JSON map of noul, choice or score questions, or a local .json file on the CLI",
        },
        resolution: { type: "string", values: ["low", "medium", "high"], default: "medium" },
      },
      required_any: [["files"], ["text"]],
      outputs: [{ field: "answers", modality: "text", formats: ["json"] }],
      limits: { max_input_tokens: DECISION_MAX_INPUT_TOKENS, max_questions: 1000 },
      async: false,
      source: { url: "https://aistudio.google.com/docs/decisions-api", verified_at: "2026-12-27" },
    }),
  ),
  banana("gemini-nano-banana-3", "3"),
  banana("gemini-nano-banana-2.1", "2.1"),
  {
    provider: "gemini",
    model: "gemini-omni-1.2-flash",
    name: "Gemini Omni 1.2 Flash",
    tasks: ["video", "image-to-video", "video-edit"],
    command: "gemini generate-video",
    example:
      'multix gemini generate-video --prompt "A sailboat crossing a bay" --model gemini-omni-1.2-flash',
    inputs: {
      prompt: { type: "string", required: true },
      resolution: { type: "string", values: OMNI_RESOLUTIONS },
      aspect_ratio: { type: "string", values: OMNI_ASPECT_RATIOS },
      duration: {
        type: "integer",
        default: OMNI_DEFAULT_DURATION_SECONDS,
        note: `${OMNI_MIN_DURATION_SECONDS}-${OMNI_MAX_DURATION_SECONDS} seconds, up to ${OMNI_MAX_INTERPOLATION_SECONDS} with first and last frames. Edits keep the source duration.`,
      },
      reference_images: {
        type: "array",
        note: "One or two frames, or three to six subject images",
      },
    },
    limits: {
      max_reference_images: OMNI_MAX_REFERENCE_IMAGES,
      max_seconds: OMNI_MAX_DURATION_SECONDS,
    },
    outputs: [{ field: "video", modality: "video" }],
    async: true,
    source: source("omni"),
  },
  {
    provider: "gemini",
    model: GEMINI_TRANSCRIBE_MODEL,
    name: "Gemini Transcribe 1",
    tasks: ["transcription"],
    command: "gemini transcribe",
    example: `multix gemini transcribe --files interview.mp3 --model ${GEMINI_TRANSCRIBE_MODEL} --format json`,
    inputs: {
      files: {
        type: "array",
        required: true,
        note: "Recorded audio only. Use --format json for word timings.",
      },
    },
    outputs: [{ field: "response", modality: "text" }],
    async: false,
    source: source("transcribe?generate-content=true"),
  },
  ...Array.from(GEMINI_INTERACTIONS_TTS_MODELS, speech),
];

/** A single Gemini ID can run through a different command for each task. */
export function geminiTaskRoute(cap: ModelCapability, task: Task): ModelCapability {
  if (task === cap.tasks[0] || !cap.tasks.includes(task)) return cap;
  const route = (
    command: string,
    args: string,
    inputs: ModelCapability["inputs"],
  ): ModelCapability => ({
    ...cap,
    command,
    example: `multix ${command} ${args} --model ${cap.model}`,
    inputs,
  });
  const file = { type: "string", required: true } as const;
  switch (task) {
    case "transcription":
      return route("gemini transcribe", "--files interview.mp3", {
        files: { type: "array", required: true, note: "Audio or video files" },
        prompt: { type: "string" },
      });
    case "image-edit": {
      const { num_images, ...inputs } = cap.inputs;
      return route("gemini image-to-image", '--ref photo.jpg --prompt "Make it a watercolor"', {
        ...inputs,
        ref: { type: "array", required: true, note: "One or more reference images" },
      });
    }
    case "image-to-video": {
      const { reference_images, ...inputs } = cap.inputs;
      return route("gemini image-to-video", 'photo.jpg --prompt "Pan left"', {
        ...inputs,
        imagePath: file,
        last_frame: { type: "string", note: "Optional closing frame" },
      });
    }
    case "video-edit": {
      const { duration, ...inputs } = cap.inputs;
      return {
        ...route("gemini edit-video", '--video clip.mp4 --prompt "Make it night"', {
          ...inputs,
          video: { type: "string", note: "Local video, up to 15 seconds" },
          interaction_id: { type: "string", note: "Stored interaction instead of --video" },
        }),
        required_any: [["video"], ["interaction_id"]],
      };
    }
    default:
      return cap;
  }
}
