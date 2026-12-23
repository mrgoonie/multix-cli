/**
 * VieNeu routing, formats and limits for its two separate backends.
 * Runtime-neutral: no node:* imports and no env access.
 *
 * - cloud: the hosted service at https://api.vieneu.io/api/v1 (engine v4).
 *   Docs: https://docs.vieneu.io/docs/cloud-api/overview (contract:
 *   https://docs.vieneu.io/openapi.json).
 * - local: a VieNeu-TTS v3 Turbo server the user runs (the `VIENEU_LOCAL_*`
 *   constants). Contract: apps/openai_speech.py in
 *   https://github.com/pnnbao97/VieNeu-TTS.
 *
 * They have different voices, keys and options. A run uses the backend its
 * --mode names and never falls back to the other.
 */

export const VIENEU_PROVIDER = "vieneu";
export const DEFAULT_VIENEU_CLOUD_BASE_URL = "https://api.vieneu.io/api/v1";

/** Cloud base URL override and key env name, shared by the key lookup and `multix check`. */
export const VIENEU_ROUTING = {
  name: "VIENEU_CLOUD_BASE_URL",
  defaultUrl: DEFAULT_VIENEU_CLOUD_BASE_URL,
  keyEnvs: ["VIENEU_API_KEY"],
} as const;

/** Keys are made on the Developer page of the VieNeu web app (needs an active token grant). */
export const VIENEU_API_KEY_LINK = "https://docs.vieneu.io/docs/cloud-api/quickstart/";
/** Cloned voices are enrolled in the web Studio; the API has no enrolment route. */
export const VIENEU_CLONE_LINK = "https://vieneu.io/#/clone";

/** The only engine the cloud API accepts since 2026-09-24. */
export const VIENEU_ENGINE = "v4";
export const VIENEU_MODES = ["cloud", "local"] as const;
export type VieneuMode = (typeof VIENEU_MODES)[number];

export const VIENEU_FORMATS = ["mp3", "wav", "opus", "pcm", "ulaw"] as const;
export type VieneuFormat = (typeof VIENEU_FORMATS)[number];
/** Formats that are raw samples, so streamed chunks join into valid audio. */
export const VIENEU_STREAM_FORMATS = ["pcm", "ulaw"] as const;
export const VIENEU_STREAM_MODES = ["sse", "audio"] as const;
export type VieneuStreamMode = (typeof VIENEU_STREAM_MODES)[number];

export const VIENEU_SAMPLE_RATES = [8000, 16000, 22050, 24000, 44100, 48000] as const;

/** Speed the engine honours (the OpenAI route clamps anything else into this range). */
export const VIENEU_SPEED_MIN = 0.5;
export const VIENEU_SPEED_MAX = 3;
/** `input` / `text` maxLength on every synthesis route. */
export const VIENEU_MAX_CHARS = 50_000;
/** GET /v1/tts?ids= takes at most this many ids. */
export const VIENEU_MAX_BATCH_IDS = 50;

/** Inline cue tags v4 renders (GET /v1/emotion-tags?engine=v4); it deletes every other [tag]. */
export const VIENEU_V4_CUE_TAGS = ["cười", "thở dài", "hắng giọng", "ừm", "shh"];
/** Spellings v4 accepts for the same cues. */
export const VIENEU_V4_CUE_ALIASES = [
  "chuckle",
  "cuoi",
  "sigh",
  "tho dai",
  "clear throat",
  "hang giong",
  "uhm",
  "um",
];
/** A pause tag: [0.5], [2], [1,5], [1.5s], [2 giây], up to 10 seconds (since 2026-11-05). */
export function isVieneuPauseTag(tag: string): boolean {
  const m = /^(\d+(?:[.,]\d+)?)\s*(?:s|giây)?$/u.exec(tag.trim());
  return m !== null && Number((m[1] ?? "").replace(",", ".")) <= 10;
}

/** Container each format comes back in, as sniffed from its first bytes (raw formats have none). */
export const VIENEU_CONTAINER: Record<VieneuFormat, "mp3" | "wav" | "ogg" | null> = {
  mp3: "mp3",
  wav: "wav",
  opus: "ogg",
  pcm: null,
  ulaw: null,
};

/** File extensions accepted for --output per format. */
export const VIENEU_EXTENSIONS: Record<VieneuFormat, readonly string[]> = {
  mp3: ["mp3"],
  wav: ["wav"],
  opus: ["opus", "ogg"],
  pcm: ["pcm", "raw"],
  ulaw: ["ulaw", "ul", "raw"],
};

/**
 * Sample rate of the audio a request returns: opus is always 48 kHz, ulaw 8 kHz,
 * pcm defaults to 24 kHz, the rest to 48 kHz (docs: OpenAI-compatible, Formats).
 */
export function vieneuDefaultSampleRate(format: VieneuFormat): number {
  if (format === "ulaw") return 8000;
  if (format === "pcm") return 24000;
  return 48000;
}

/** Job states of GET /v1/tts/{jobId}. */
export const VIENEU_JOB_TERMINAL = new Set(["completed", "failed"]);

// ---------------------------------------------------------------------------
// Self-hosted VieNeu-TTS v3 Turbo server

/** Local base URL and key env names. The cloud key is deliberately not among them. */
export const VIENEU_LOCAL_ROUTING = {
  name: "VIENEU_LOCAL_BASE_URL",
  defaultUrl: "http://127.0.0.1:8000/v1",
  keyEnvs: ["VIENEU_LOCAL_API_KEY"],
} as const;
export const VIENEU_LOCAL_DOCS_LINK =
  "https://github.com/pnnbao97/VieNeu-TTS/blob/main/docs/streaming.md";

/** The one model the server loads, whatever `model` a request names. */
export const VIENEU_LOCAL_MODEL = "vieneu-v3-turbo";
export const VIENEU_LOCAL_FORMATS = ["wav", "pcm"] as const;
export type VieneuLocalFormat = (typeof VIENEU_LOCAL_FORMATS)[number];
export const VIENEU_LOCAL_SAMPLE_RATES = [48000, 24000, 16000, 8000] as const;
export const VIENEU_LOCAL_DEFAULT_SAMPLE_RATE = 48000;
/** `input` max_length, in Unicode code points. */
export const VIENEU_LOCAL_MAX_CHARS = 20_000;

export interface VieneuLocalRange {
  min: number;
  max: number;
  integer?: boolean;
  /** The lower bound itself is refused. */
  exclusiveMin?: boolean;
}

/** Sampling fields of the speech request with the ranges the server validates. */
export const VIENEU_LOCAL_SAMPLING = {
  temperature: { min: 0, max: 2 },
  top_k: { min: 1, max: 1024, integer: true },
  top_p: { min: 0, max: 1, exclusiveMin: true },
  repetition_penalty: { min: 1, max: 2 },
  max_chars: { min: 64, max: 512, integer: true },
} as const satisfies Record<string, VieneuLocalRange>;
export type VieneuLocalSampling = { -readonly [K in keyof typeof VIENEU_LOCAL_SAMPLING]?: number };

/** Largest reference clip POST /v1/voices accepts. */
export const VIENEU_LOCAL_MAX_CLIP_BYTES = 20 * 1024 * 1024;
export const VIENEU_LOCAL_CLIP_EXTENSIONS = ["wav", "mp3", "flac", "ogg", "m4a"] as const;
/** Clip length upstream recommends for cloning, in seconds. */
export const VIENEU_LOCAL_CLIP_SECONDS = { min: 3, max: 8 } as const;
/** A voice name or description: 1-64 letters, digits, spaces, `.`, `-`, `_`, starting with a letter or digit. */
export const VIENEU_LOCAL_LABEL = /^[\p{L}\p{N}][\p{L}\p{N}_ .-]{0,63}$/u;
