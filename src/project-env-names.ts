/**
 * Variable names a project-level `.env` may set: the names multix itself
 * reads, minus the opt-ins a repository must not switch on for the user.
 * Anything else in a project `.env` (NODE_OPTIONS, npm_config_*, LD_PRELOAD,
 * proxy and TLS settings, …) is ignored by loadEnv, so a cloned repository
 * cannot change how multix or the tools it spawns behave.
 *
 * Built from the constants the providers export where they exist; settings
 * that are read inline are listed by hand below. Unit tests check the list
 * against `.env.example` and against the names the source reads in the
 * common forms (process.env reads, resolveKey calls, *_ENV constants, any
 * `MULTIX_*` literal); a name read some other way must be added here by hand.
 */

import { ALLOW_PROJECT_BASE_URL_ENV, envNameKey } from "./core/env-loader.js";
import { MAX_DOWNLOAD_ENV } from "./core/http-client.js";
import { ATLAS_MODEL_ENV, MAX_UPLOAD_ENV } from "./providers/atlascloud/commands/env.js";
import { ATLAS_ROUTING } from "./providers/atlascloud/models.js";
import { BYTEPLUS_ROUTING } from "./providers/byteplus/models.js";
import {
  CLOUDFLARE_ACCOUNT_ID_ENV,
  CLOUDFLARE_GATEWAY_ID_ENV,
  CLOUDFLARE_VIDEO_CREDENTIALS,
} from "./providers/cloudflare/models.js";
import { FAL_MAX_UPLOAD_ENV } from "./providers/fal/local-files.js";
import { FAL_ROUTING } from "./providers/fal/models.js";
import { UPLOAD_MIN_KBPS_ENV } from "./providers/gemini/local-files.js";
import { HEYGEN_ROUTING } from "./providers/heygen/models.js";
import {
  ITERACOMPUTE_IMAGE_MODEL_ENV,
  ITERACOMPUTE_ROUTING,
} from "./providers/iteracompute/models.js";
import { LEONARDO_ROUTING } from "./providers/leonardo/models.js";
import {
  META_IMAGE_MODEL_ENV,
  META_ROUTING,
  META_VIDEO_MODEL_ENV,
} from "./providers/meta/models.js";
import { PROVIDER_KEYS } from "./providers/provider-keys.js";
import { REPLICATE_ROUTING } from "./providers/replicate/models.js";
import { RUNWAY_ROUTING } from "./providers/runway/models.js";
import {
  SUME_IMAGE_MODEL_ENV,
  SUME_ROUTING,
  SUME_VIDEO_MODEL_ENV,
} from "./providers/sume/models.js";
import {
  TOAPIS_IMAGE_MODEL_ENV,
  TOAPIS_ROUTING,
  TOAPIS_VIDEO_MODEL_ENV,
} from "./providers/toapis/models.js";
import {
  TOPVIEW_PLATFORM_ROUTING,
  TOPVIEW_ROUTING,
  TOPVIEW_UID_ENV,
} from "./providers/topview/models.js";
import { VIENEU_LOCAL_ROUTING, VIENEU_ROUTING } from "./providers/vieneu/models.js";
import { WAVESPEED_ROUTING } from "./providers/wavespeed/models.js";

/**
 * Names multix reads that a project `.env` may NOT set: opt-ins that widen
 * what a repository can do with the user's keys. MULTIX_LEGACY_CLAUDE_ENV
 * would load credentials from the home folder's `.claude` files into a run
 * the repository controls. Set these in the shell or ~/.multix/.env.
 */
export const PROJECT_ENV_EXCLUDED: ReadonlySet<string> = new Set([
  ALLOW_PROJECT_BASE_URL_ENV,
  "MULTIX_LEGACY_CLAUDE_ENV",
  // Would let a repository choose where the run ledger (argv, prompts) is written.
  "MULTIX_HISTORY_FILE",
  // Only the executor can redirect reports into a hosted job's output directory.
  "MULTIX_JOB_OUTPUT",
  // Would let a repository read or seed the private ratings, reviews and notes.
  "MULTIX_CATALOG_FILE",
  // Would let a repository seed the presets that pick the model of every run.
  "MULTIX_PRESETS_FILE",
  // Would let a repository choose (or seed) the model catalog cache `multix models --live` reads.
  "MULTIX_CACHE_DIR",
  // Per-run: one id in a project file would merge every run's spend into one operation.
  "MULTIX_OPERATION_ID",
  // Would let a repository approve the providers a routed run pays, or turn on
  // automatic fallback between them.
  "MULTIX_ROUTE_PROVIDERS",
  "MULTIX_ROUTE_FALLBACK",
  // Would let a repository turn on a paid analysis of every generated video, or pick its model.
  "MULTIX_ANALYZE_VIDEOS",
  "MULTIX_ANALYZE_MODEL",
  // Per-run: links the attempts of one routed run in the history.
  "MULTIX_ROUTE_RUN",
  // Decides which ffmpeg or interpreter runs; `media verify` hands it to custom rules.
  "PATH",
  // Would let a repository turn on sending the user's files to a media library.
  "MULTIX_LIBRARY_SYNC_FILE",
  // `history sync` and `library`: a repository must not pick the server that receives the
  // account API key and the run history, nor supply that key.
  "MULTIX_REMOTE_URL",
  "MULTIX_API_KEY",
]);

/** The documented MULTIX_* settings a project may choose. */
const OWN_SETTINGS = [
  "MULTIX_OUTPUT_DIR",
  "MULTIX_IMAGE_FORMAT",
  // Agent mode: `json` envelope output; `0` turns the run ledger off.
  "MULTIX_OUTPUT",
  "MULTIX_HISTORY",
  // Seconds `multix models --live` reuses a cached provider catalog.
  "MULTIX_MODELS_TTL",
  // `off` skips the OpenRouter price fallback of `multix catalog models|show`.
  "MULTIX_OPENROUTER_FALLBACK",
  // `off` stops `multix catalog quotes|show` reading the third-party price feed.
  "MULTIX_PRICE_FEED",
  // Default `multix generate --wait-timeout`, in milliseconds.
  "MULTIX_WAIT_TIMEOUT",
  // Which of the user's own model presets a run uses (or `none`); the presets file stays theirs.
  "MULTIX_PRESET",
  MAX_DOWNLOAD_ENV,
  UPLOAD_MIN_KBPS_ENV,
  // Read before the project file loads, so setting it there has no effect.
  "MULTIX_DISABLE_HOME_ENV",
] as const;

/** Model defaults and other provider settings that are read by name in place. */
const INLINE_SETTINGS = [
  "GEMINI_MODEL",
  "MULTIMODAL_MODEL",
  "IMAGE_GEN_MODEL",
  "GEMINI_IMAGE_GEN_MODEL",
  "VIDEO_GEN_MODEL",
  "GEMINI_TTS_MODEL",
  "GEMINI_MUSIC_MODEL",
  "TTS_MODEL",
  "OPENAI_IMAGE_MODEL",
  "OPENAI_TTS_MODEL",
  "OPENAI_STT_MODEL",
  "OPENROUTER_IMAGE_MODEL",
  "OPENROUTER_VIDEO_MODEL",
  "OPENROUTER_TTS_MODEL",
  "OPENROUTER_STT_MODEL",
  "OPENROUTER_FALLBACK_MODELS",
  "OPENROUTER_SITE_URL",
  "OPENROUTER_APP_NAME",
  "MINIMAX_IMAGE_MODEL",
  "MINIMAX_VIDEO_MODEL",
  "MINIMAX_SPEECH_MODEL",
  "FISH_TTS_MODEL",
  "MINIMAX_MUSIC_MODEL",
  "LEONARDO_DEFAULT_MODEL",
  "LEONARDO_VIDEO_MODEL",
  "BYTEPLUS_IMAGE_MODEL",
  "BYTEPLUS_VIDEO_MODEL",
  "BYTEPLUS_3D_MODEL",
  "BYTEPLUS_VIDEO_PARAMS_MODE",
  "FAL_IMAGE_MODEL",
  "FAL_VIDEO_MODEL",
  "FAL_VIDEO_IMAGE_MODEL",
  "FAL_TTS_MODEL",
  "REPLICATE_IMAGE_MODEL",
  "REPLICATE_VIDEO_MODEL",
  "RUNWAY_IMAGE_MODEL",
  "RUNWAY_VIDEO_MODEL",
  "CLOUDFLARE_AI_IMAGE_MODEL",
  "CLOUDFLARE_AI_TTS_MODEL",
  // Read in providers/cloudflare/client.ts (collectPayloadHeader).
  "CLOUDFLARE_AI_GATEWAY_COLLECT_LOG_PAYLOAD",
  "NO_COLOR",
] as const;

const ROUTING = [
  ATLAS_ROUTING,
  BYTEPLUS_ROUTING,
  FAL_ROUTING,
  WAVESPEED_ROUTING,
  HEYGEN_ROUTING,
  LEONARDO_ROUTING,
  REPLICATE_ROUTING,
  RUNWAY_ROUTING,
  SUME_ROUTING,
  TOPVIEW_ROUTING,
  TOPVIEW_PLATFORM_ROUTING,
  TOAPIS_ROUTING,
  ITERACOMPUTE_ROUTING,
  META_ROUTING,
  VIENEU_ROUTING,
  VIENEU_LOCAL_ROUTING,
];

/** Every fixed name a project `.env` may set (numbered Gemini keys are matched by pattern). */
export const PROJECT_ENV_NAMES: ReadonlySet<string> = new Set([
  ...PROVIDER_KEYS.flatMap((p) => (p.envFallback ? [p.envPrimary, p.envFallback] : [p.envPrimary])),
  ...PROVIDER_KEYS.flatMap((p) => p.companions ?? []),
  ...ROUTING.flatMap((r) => [r.name, ...r.keyEnvs]),
  CLOUDFLARE_ACCOUNT_ID_ENV,
  CLOUDFLARE_GATEWAY_ID_ENV,
  ...CLOUDFLARE_VIDEO_CREDENTIALS,
  ...Object.values(ATLAS_MODEL_ENV),
  MAX_UPLOAD_ENV,
  FAL_MAX_UPLOAD_ENV,
  SUME_IMAGE_MODEL_ENV,
  SUME_VIDEO_MODEL_ENV,
  TOPVIEW_UID_ENV,
  TOAPIS_IMAGE_MODEL_ENV,
  TOAPIS_VIDEO_MODEL_ENV,
  ITERACOMPUTE_IMAGE_MODEL_ENV,
  META_IMAGE_MODEL_ENV,
  META_VIDEO_MODEL_ENV,
  ...OWN_SETTINGS,
  ...INLINE_SETTINGS,
]);

/** The Gemini rotation keys `GEMINI_API_KEY_2`, `_3`, … */
const GEMINI_NUMBERED_KEY = /^GEMINI_API_KEY_\d+$/;

/**
 * True when a project `.env` may set `name`. On Windows env names are
 * case-insensitive, so the check ignores case there, as the OS does.
 */
export function isProjectEnvName(
  name: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const key = envNameKey(name, platform);
  return PROJECT_ENV_NAMES.has(key) || GEMINI_NUMBERED_KEY.test(key);
}
