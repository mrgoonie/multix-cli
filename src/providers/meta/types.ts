/** Meta Model API request and response shapes (runtime-neutral). */

import type { FetchLike } from "../../core/fetch-json.js";
import type { SamFrame } from "./sam-output.js";

export interface MetaClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

/** CreateImageRequest / EditImageBodyJsonParam; `images` (URLs or data URLs) makes it an edit. */
export interface MetaImageRequest {
  model: string;
  prompt: string;
  images?: string[];
  n?: number;
  size?: string;
  output_format?: string;
  reasoning_strength?: "low" | "high";
  moderation?: string;
  [extra: string]: unknown;
}

export interface MetaImagesResponse {
  created?: number;
  data: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
  output_format?: string;
  size?: string;
  usage?: Record<string, unknown>;
}

type MediaRef<K extends string> = { [P in K]?: string } & { file_id?: string };

export interface MetaVideoRequest {
  model: string;
  prompt: string;
  reference_images?: MediaRef<"image_url">[];
  reference_videos?: Array<MediaRef<"video_url"> & { video_id?: string }>;
  reference_audios?: MediaRef<"audio_url">[];
  previous_video?: MediaRef<"video_url"> & { video_id?: string };
  duration?: number | "auto";
  resolution?: string;
  ratio?: string;
  moderation?: string;
  [extra: string]: unknown;
}

export interface MetaVideo {
  id: string;
  object?: "video";
  model?: string;
  status: "queued" | "in_progress" | "completed" | "failed";
  created_at?: number;
  completed_at?: number;
  prompt?: string;
  size?: string;
  seconds?: string;
  error?: { code: string; message: string; retryable?: boolean; block_reasons?: unknown[] };
  data?: { url?: string };
}

export interface MetaTranscribeRequest {
  model: string;
  audioEncoding: "WAV" | "OGG_OPUS";
  mode?: "PUSH_TO_TALK" | "ENDPOINTING" | "DIARIZATION";
  keywords?: string[];
  languageBias?: string[];
}

export interface MetaTranscribeResponse {
  sessionId: string;
  transcript: string;
  audioDurationMs: number;
  turns: Array<{
    turnId: number;
    startMs: number;
    endMs: number;
    transcript: string;
    speaker?: string;
  }>;
}

export interface MetaSegmentRequest {
  model: string;
  /** A short noun phrase, or Meta's object-prompt text. */
  prompt: string;
  media: { kind: "image" | "video"; url: string };
  maskEncoding?: "lossless" | "one_bit";
  includeConfidence?: boolean;
  direction?: "both" | "forward" | "backward";
}

export interface MetaSegmentResult {
  id?: string;
  frames: SamFrame[];
  /** Output lines multix could not parse, kept verbatim. */
  parse_errors?: { line: number; error: string; text: string }[];
  usage?: Record<string, unknown>;
}

export interface MetaModel {
  id: string;
  object?: string;
  created?: number;
  owned_by?: string;
}
