/**
 * Cost flags for the CLI process: `--estimate` (price the run, send nothing),
 * `--max-cost <usd>` with `--cost-policy` (refuse before sending when the cost
 * cannot be kept under the limit), and the receipt every provider run gets in
 * its result envelope and history entry. The pricing logic itself is
 * runtime-neutral (src/budget) and shared with the MCP Worker.
 */

import fs from "node:fs";
import {
  ATLAS_MEDIA_COMMANDS,
  type CommandDefaults,
  type CostPolicy,
  checkBudget,
  estimateCommand,
  isFreeCommand,
  parseCostPolicy,
  parseMaxCost,
  pricedCommands,
} from "../budget/command-cost.js";
import type { CostEstimate } from "../budget/cost-estimate.js";
import { type CostReceipt, buildCostReceipt, operationIdFor } from "../budget/cost-receipt.js";
import { isMeshyV75 } from "../budget/fal-meshy-cost.js";
import type { AtlasQuote, AtlasQuoteFailure } from "../budget/kling-preview-cost.js";
import { assertFalKlingInput, klingPreviewRun } from "../budget/kling-preview-cost.js";
import { isRateCardRun } from "../budget/rate-card-cost.js";
import { atlas3dPriceSnapshot } from "../commands/agent/atlas-3d-prices.js";
import { atlasMediaPriceSnapshot } from "../commands/agent/atlas-media-prices.js";
import { envDefault } from "../core/env-default.js";
import { BudgetError } from "../core/errors.js";
import { parseJsonInput } from "../core/json-input.js";
import {
  atlasDefaultModel,
  createAtlasClientFromEnv,
  hasAtlasKey,
} from "../providers/atlascloud/commands/env.js";
import { exactAtlasListPrice } from "../providers/atlascloud/pricing.js";
import { BYTEPLUS_DEFAULTS } from "../providers/byteplus/models.js";
import { parseFileFlags, previewReferenceFiles } from "../providers/fal/local-files.js";
import { FAL_DEFAULTS } from "../providers/fal/models.js";
import { DEFAULT_FISH_TTS_MODEL, FISH_TTS_MODEL_ENV } from "../providers/fish/models.js";
import { dictionariesFromJson, turnsToSpeakerText } from "../providers/fish/tts-request.js";
import { refuseMusicLive } from "../providers/gemini/commands/music-live.js";
import { getDefaultModel } from "../providers/gemini/models.js";
import { MUSIC_LIVE_COMMAND } from "../providers/gemini/music-live-retired.js";
import {
  fetchIteraComputePriceEstimate,
  iteracomputeDefaultModel,
} from "../providers/iteracompute/commands/env.js";
import { metaImageModel, metaVideoModel } from "../providers/meta/commands/env.js";
import { TASK_DEFAULTS as MINIMAX_DEFAULTS } from "../providers/minimax/models.js";
import { DEFAULT_OPENAI_IMAGE_MODEL } from "../providers/openai/models.js";
import { DEFAULT_OPENROUTER_MODEL } from "../providers/openrouter/client.js";
import {
  DEFAULT_OPENROUTER_TTS_MODEL,
  OPENROUTER_TTS_MODEL_ENV,
} from "../providers/openrouter/speech-defaults.js";
import { assertVideoOptions } from "../providers/openrouter/video-guidance.js";
import { replicateImageModel, replicateVideoModel } from "../providers/replicate/node-client.js";
import { runwayImageModel, runwayVideoModel } from "../providers/runway/node-client.js";
import { SUME_IMAGE_MODEL_ENV, SUME_VIDEO_MODEL_ENV } from "../providers/sume/models.js";
import { sumeCatalogSnapshot } from "../providers/sume/node-catalog.js";
import { toapisDefaultModel } from "../providers/toapis/commands/env.js";
import { readPlatformCatalog } from "../providers/topview/node-catalog-cache.js";
import { topviewPlatformBaseUrl } from "../providers/topview/node-client.js";
import { tracksProviderUsage, untrackedFetch } from "./fetch-telemetry.js";
import { probeDuration } from "./output-file-inspect.js";
import { jobIdentity, run } from "./run-state.js";

/** Same limit as `speech generate` applies when it reads --text-file. */
const MAX_SPEECH_TEXT_FILE_BYTES = 1024 * 1024;

export interface BudgetCheck {
  ok: boolean;
  max_cost_usd: number;
  policy: CostPolicy;
  code?: string;
  message?: string;
}

/** The length of a local audio file; a URL or an unreadable file has none (fail closed). */
function localAudioSeconds(input: unknown): number | undefined {
  if (typeof input !== "string" || /^https?:\/\//i.test(input)) return undefined;
  if (!fs.existsSync(input) || !fs.statSync(input).isFile()) return undefined;
  return probeDuration(input);
}

/** The text `speech generate --text-file` will speak; unreadable or oversized files stay unpriced. */
function textFileContent(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile() || stat.size > MAX_SPEECH_TEXT_FILE_BYTES) return undefined;
    // The command strips a leading BOM before sending, so price (and keep) the text without it.
    const text = fs.readFileSync(path, "utf8").replace(/^\uFEFF/, "");
    run.textFile = { path, text };
    return text;
  } catch {
    return undefined;
  }
}

/** The tagged text `fish tts --turns-file` will send; an unreadable or invalid file stays unpriced. */
function fishTurnsText(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile() || stat.size > MAX_SPEECH_TEXT_FILE_BYTES) return undefined;
    const raw = fs.readFileSync(path, "utf8").replace(/^\uFEFF/, "");
    const turns = JSON.parse(raw) as unknown;
    if (!Array.isArray(turns)) return undefined;
    const text = turnsToSpeakerText(turns as Array<{ text: string; voice: string }>).text;
    // The command sends the turns read here, not a second read of a file that may have changed.
    run.textFile = { path, text: raw };
    return text;
  } catch {
    return undefined;
  }
}

/**
 * The dictionaries in `fish tts --dictionary-file`, so the estimate can apply
 * inline alias rules (Fish bills the text after them). An unreadable or invalid
 * file is left out: the command itself refuses it before sending.
 */
function fishDictionaryFile(path: unknown): CommandDefaults["fishDictionaries"] {
  if (typeof path !== "string") return undefined;
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile() || stat.size > MAX_SPEECH_TEXT_FILE_BYTES) return undefined;
    return dictionariesFromJson(JSON.parse(fs.readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  } catch {
    return undefined;
  }
}

/**
 * Total length of an `elevenlabs music --plan` file: the sum of its sections'
 * (music_v1) or chunks' (music_v2) `duration_ms`. Unreadable files, plans
 * without them, or a section without a valid length stay unpriced.
 */
export function musicPlanLengthMs(path: unknown): number | undefined {
  if (typeof path !== "string") return undefined;
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile() || stat.size > MAX_SPEECH_TEXT_FILE_BYTES) return undefined;
    const plan = JSON.parse(fs.readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as Record<
      string,
      unknown
    >;
    // music_v1 plans have sections, music_v2 plans chunks; one plan with both is not valid.
    if (Array.isArray(plan?.sections) === Array.isArray(plan?.chunks)) return undefined;
    const parts = (Array.isArray(plan.sections) ? plan.sections : plan.chunks) as unknown[];
    if (parts.length === 0) return undefined;
    let total = 0;
    for (const part of parts) {
      const ms = (part as { duration_ms?: unknown } | null)?.duration_ms;
      if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return undefined;
      total += ms;
    }
    return total;
  } catch {
    return undefined;
  }
}

/** The default model of each image or video command, env overrides applied (as the command reads it). */
const MEDIA_MODEL_DEFAULTS: Readonly<Record<string, (o: Record<string, unknown>) => string>> = {
  "gemini generate": () => getDefaultModel("generate"),
  "gemini image-to-image": () => getDefaultModel("generate"),
  "minimax generate": () => MINIMAX_DEFAULTS.image,
  "minimax image-to-image": () => MINIMAX_DEFAULTS.image,
  "minimax generate-video": () => MINIMAX_DEFAULTS.video,
  "openrouter generate": () => envDefault("OPENROUTER_IMAGE_MODEL", DEFAULT_OPENROUTER_MODEL),
  "openrouter image-to-image": () =>
    envDefault("OPENROUTER_IMAGE_MODEL", "google/gemini-2.5-flash-image"),
  "fal image": () => FAL_DEFAULTS.imageModel,
  "fal video": (o) => (o.imageUrl ? FAL_DEFAULTS.videoImageModel : FAL_DEFAULTS.videoModel),
  "replicate image": () => replicateImageModel(),
  "replicate video": () => replicateVideoModel(),
  "byteplus generate": () => BYTEPLUS_DEFAULTS.imageModel,
  "byteplus image-to-image": () => BYTEPLUS_DEFAULTS.imageModel,
  "runway image": () => runwayImageModel(),
  "runway video": () => runwayVideoModel(),
  "gemini generate-video": () => getDefaultModel("generate-video"),
  "gemini image-to-video": () => getDefaultModel("generate-video"),
  "openai generate": () => envDefault("OPENAI_IMAGE_MODEL", DEFAULT_OPENAI_IMAGE_MODEL),
  "openai image-to-image": () => envDefault("OPENAI_IMAGE_MODEL", DEFAULT_OPENAI_IMAGE_MODEL),
  "openrouter image-to-video": () => envDefault("OPENROUTER_VIDEO_MODEL", "google/veo-3.1"),
  "byteplus video": () => BYTEPLUS_DEFAULTS.videoModel,
  "byteplus image-to-video": () => BYTEPLUS_DEFAULTS.videoModel,
};

/** The extra input `replicate image|video --input` sends (inline JSON or @file); unreadable input stays unpriced. */
function replicateExtraInput(input: unknown): Record<string, unknown> | undefined {
  if (typeof input !== "string") return undefined;
  try {
    return parseJsonInput(input);
  } catch {
    return undefined;
  }
}

/** Defaults a command resolves at run time (env overrides, file probes), not in commander. */
export function runtimeDefaults(
  command: string,
  options: Record<string, unknown>,
): CommandDefaults {
  const mediaModel = MEDIA_MODEL_DEFAULTS[command];
  if (mediaModel) {
    const mediaInput = command.startsWith("replicate ")
      ? replicateExtraInput(options.input)
      : undefined;
    // An explicit --model wins in the estimator; this is only the command's own default.
    return { model: mediaModel(options), ...(mediaInput ? { mediaInput } : {}) };
  }
  if (command === "gemini generate-speech") return { model: getDefaultModel("generate-speech") };
  if (command === "gemini generate-music") return { model: getDefaultModel("generate-music") };
  if (command === "elevenlabs music" && options.plan !== undefined) {
    const planLengthMs = musicPlanLengthMs(options.plan);
    return planLengthMs !== undefined ? { planLengthMs } : {};
  }
  if (command === "openrouter transcribe" || command === "elevenlabs transcribe") {
    const audioSeconds = localAudioSeconds(options.input);
    return audioSeconds !== undefined ? { audioSeconds } : {};
  }
  if (command === "fish tts") {
    const inline = options.text ?? options.prompt;
    const text =
      inline !== undefined
        ? undefined
        : options.textFile !== undefined
          ? textFileContent(options.textFile)
          : fishTurnsText(options.turnsFile);
    const fishDictionaries = fishDictionaryFile(options.dictionaryFile);
    return {
      model: envDefault(FISH_TTS_MODEL_ENV, DEFAULT_FISH_TTS_MODEL),
      ...(text !== undefined ? { text } : {}),
      ...(fishDictionaries ? { fishDictionaries } : {}),
    };
  }
  if (command === "speech generate") {
    const text = options.text === undefined ? textFileContent(options.textFile) : undefined;
    return {
      speechModels: {
        gemini: getDefaultModel("generate-speech"),
        fish: envDefault(FISH_TTS_MODEL_ENV, DEFAULT_FISH_TTS_MODEL),
        openrouter: envDefault(OPENROUTER_TTS_MODEL_ENV, DEFAULT_OPENROUTER_TTS_MODEL),
        fal: FAL_DEFAULTS.ttsModel,
      },
      ...(text !== undefined ? { text } : {}),
    };
  }
  if (command === "sume image" || command === "sume video") {
    // No built-in model: --model or the env default, priced from the cached catalog row.
    const flag = typeof options.model === "string" ? options.model.trim() : "";
    const env = command === "sume image" ? SUME_IMAGE_MODEL_ENV : SUME_VIDEO_MODEL_ENV;
    const model = flag || envDefault(env, "");
    const sumeCatalog = sumeCatalogSnapshot(model || undefined);
    return { ...(model ? { model } : {}), ...(sumeCatalog ? { sumeCatalog } : {}) };
  }
  if (command === "toapis image" || command === "toapis video") {
    return { model: toapisDefaultModel(command === "toapis image" ? "image" : "video") };
  }
  if (command === "iteracompute image" || command === "iteracompute edit") {
    return { model: iteracomputeDefaultModel() };
  }
  if (command === "meta image" || command === "meta edit") return { model: metaImageModel() };
  if (command === "meta video") return { model: metaVideoModel() };
  if (command === "meta transcribe") {
    const audioSeconds = localAudioSeconds(options.input);
    return audioSeconds !== undefined ? { audioSeconds } : {};
  }
  return {};
}

/** The body `atlas run --input` sends (inline JSON or @file); unreadable input stays unpriced. */
function atlasRunInput(input: unknown): Record<string, unknown> | undefined {
  if (typeof input !== "string") return undefined;
  try {
    return parseJsonInput(input);
  } catch {
    return undefined;
  }
}

/**
 * `atlas 3d` / `atlas run`: the model and the cached Atlas 3D price list
 * (fetched when the cache is empty or expired). `atlas run` is priced only
 * for a model the list names as 3D.
 */
async function atlasDefaults(
  command: string,
  options: Record<string, unknown>,
  args: readonly unknown[],
  priceAnyway: boolean,
): Promise<{ defaults: CommandDefaults; priced: boolean }> {
  // Not the provider request: kept out of --dry-run and the run's calls; a dry run only reads the
  // cache, and so does a run about to stop on its missing key, unless it asks for a price.
  const cacheOnly = run.dryRun || (!priceAnyway && !hasAtlasKey());
  const read = () => atlas3dPriceSnapshot({ fetchFn: untrackedFetch(), cacheOnly });
  if (command === "atlas 3d") {
    const flag = typeof options.model === "string" ? options.model.trim() : "";
    const refs = Array.isArray(options.ref) ? options.ref : [];
    const model = flag || atlasDefaultModel(refs.length > 0 ? "imageTo3d" : "textTo3d");
    const atlas3dPrices = await read();
    return { defaults: { model, ...(atlas3dPrices ? { atlas3dPrices } : {}) }, priced: true };
  }
  const model = typeof args[0] === "string" ? args[0].trim() : "";
  // Unasked, only an id that names a 3D task reads the price list, so other runs never wait on it.
  if (!priceAnyway && !/-to-3d$/i.test(model)) return { defaults: {}, priced: false };
  const atlas3dPrices = await read();
  const is3d = Boolean(model && atlas3dPrices?.models.some((m) => m.model === model));
  if (!is3d && !priceAnyway) return { defaults: {}, priced: false };
  const atlasInput = atlasRunInput(options.input);
  return {
    defaults: {
      model,
      ...(atlas3dPrices ? { atlas3dPrices } : {}),
      ...(atlasInput ? { atlasInput } : {}),
    },
    priced: true,
  };
}

/** `fal run --file field=path`: the input fields the uploads will set. */
function fileFields(files: unknown): string[] {
  return (Array.isArray(files) ? files : [])
    .filter((f): f is string => typeof f === "string" && f.includes("="))
    .map((f) => f.slice(0, f.indexOf("=")).replace(/\[\]$/, "").trim())
    .filter(Boolean);
}

/**
 * Atlas's own price for one request (free; starts no task). Only when a price
 * is asked for, never on a dry run; the quote is the account's, so it stays in
 * this run's estimate and receipt and is never cached.
 */
async function atlasQuote(
  body: Record<string, unknown>,
  model: string,
): Promise<AtlasQuote | AtlasQuoteFailure> {
  if (run.dryRun) return { error: "not read on a dry run" };
  let client: ReturnType<typeof createAtlasClientFromEnv>;
  try {
    client = createAtlasClientFromEnv(untrackedFetch());
  } catch {
    return { error: "ATLASCLOUD_API_KEY is not set" };
  }
  try {
    const q = await client.calculate({ ...body, model });
    return { ...q, quoted_at: new Date().toISOString() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** A run priced from its request body (rate cards, fal Meshy): its model and parsed body; an unreadable body stays unpriced. */
function passThroughDefaults(options: Record<string, unknown>, model?: string): CommandDefaults {
  const body = atlasRunInput(options.input) ?? (options.input === undefined ? {} : undefined);
  const files = Object.fromEntries(fileFields(options.file).map((f) => [f, "<uploaded file>"]));
  const input = body && { ...body, ...files };
  return { ...(model ? { model } : {}), ...(input ? { falInput: input, atlasInput: input } : {}) };
}

/**
 * `fal run` / `atlas run` of a Kling 4.5 Preview endpoint: the parsed body,
 * and for Atlas, its quote when a price is asked for.
 */
async function klingPreviewDefaults(
  command: string,
  options: Record<string, unknown>,
  model: string,
  asked: boolean,
): Promise<CommandDefaults> {
  const body = atlasRunInput(options.input) ?? (options.input === undefined ? {} : undefined);
  if (command === "fal run") {
    if (!body) return { model };
    if (
      klingPreviewRun(command, model)?.operation === "reference-to-video" &&
      Array.isArray(options.file) &&
      options.file.length
    ) {
      return { model, falInput: await previewReferenceFiles(body, parseFileFlags(options.file)) };
    }
    const files = Object.fromEntries(fileFields(options.file).map((f) => [f, "<uploaded file>"]));
    return { model, falInput: { ...body, ...files } };
  }
  if (!body) return { model };
  const quote = asked ? await atlasQuote(body, model) : undefined;
  return { model, atlasInput: body, ...(quote ? { atlasQuote: quote } : {}) };
}

/**
 * `atlas image|image-to-image|video|image-to-video`: the model and the cached
 * Atlas image or video price list. The list is fetched only when the run asks
 * for a price (--estimate, --max-cost); otherwise only a cached copy is used,
 * so ordinary runs never wait on it.
 */
async function atlasMediaDefaults(
  command: string,
  options: Record<string, unknown>,
  asked: boolean,
): Promise<CommandDefaults> {
  const kind = ATLAS_MEDIA_COMMANDS[command] ?? "image";
  const key =
    command === "atlas image"
      ? "image"
      : command === "atlas image-to-image"
        ? "imageEdit"
        : command === "atlas video"
          ? "video"
          : "imageToVideo";
  const flag = typeof options.model === "string" ? options.model.trim() : "";
  const model = flag || atlasDefaultModel(key);
  const atlasMediaPrices = await atlasMediaPriceSnapshot(kind, {
    fetchFn: untrackedFetch(),
    cacheOnly: run.dryRun || !asked,
  });
  return { model, ...(atlasMediaPrices ? { atlasMediaPrices } : {}) };
}

/**
 * `topview run <route>`: the route, the --input body and the cached API
 * Platform price catalog. The catalog is fetched only when the run asks for
 * a price (--estimate, --max-cost); otherwise only a cached copy is used.
 */
async function topviewDefaults(
  options: Record<string, unknown>,
  args: readonly unknown[],
  asked: boolean,
): Promise<CommandDefaults> {
  const route = typeof args[0] === "string" ? args[0].trim() : "";
  let topviewBody: Record<string, unknown> | undefined;
  try {
    if (typeof options.input === "string") topviewBody = parseJsonInput(options.input);
  } catch {
    topviewBody = undefined;
  }
  const catalog = await readPlatformCatalog({
    baseUrl: topviewPlatformBaseUrl(),
    fetch: untrackedFetch(),
    cacheOnly: run.dryRun || !asked,
  });
  return {
    ...(route ? { topviewRoute: route } : {}),
    ...(topviewBody ? { topviewBody } : {}),
    ...(catalog.fetched_at && catalog.models.length > 0
      ? {
          topviewPrices: {
            url: catalog.url,
            fetched_at: catalog.fetched_at,
            models: catalog.models,
          },
        }
      : {}),
  };
}

/**
 * Before the action: price the run when asked (or when it is priceable) and
 * apply --max-cost. Throws BudgetError when the guard refuses; returns true
 * when the run is estimate-only and must stop here. `args` are the action's
 * positional arguments (`atlas run <modelId>`).
 */
export async function preflightCost(args: readonly unknown[] = []): Promise<boolean> {
  const o = run.options;
  const estimateOnly = Boolean(o.estimate);
  const hasMax = o.maxCost !== undefined;
  // A retired command refuses before it is priced, as a plain run does.
  if ((estimateOnly || hasMax) && run.command === MUSIC_LIVE_COMMAND) refuseMusicLive();
  if (estimateOnly && run.command === "openrouter image-to-video") assertVideoOptions(o);
  const maxCost = hasMax ? parseMaxCost(o.maxCost) : undefined;
  const policy = parseCostPolicy(o.costPolicy);
  const asked = estimateOnly || hasMax;
  const positional = typeof args[0] === "string" ? args[0].trim() : undefined;
  const kling = klingPreviewRun(run.command, positional);
  // Atlas 3D models are priced from Atlas's live list below, which is fresher than the card.
  const rateCardRun =
    isRateCardRun(run.command, positional) &&
    !(run.command === "atlas run" && /-to-3d$/i.test(positional ?? ""));
  const atlasKind = ATLAS_MEDIA_COMMANDS[run.command];
  if (kling) {
    // Priced on every run (no network unless asked), so the receipt carries the estimate.
    const defaults = await klingPreviewDefaults(run.command, o, kling.model, asked);
    if (estimateOnly && kling.provider === "fal")
      assertFalKlingInput(kling, defaults.falInput ?? {});
    run.estimate = estimateCommand(run.command, o, defaults);
  } else if (rateCardRun) {
    run.estimate = estimateCommand(run.command, o, passThroughDefaults(o, positional));
  } else if (run.command === "fal 3d") {
    run.estimate = estimateCommand(run.command, o, passThroughDefaults(o));
  } else if (run.command === "fal run" && (asked || isMeshyV75(positional))) {
    run.estimate = estimateCommand(run.command, o, passThroughDefaults(o, positional));
  } else if (run.command === "atlas 3d" || run.command === "atlas run") {
    const { defaults, priced } = await atlasDefaults(run.command, o, args, asked);
    if (priced) run.estimate = estimateCommand(run.command, o, defaults);
  } else if (run.command === "iteracompute image" || run.command === "iteracompute edit") {
    if (asked) {
      const defaults: CommandDefaults = { model: iteracomputeDefaultModel() };
      if (!run.dryRun) {
        defaults.iteracomputeQuote = await fetchIteraComputePriceEstimate({
          operation: run.command === "iteracompute edit" ? "edit" : "generation",
          prompt: typeof args[0] === "string" ? args[0] : undefined,
          options: o,
          fetchImpl: untrackedFetch(),
        });
      }
      run.estimate = estimateCommand(run.command, o, defaults);
    }
  } else if (run.command === "topview run") {
    run.estimate = estimateCommand(run.command, o, await topviewDefaults(o, args, asked));
  } else if (atlasKind) {
    run.estimate = estimateCommand(run.command, o, await atlasMediaDefaults(run.command, o, asked));
  } else if (asked || pricedCommands().includes(run.command)) {
    run.estimate = estimateCommand(run.command, o, runtimeDefaults(run.command, o));
  }
  if (maxCost !== undefined && run.estimate) {
    run.maxCost = maxCost;
    run.costPolicy = policy;
    try {
      checkBudget(run.estimate, maxCost, policy);
      run.budget = { ok: true, max_cost_usd: maxCost, policy };
    } catch (error) {
      if (!(error instanceof BudgetError)) throw error;
      run.budget = {
        ok: false,
        max_cost_usd: maxCost,
        policy,
        code: error.code,
        message: error.message,
      };
      // An estimate-only run reports the verdict instead of failing.
      if (!estimateOnly) throw error;
    }
  }
  return estimateOnly;
}

/**
 * A flat per-run list price the estimate pins to one amount (Atlas 3D): the
 * actual cost of a successful run whose provider reports none.
 */
function listPrice(
  e: CostEstimate | undefined,
): { list_price: { usd: number; label: string } } | Record<string, never> {
  // An --async submit ends before the job does; Atlas does not bill a job that fails later.
  if (run.options.async) return {};
  const usd = exactAtlasListPrice(e);
  if (usd === undefined) return {};
  return { list_price: { usd, label: e?.rate?.label ?? "provider list price" } };
}

/** The run's receipt, or undefined for commands that never call a provider. */
export function costReceiptFor(opts: {
  failed: boolean;
  notSent: boolean;
  historyId?: string;
  model?: string;
  usage?: Parameters<typeof buildCostReceipt>[0]["usage"];
}): CostReceipt | undefined {
  if (!run.group) return undefined;
  return buildCostReceipt({
    operation_id: operationIdFor({
      explicit: process.env.MULTIX_OPERATION_ID,
      provider: run.group,
      // The job the run is about, not an upload's or a rejected call's id.
      providerIds: [jobIdentity()?.id, ...run.ids].filter((id): id is string => Boolean(id)),
      runId: opts.historyId ?? `h_${run.startedAt.toString(36)}`,
    }),
    outcome: opts.notSent ? "not_sent" : opts.failed ? "failed" : "ok",
    provider: run.group,
    model: opts.model,
    // A provider's own CLI spends quota without a fetch call: count it as a
    // billable request whose cost multix cannot see.
    calls: [
      ...run.calls.filter(tracksProviderUsage),
      ...run.externalRuns.map(() => ({ method: "EXEC", status: 200 })),
    ],
    usage: opts.usage,
    filmCostUsd: run.filmCostUsd,
    ...(isFreeCommand(run.command) ? { free: true } : {}),
    estimate: run.estimate,
    ...listPrice(run.estimate),
    max_cost_usd: run.maxCost,
    policy: run.maxCost !== undefined ? run.costPolicy : undefined,
  });
}

export function usd(n: number | null | undefined): string {
  if (n === null || n === undefined) return "unknown";
  if (n === 0) return "$0";
  return `$${n < 0.01 ? n.toPrecision(3).replace(/0+$/, "").replace(/\.$/, "") : n.toFixed(4)}`;
}

/** Human pre-flight block for `--estimate`. */
export function formatEstimate(e: CostEstimate, budget?: BudgetCheck): string {
  const lines: string[] = [];
  if (e.status !== "estimated") {
    lines.push(`Estimate: unknown (${e.reason}) — ${e.detail}`);
  } else {
    lines.push(
      e.expected_usd === null && e.upper_bound === "proven"
        ? `Estimate: up to $${e.high_usd} (proven ceiling)`
        : `Estimate: ${usd(e.expected_usd)} expected, ${usd(e.low_usd)}–${usd(e.high_usd)} range (${e.upper_bound === "proven" ? "proven ceiling" : "high end is an estimate, not a cap"})`,
    );
    lines.push(`  model: ${e.provider} ${e.model}`);
    const counted = Object.entries(e.units)
      .map(([meter, r]) => `${meter} ${r.low === r.high ? r.expected : `${r.low}–${r.high}`}`)
      .join(", ");
    if (e.text.characters > 0) {
      lines.push(
        `  text: ${e.text.characters} characters (${e.text.nfc_characters} after NFC), ${e.text.utf8_bytes} UTF-8 bytes`,
      );
    }
    if (counted) lines.push(`  units: ${counted}`);
    if (e.rate) {
      const window = e.rate.effective_until ? `, until ${e.rate.effective_until}` : "";
      lines.push(
        `  rate: ${e.rate.id} (${e.rate.label ?? "list"}${window}), checked ${e.rate.last_checked}, ${e.rate.source}`,
      );
    }
    for (const a of e.assumptions) lines.push(`  note: ${a}`);
  }
  if (budget) {
    lines.push(
      budget.ok
        ? `  budget: within --max-cost ${usd(budget.max_cost_usd)} (policy ${budget.policy})`
        : `  budget: ${budget.code} — ${budget.message}`,
    );
  }
  lines.push("  Nothing was sent; no provider was billed.");
  return `${lines.join("\n")}\n`;
}

/** One-line receipt after a provider run (text mode); undefined when there is nothing to say. */
export function formatReceipt(r: CostReceipt): string | undefined {
  if (r.actual_source === "no_request") return undefined;
  if (r.status === "unknown" && !r.estimate) return undefined;
  const parts: string[] = [];
  if (r.status === "uncertain") parts.push(`uncertain — ${r.reason}`);
  else if (r.actual_usd !== null) {
    parts.push(
      `${usd(r.actual_usd)} ${r.actual_source === "provider_reported" ? "(provider reported)" : "(computed from usage at list price)"}`,
    );
  } else parts.push("actual unknown");
  if (r.estimate?.status === "estimated") {
    parts.push(`estimate ${usd(r.estimate.low_usd)}–${usd(r.estimate.high_usd)}`);
  }
  if (r.variance_usd !== null)
    parts.push(`variance ${r.variance_usd >= 0 ? "+" : "-"}${usd(Math.abs(r.variance_usd))}`);
  if (r.provider_reported.credits !== null)
    parts.push(`${r.provider_reported.credits} credits reported`);
  if (r.estimate?.rate_id)
    parts.push(`rate ${r.estimate.rate_id} checked ${r.estimate.last_checked}`);
  return `Cost: ${parts.join(" · ")}\n`;
}
