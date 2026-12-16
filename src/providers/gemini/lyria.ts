/**
 * Lyria music generation over the Gemini Interactions API
 * (POST /v1beta/interactions), runtime-neutral: no node:* imports, no env or
 * disk access, so a Worker can reuse the request and response handling.
 *
 * - `lyria-3-clip-preview`: 30-second clip, MP3.
 * - `lyria-3.5`: full song (up to about 3 minutes, steered by the prompt),
 *   MP3 by default or WAV through `response_format`; up to 10 images.
 * - `lyria-4` (paid tier only): full song of about 45 s to 5 min, 48 kHz
 *   stereo MP3 (default) or WAV. No images (Google answers 400). Takes one
 *   instrumental MP3/WAV reference (3 s to about 307 s, no vocals) and edits
 *   a stored lyria-4 interaction through `previous_interaction_id`; every
 *   turn is billed as one request.
 *
 * Requests are stored background interactions: the submit returns the id at
 * once and the song is read with GET /v1beta/interactions/{id}.
 *
 * Lyrics and section timing are plain prompt text (`[Verse]`,
 * `[0:00 - 0:10] Intro: …`). The response carries the song as a base64 audio
 * block in a `model_output` step, and the lyrics or song structure as text
 * blocks next to it.
 *
 * Reference: https://ai.google.dev/gemini-api/docs/music-generation
 */

import { ProviderError, ValidationError } from "../../core/errors.js";

export const LYRIA_CLIP_MODEL = "lyria-3-clip-preview";
export const LYRIA_SONG_MODEL = "lyria-3.5";
export const LYRIA_4_MODEL = "lyria-4";

/** The cheapest model: one 30-second clip. */
export const MUSIC_MODEL_DEFAULT = LYRIA_CLIP_MODEL;

export const MUSIC_OUTPUT_FORMATS = ["mp3", "wav"] as const;
export type MusicOutputFormat = (typeof MUSIC_OUTPUT_FORMATS)[number];

export interface LyriaModelSpec {
  formats: readonly MusicOutputFormat[];
  /** Length of the song, in words; the clip model always returns 30 s. */
  duration: string;
  /** Takes reference images. */
  images: boolean;
  /** Takes one instrumental audio reference. */
  audio: boolean;
  /** Edits a stored interaction of the same model (previous_interaction_id). */
  edits: boolean;
}

export const LYRIA_MODELS: Readonly<Record<string, LyriaModelSpec>> = {
  [LYRIA_CLIP_MODEL]: {
    formats: ["mp3"],
    duration: "30 seconds",
    images: true,
    audio: false,
    edits: false,
  },
  [LYRIA_SONG_MODEL]: {
    formats: ["mp3", "wav"],
    duration: "up to about 3 minutes",
    images: true,
    audio: false,
    edits: false,
  },
  [LYRIA_4_MODEL]: {
    formats: ["mp3", "wav"],
    duration: "about 45 seconds to 5 minutes",
    images: false,
    audio: true,
    edits: true,
  },
};

/** Models whose spec allows `pick`, for error messages. */
function modelsWith(pick: (spec: LyriaModelSpec) => boolean): string {
  return Object.entries(LYRIA_MODELS)
    .filter(([, spec]) => pick(spec))
    .map(([id]) => id)
    .join(" or ");
}

/** Audio reference limits Google documents for lyria-4. */
export const LYRIA_AUDIO_MIN_SECONDS = 3;
export const LYRIA_AUDIO_MAX_SECONDS = 307;
export const LYRIA_AUDIO_MIME_TYPES: ReadonlySet<string> = new Set(["audio/mpeg", "audio/wav"]);

/**
 * How the audio reference is used. Google picks the mode from the prompt
 * wording, so each mode adds one plain sentence to the prompt:
 * - "style": a new song inspired by the clip (about a 30 s style window);
 * - "arrange": build on the clip itself, locked to its timeline.
 */
export const LYRIA_AUDIO_MODES = ["style", "arrange"] as const;
export type LyriaAudioMode = (typeof LYRIA_AUDIO_MODES)[number];

const AUDIO_MODE_TEXT: Record<LyriaAudioMode, string> = {
  style:
    "Use the attached audio only as a style reference (groove, tempo, instrument palette) for a new song.",
  arrange: "Build directly on the attached audio and keep its timeline.",
};

export interface LyriaAudio {
  mimeType: string;
  /** Base64 bytes (inline), or */
  data?: string;
  /** a Files API URI (larger files; it expires after 48 hours). */
  uri?: string;
}

export function isLyriaModel(model: string): boolean {
  return Object.hasOwn(LYRIA_MODELS, model);
}

/** Images the Interactions API takes alongside a Lyria prompt. */
export const LYRIA_MAX_IMAGES = 10;

export interface LyriaImage {
  mimeType: string;
  /** Base64 image bytes. */
  data: string;
}

export interface LyriaRequest {
  model: string;
  prompt: string;
  /** Lyrics with optional section tags; sent as part of the prompt text. */
  lyrics?: string;
  images?: LyriaImage[];
  /** lyria-4: one instrumental reference clip. */
  audio?: LyriaAudio;
  audioMode?: LyriaAudioMode;
  /** lyria-4: edit this stored interaction (a new billed turn). */
  previousInteractionId?: string;
  outputFormat?: MusicOutputFormat;
}

/** Reject a model, format or input the selected Lyria model does not take, before any request. */
export function validateLyriaRequest(req: LyriaRequest): void {
  const spec = LYRIA_MODELS[req.model];
  if (!spec) {
    throw new ValidationError(
      `--model must be one of: ${Object.keys(LYRIA_MODELS).join(", ")} (got "${req.model}")`,
    );
  }
  if (!req.prompt.trim()) throw new ValidationError("--prompt must not be empty");
  if (req.lyrics !== undefined && !req.lyrics.trim()) {
    throw new ValidationError("--lyrics must not be empty");
  }
  const format = req.outputFormat ?? "mp3";
  if (!spec.formats.includes(format)) {
    throw new ValidationError(
      `${req.model} returns ${spec.formats.join("|")} only; --output-format ${format} needs ${modelsWith((m) => m.formats.includes(format))}`,
    );
  }
  const images = req.images ?? [];
  if (images.length > 0 && !spec.images) {
    throw new ValidationError(
      `${req.model} does not take images; use ${modelsWith((m) => m.images)} for --image`,
    );
  }
  if (req.audio && !spec.audio) {
    throw new ValidationError(
      `${req.model} does not take an audio reference; --audio needs ${modelsWith((m) => m.audio)}`,
    );
  }
  if (req.audio) {
    if (!LYRIA_AUDIO_MIME_TYPES.has(req.audio.mimeType)) {
      throw new ValidationError(
        `Lyria takes an MP3 or WAV audio reference (got ${req.audio.mimeType})`,
      );
    }
    if (!req.audio.data === !req.audio.uri) {
      throw new ValidationError("An audio reference needs inline data or a Files API URI");
    }
  }
  if (req.audioMode !== undefined) {
    if (!req.audio) throw new ValidationError("--audio-mode needs --audio");
    if (!(LYRIA_AUDIO_MODES as readonly string[]).includes(req.audioMode)) {
      throw new ValidationError(`--audio-mode must be one of: ${LYRIA_AUDIO_MODES.join(", ")}`);
    }
  }
  if (req.previousInteractionId !== undefined && !spec.edits) {
    throw new ValidationError(
      `${req.model} cannot edit an earlier song; --previous-interaction-id needs ${modelsWith((m) => m.edits)}`,
    );
  }
  if (images.length > LYRIA_MAX_IMAGES) {
    throw new ValidationError(
      `Lyria takes at most ${LYRIA_MAX_IMAGES} images (got ${images.length})`,
    );
  }
  for (const img of images) {
    if (!/^image\/(png|jpeg|webp|heic|heif)$/.test(img.mimeType)) {
      throw new ValidationError(`Unsupported image type for Lyria: ${img.mimeType}`);
    }
  }
}

/** The prompt text Lyria receives: the description (and audio mode), then the lyrics when given. */
export function lyriaPromptText(
  req: Pick<LyriaRequest, "prompt" | "lyrics" | "audioMode">,
): string {
  const prompt = req.audioMode
    ? `${AUDIO_MODE_TEXT[req.audioMode]} ${req.prompt.trim()}`
    : req.prompt.trim();
  if (req.lyrics === undefined) return prompt;
  return `${prompt}\n\nUse the following lyrics:\n${req.lyrics.trim()}`;
}

/** Build the POST /v1beta/interactions body for a Lyria request. */
export function buildLyriaInteractionBody(req: LyriaRequest): Record<string, unknown> {
  validateLyriaRequest(req);
  const text = lyriaPromptText(req);
  const images = req.images ?? [];
  const media: Record<string, unknown>[] = [
    ...images.map((img) => ({ type: "image", mime_type: img.mimeType, data: img.data })),
    ...(req.audio
      ? [
          {
            type: "audio",
            mime_type: req.audio.mimeType,
            ...(req.audio.data ? { data: req.audio.data } : { uri: req.audio.uri }),
          },
        ]
      : []),
  ];
  const body: Record<string, unknown> = {
    model: req.model,
    input: media.length === 0 ? text : [{ type: "text", text }, ...media],
    // A stored background interaction answers at once with its id, so a song
    // that outlives the connection can still be fetched by GET (music-status).
    store: true,
    background: true,
  };
  if (req.previousInteractionId) body.previous_interaction_id = req.previousInteractionId;
  // MP3 is the default; only WAV is asked for explicitly.
  if (req.outputFormat === "wav") body.response_format = { type: "audio", mime_type: "audio/wav" };
  return body;
}

export interface LyriaResult {
  /** Interaction id (stored interactions only). */
  id?: string;
  audio: { mimeType: string; data: string };
  /** Lyrics or song structure the model returned, if any. */
  text?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Content blocks the model produced: `model_output` steps, or the older top-level `outputs`. */
function outputBlocks(resp: Record<string, unknown>): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  if (Array.isArray(resp.steps)) {
    for (const step of resp.steps) {
      const s = asRecord(step);
      if (s?.type !== "model_output" || !Array.isArray(s.content)) continue;
      for (const c of s.content) {
        const block = asRecord(c);
        if (block) blocks.push(block);
      }
    }
  } else if (Array.isArray(resp.outputs)) {
    for (const o of resp.outputs) {
      const block = asRecord(o);
      if (block) blocks.push(block);
    }
  }
  return blocks;
}

/**
 * Read a Lyria Interaction: the last audio block (as the SDK's `output_audio`)
 * and the text blocks. A non-completed status, or a response without audio,
 * is a ProviderError that carries the model's text (often the safety reason).
 */
export function parseLyriaInteraction(resp: unknown): LyriaResult {
  const r = asRecord(resp);
  if (!r) throw new ProviderError("Malformed Lyria response (not a JSON object)", "gemini");
  const id = typeof r.id === "string" ? r.id : undefined;
  const blocks = outputBlocks(r);
  const text = blocks
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n")
    .trim();
  if (typeof r.status === "string" && r.status !== "completed") {
    const err = asRecord(r.error);
    const detail = typeof err?.message === "string" ? `: ${err.message}` : text ? `: ${text}` : "";
    throw new ProviderError(`Lyria interaction ${r.status}${detail}`, "gemini");
  }
  let audio: LyriaResult["audio"] | undefined;
  for (const b of blocks) {
    if (b.type !== "audio" || typeof b.data !== "string" || b.data.length === 0) continue;
    const mime = typeof b.mime_type === "string" ? b.mime_type : b.mimeType;
    audio = { mimeType: typeof mime === "string" ? mime : "audio/mpeg", data: b.data };
  }
  if (!audio) {
    throw new ProviderError(
      `Lyria returned no audio${text ? `: ${text.slice(0, 500)}` : " (empty response)"}`,
      "gemini",
    );
  }
  return { ...(id ? { id } : {}), audio, ...(text ? { text } : {}) };
}

/**
 * Small, log-safe view of a Lyria interaction: status, model and the audio's
 * type and size, never the audio bytes.
 */
export function summarizeLyriaInteraction(resp: unknown): Record<string, unknown> {
  const r = asRecord(resp) ?? {};
  const summary: Record<string, unknown> = {
    interaction_id: r.id,
    status: r.status,
    model: r.model,
  };
  if (typeof r.created === "string") summary.created_at = r.created;
  if (typeof r.updated === "string") summary.updated_at = r.updated;
  const blocks = outputBlocks(r);
  const audio = blocks.filter((b) => b.type === "audio" && typeof b.data === "string").pop();
  if (audio) {
    const mime = audio.mime_type ?? audio.mimeType;
    const data = audio.data as string;
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    summary.audio = {
      mime_type: typeof mime === "string" ? mime : "audio/mpeg",
      bytes: Math.floor((data.length * 3) / 4) - padding,
    };
  }
  const text = blocks
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n")
    .trim();
  if (text) summary.text = text.slice(0, 2000);
  if (r.usage !== undefined) summary.usage = r.usage;
  if (r.error !== undefined) summary.error = r.error;
  return summary;
}

/** True when an interaction names a Lyria model (or names none, which Google omits at times). */
export function isLyriaInteraction(resp: unknown): boolean {
  const model = asRecord(resp)?.model;
  if (typeof model !== "string" || !model) return true;
  return isLyriaModel(model.replace(/^models\//, ""));
}
