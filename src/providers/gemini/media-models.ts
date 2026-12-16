/**
 * Gemini media model discovery, runtime-neutral (no node:* imports): read
 * GET /v1beta/models page by page with a key, keep only models that produce
 * media (image, video, speech, music or other audio) and say which tasks each
 * serves.
 *
 * The Models API reports no output modality (only `supportedGenerationMethods`,
 * and `generateContent` serves text-only and media models alike), so media
 * output is never inferred from a method. It comes from the model families
 * Google's own model pages document, listed in MEDIA_FAMILIES with their
 * source. A model no family matches is left out of media results, so a
 * text-only model (even one that accepts images or audio) never shows up, and
 * neither does a new family until it is added here from Google's specs.
 *
 * What one key lists is that key's availability: the CLI caches it per key and
 * nothing here sends it anywhere else.
 */

import type { DiscoveredModel, Task } from "../../capabilities/capability-types.js";
import { type FetchLike, fetchJson } from "../../core/fetch-json.js";
import { LYRIA_REALTIME_MODEL } from "./lyria-realtime.js";
import { LYRIA_MODELS } from "./lyria.js";
import { isOmniVideoModel, isVeoVideoModel } from "./models.js";
import { GEMINI_TTS_MODELS } from "./voices.js";

export const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";

/** Largest page the Models API serves. */
const PAGE_SIZE = 1000;
/** Pages read before the list is reported as possibly incomplete. */
const MAX_PAGES = 10;
const TIMEOUT_MS = 15_000;

export interface MediaFamily {
  /** Matched against the canonical id (no `models/` prefix). */
  pattern: RegExp;
  output: "image" | "video" | "speech" | "music" | "audio";
  tasks: readonly Task[];
  source: string;
}

/** Model families whose output Google documents, checked 2026-12-16. Order matters: first match wins. */
export const MEDIA_FAMILIES: readonly MediaFamily[] = [
  {
    pattern: /^lyria-/,
    output: "music",
    tasks: ["music"],
    source: "https://ai.google.dev/gemini-api/docs/music-generation",
  },
  {
    pattern: /^veo-/,
    output: "video",
    tasks: ["video", "image-to-video"],
    source: "https://ai.google.dev/gemini-api/docs/video",
  },
  {
    pattern: /^gemini-omni-/,
    output: "video",
    tasks: ["video", "image-to-video", "video-edit"],
    source: "https://ai.google.dev/gemini-api/docs/video",
  },
  {
    pattern: /^imagen-/,
    output: "image",
    tasks: ["image"],
    source: "https://ai.google.dev/gemini-api/docs/imagen",
  },
  {
    // Nano Banana: gemini-2.5-flash-image, gemini-3-pro-image-preview, …-image-generation.
    pattern: /^(gemini-[a-z0-9.-]*-image(-[a-z0-9.-]+)?|nano-banana[a-z0-9.-]*)$/,
    output: "image",
    tasks: ["image", "image-edit"],
    source: "https://ai.google.dev/gemini-api/docs/image-generation",
  },
  {
    pattern: /^gemini-[a-z0-9.-]*-tts(-[a-z0-9.-]+)?$/,
    output: "speech",
    tasks: ["speech"],
    source: "https://ai.google.dev/gemini-api/docs/speech-generation",
  },
  {
    // Live API models that answer with native audio (conversational, not a multix command).
    pattern: /^gemini-[a-z0-9.-]*native-audio[a-z0-9.-]*$/,
    output: "audio",
    tasks: ["speech"],
    source: "https://ai.google.dev/gemini-api/docs/live",
  },
];

/** `models/gemini-2.5-flash` → `gemini-2.5-flash`; anything unsafe → undefined. */
export function canonicalGeminiId(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const id = name.trim().replace(/^models\//, "");
  return /^[a-z0-9][a-z0-9.-]{0,127}$/i.test(id) ? id.toLowerCase() : undefined;
}

/** The documented media family of a model id, or undefined (text-only or unknown). */
export function geminiMediaFamily(id: string): MediaFamily | undefined {
  if (/embedding|^aqa$/.test(id)) return undefined;
  return MEDIA_FAMILIES.find((f) => f.pattern.test(id));
}

interface GeminiModelResource {
  name?: unknown;
  displayName?: unknown;
  supportedGenerationMethods?: unknown;
}

interface ModelsPage {
  models?: GeminiModelResource[];
  nextPageToken?: unknown;
}

/** Display text with control characters removed (it reaches terminals). */
function text(v: unknown): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim() : "";
  return s || undefined;
}

export interface GeminiListing {
  url: string;
  /** Every media model, once per task it serves. */
  models: DiscoveredModel[];
  /** True when more pages were promised than were read. */
  truncated?: boolean;
  /** Ids the listing named that no media family matched (text-only or unknown). */
  skipped: number;
}

/**
 * Read every page of the Models API with `apiKey` and return the media models
 * (deduplicated by canonical id). Throws on a network, HTTP or shape error,
 * so the caller can fall back to a cached or verified list.
 */
export async function listGeminiMediaModels(
  apiKey: string,
  opts: { fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<GeminiListing> {
  const seen = new Set<string>();
  const models: DiscoveredModel[] = [];
  const seenTokens = new Set<string>();
  let skipped = 0;
  let token: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = `pageSize=${PAGE_SIZE}${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`;
    const body = await fetchJson<ModelsPage>({
      url: `${GEMINI_MODELS_URL}?${query}`,
      headers: { "x-goog-api-key": apiKey },
      timeoutMs: opts.timeoutMs ?? TIMEOUT_MS,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
    if (!body || !Array.isArray(body.models)) {
      throw new Error("Gemini models response has no models list");
    }
    for (const m of body.models) {
      const id = canonicalGeminiId(m?.name);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const family = geminiMediaFamily(id);
      if (!family) {
        skipped++;
        continue;
      }
      const name = text(m.displayName);
      for (const task of family.tasks) {
        models.push({ provider: "gemini", model: id, task, ...(name ? { name } : {}) });
      }
    }
    token = text(body.nextPageToken);
    if (!token) return { url: GEMINI_MODELS_URL, models, skipped };
    // A repeated token or an empty page would only repeat requests: stop and say so.
    if (body.models.length === 0 || seenTokens.has(token)) break;
    seenTokens.add(token);
  }
  return { url: GEMINI_MODELS_URL, models, truncated: true, skipped };
}

/** The media models of a listing that serve `task`. */
export function geminiModelsForTask(listing: GeminiListing, task: Task): DiscoveredModel[] {
  return listing.models.filter((m) => m.task === task);
}

/**
 * The gemini command whose own model list takes `id` for `task`, or undefined.
 * Mirrors each command's check (image commands refuse only Imagen ids, so any
 * discovered Gemini image id that is not `imagen-*` runs; Omni/Veo prefix, TTS
 * list, Lyria ids), so an id named here is one the command accepts, not one
 * known to work for every option.
 */
/** Imagen ids, which `gemini generate` refuses (it runs only Gemini image models). */
function isImagenModel(id: string): boolean {
  return /^(models\/)?imagen-/.test(id);
}

export function geminiCommandFor(id: string, task: Task): string | undefined {
  switch (task) {
    case "image":
      return isImagenModel(id) ? undefined : "gemini generate";
    case "image-edit":
      return isImagenModel(id) ? undefined : "gemini image-to-image";
    case "video":
      return isOmniVideoModel(id) || isVeoVideoModel(id) ? "gemini generate-video" : undefined;
    case "image-to-video":
      return isOmniVideoModel(id) || isVeoVideoModel(id) ? "gemini image-to-video" : undefined;
    case "video-edit":
      return isOmniVideoModel(id) ? "gemini edit-video" : undefined;
    case "speech":
      return GEMINI_TTS_MODELS.has(id) ? "gemini generate-speech" : undefined;
    case "music":
      if (Object.hasOwn(LYRIA_MODELS, id)) return "gemini generate-music";
      return id === LYRIA_REALTIME_MODEL ? "gemini music-live" : undefined;
    default:
      return undefined;
  }
}
