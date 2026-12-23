/**
 * Provider category names (fal, Atlas Cloud and WaveSpeedAI all use
 * "<input>-to-<output>") as modalities and multix tasks. A task is set only
 * where the category settles it: "text-to-audio" covers speech, music and
 * sound effects, so it has an output modality but no task. Runtime-neutral.
 */

import type { Modality, Task } from "../../capabilities/capability-types.js";

export interface CategoryCapability {
  tasks: Task[];
  input_modalities: Modality[];
  output_modalities: Modality[];
}

const TASK_OF: Readonly<Record<string, Task>> = {
  "text-to-image": "image",
  "image-to-image": "image-edit",
  "text-to-video": "video",
  "image-to-video": "image-to-video",
  "video-to-video": "video-edit",
  "text-to-speech": "speech",
  "speech-to-text": "transcription",
  "text-to-3d": "3d",
  "image-to-3d": "3d",
};

const MODALITY_OF: Readonly<Record<string, Modality>> = {
  text: "text",
  image: "image",
  video: "video",
  audio: "audio",
  speech: "audio",
  "3d": "3d",
};

/** What a category says about a model; empty lists for a category multix does not know. */
export function categoryCapability(category: string | undefined): CategoryCapability {
  const none = { tasks: [], input_modalities: [], output_modalities: [] };
  const match = category?.match(/^([a-z0-9]+)-to-([a-z0-9]+)$/);
  if (!category || !match) return none;
  const input = Object.hasOwn(MODALITY_OF, match[1] ?? "") ? MODALITY_OF[match[1] as string] : null;
  const output = Object.hasOwn(MODALITY_OF, match[2] ?? "")
    ? MODALITY_OF[match[2] as string]
    : null;
  const task = Object.hasOwn(TASK_OF, category) ? TASK_OF[category] : undefined;
  return {
    tasks: task ? [task] : [],
    input_modalities: input ? [input] : [],
    output_modalities: output ? [output] : [],
  };
}

/** Categories that are not media generation, and why they are left out. */
const EXCLUDED: Readonly<Record<string, string>> = {
  llm: "text_only",
  vision: "text_only",
  json: "text_only",
  training: "training",
  "lora-training": "training",
};

/**
 * Why a category is outside the media catalogue, or undefined when it belongs.
 * Models that only return text or data are left out; transcription is a
 * multix media task and stays.
 */
export function excludedCategory(category: string | undefined): string | undefined {
  if (!category) return undefined;
  if (Object.hasOwn(EXCLUDED, category)) return EXCLUDED[category];
  return /-to-(text|json)$/.test(category) && category !== "speech-to-text"
    ? "text_only"
    : undefined;
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*(\/[A-Za-z0-9][A-Za-z0-9_.-]*){0,7}$/;

/** A listed id that is safe in a URL path and as one command argument, or undefined. */
export function safeModelId(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.length <= 200 &&
    MODEL_ID.test(value) &&
    !value.includes("..")
    ? value
    : undefined;
}
