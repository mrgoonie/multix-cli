/**
 * multix vieneu tts — Vietnamese text-to-speech. `--mode local` runs on the
 * user's own server (local-tts.ts); the rest of this file is the hosted VieNeu
 * Cloud API v4, which has three routes:
 * - default: POST /v1/audio/speech, the whole file in one response (never retried);
 * - --stream [sse|audio]: the same route streaming pcm/ulaw to a .part file
 *   that is kept only once the stream is complete (SSE: speech.audio.done);
 * - --async: POST /v1/tts with an Idempotency-Key, so an ambiguous failure is
 *   resent with the same key and body and never charged twice; --wait polls
 *   and downloads, otherwise `multix vieneu job status <id>` resumes later.
 * Catalogue voices and the account's own `clone_…` voices work on every route.
 * Text is never logged, only its length and hash.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import type { Command } from "commander";
import { run } from "../../../agent/run-state.js";
import { ProviderError, ValidationError } from "../../../core/errors.js";
import { maxDownloadBytes } from "../../../core/http-client.js";
import { type Logger, createLogger } from "../../../core/logger.js";
import { parseWaitTimeoutMs } from "../../../core/wait-timeout.js";
import { requireVieneuClient } from "../client.js";
import {
  type VieneuBilling,
  type VieneuSpeechBody,
  createVieneuSpeech,
  isValidIdempotencyKey,
  streamVieneuSpeech,
  submitVieneuJob,
} from "../cloud-client.js";
import {
  VIENEU_FORMATS,
  VIENEU_LOCAL_DEFAULT_SAMPLE_RATE,
  VIENEU_LOCAL_SAMPLE_RATES,
  VIENEU_MAX_CHARS,
  VIENEU_SAMPLE_RATES,
  VIENEU_SPEED_MAX,
  VIENEU_SPEED_MIN,
  VIENEU_V4_CUE_TAGS,
  type VieneuFormat,
  type VieneuStreamMode,
  vieneuDefaultSampleRate,
} from "../models.js";
import {
  PartFile,
  VIENEU_ENCODING,
  checkOutputExtension,
  checkVieneuAudio,
  copyToOutput,
  discardOnSignal,
  durationOf,
  newOutputPath,
  sha256File,
} from "./audio-output.js";
import { DEFAULT_JOB_WAIT_MS, type VieneuJobResult, settleJob, waitForJob } from "./job.js";
import {
  type VieneuLocalTtsOptions,
  localOnlyOptions,
  planVieneuLocalTts,
  printVieneuLocalTts,
  runVieneuLocalTts,
} from "./local-tts.js";
import {
  checkStreamFormat,
  parseSampleRate,
  parseSpeed,
  parseStreamMode,
  parseVieneuEngine,
  parseVieneuFormat,
  parseVieneuMode,
  refuseOptions,
  unsupportedCueTags,
} from "./options.js";
import { type SpeechTextOptions, readSpeechText } from "./text-input.js";

export interface VieneuTtsOptions extends VieneuLocalTtsOptions, SpeechTextOptions {
  mode?: string;
  voice?: string;
  format?: string;
  sampleRate?: string;
  speed?: string;
  engine?: string;
  aiRefine?: boolean;
  pronunciation?: boolean;
  stream?: string | boolean;
  async?: boolean;
  wait?: boolean;
  waitTimeout: string;
  idempotencyKey?: string;
  output?: string;
  verbose?: boolean;
}

export type VieneuRoute = "speech" | "speech-stream" | "async";

export interface VieneuTtsPlan {
  route: VieneuRoute;
  text: string;
  voice: string | undefined;
  format: VieneuFormat | null;
  sampleRate: number | undefined;
  speed: number | undefined;
  engine: "v4";
  aiRefine: boolean;
  applyPronunciation: boolean;
  stream: VieneuStreamMode | null;
  wait: boolean;
  waitTimeoutMs: number;
  idempotencyKey: string | undefined;
  warnings: string[];
}

/** Validate every option and pick the route; nothing is sent. */
export function planVieneuTts(opts: VieneuTtsOptions): VieneuTtsPlan {
  if (parseVieneuMode(opts.mode) !== "cloud") {
    throw new ValidationError("This plan is for --mode cloud only");
  }
  refuseOptions(localOnlyOptions(opts), "cloud", " (they tune a self-hosted server)");
  const text = readSpeechText(opts);
  if (text.length > VIENEU_MAX_CHARS) {
    throw new ValidationError(
      `The text is ${text.length} characters; VieNeu takes at most ${VIENEU_MAX_CHARS} per request`,
    );
  }
  const engine = parseVieneuEngine(opts.engine);
  const stream = parseStreamMode(opts.stream);
  const isAsync = opts.async === true;
  if (isAsync && stream) throw new ValidationError("--async and --stream cannot be combined");
  if (opts.wait && !isAsync) throw new ValidationError("--wait goes with --async");
  if (opts.idempotencyKey !== undefined && !isAsync) {
    throw new ValidationError("--idempotency-key goes with --async (the job route)");
  }
  if (opts.idempotencyKey !== undefined && !isValidIdempotencyKey(opts.idempotencyKey)) {
    throw new ValidationError(
      "--idempotency-key must be 8-128 printable ASCII characters with no whitespace",
    );
  }
  let format: VieneuFormat | null = null;
  let sampleRate: number | undefined;
  if (isAsync) {
    if (opts.format !== undefined || opts.sampleRate !== undefined) {
      throw new ValidationError(
        "--async (POST /v1/tts) has no format or sample-rate choice: the job's audio is saved in the format VieNeu returns. Drop --format/--sample-rate, or drop --async",
      );
    }
  } else {
    format = parseVieneuFormat(opts.format ?? (stream ? "pcm" : "mp3"));
    if (stream) checkStreamFormat(format);
    sampleRate = parseSampleRate(opts.sampleRate, format);
    checkOutputExtension(opts.output, format);
  }
  const voice = opts.voice?.trim() || undefined;
  const warnings: string[] = [];
  const unknownTags = unsupportedCueTags(text);
  if (unknownTags.length > 0) {
    warnings.push(
      `VieNeu v4 deletes cue tags it cannot voice: ${unknownTags.slice(0, 5).join(", ")} (it renders ${VIENEU_V4_CUE_TAGS.map((t) => `[${t}]`).join(", ")} and pauses such as [0.5])`,
    );
  }
  if (voice?.startsWith("vieneu-")) {
    warnings.push(
      `voice "${voice}" looks like a retired v3 id; v4 rejects it with 400 (list v4 voices: multix vieneu voices list)`,
    );
  }
  return {
    route: isAsync ? "async" : stream ? "speech-stream" : "speech",
    text,
    voice,
    format,
    sampleRate,
    speed: parseSpeed(opts.speed),
    engine,
    aiRefine: opts.aiRefine === true,
    applyPronunciation: opts.pronunciation !== false,
    stream,
    wait: opts.wait === true,
    waitTimeoutMs: parseWaitTimeoutMs(opts.waitTimeout),
    idempotencyKey: opts.idempotencyKey,
    warnings,
  };
}

export interface VieneuTtsResult extends VieneuBilling {
  provider: "vieneu";
  mode: "cloud";
  engine: "v4";
  route: string;
  voice: string | null;
  input_chars: number;
  text_sha256: string;
  format: string | null;
  encoding: string | null;
  mime: string | null;
  sample_rate_hz: number | null;
  bytes: number | null;
  sha256: string | null;
  duration_s: number | null;
  /** SSE streams only: VieNeu sent speech.audio.done. */
  completion_proven: boolean | null;
  job_id: string | null;
  job_status: string | null;
  idempotency_key: string | null;
  replayed: boolean | null;
  resume: string | null;
  warnings: string[];
  path: string | null;
  output: string | null;
}

function speechBody(plan: VieneuTtsPlan, format: VieneuFormat): VieneuSpeechBody {
  return {
    input: plan.text,
    ...(plan.voice ? { voice: plan.voice } : {}),
    response_format: format,
    ...(plan.sampleRate !== undefined ? { sample_rate: plan.sampleRate } : {}),
    ...(plan.speed !== undefined ? { speed: plan.speed } : {}),
    engine: plan.engine,
    ...(plan.aiRefine ? { aiRefine: true } : {}),
    ...(plan.applyPronunciation ? {} : { applyPronunciation: false }),
  };
}

function baseResult(plan: VieneuTtsPlan): Omit<VieneuTtsResult, keyof VieneuBilling> {
  return {
    provider: "vieneu",
    mode: "cloud",
    engine: plan.engine,
    route:
      plan.route === "async"
        ? "POST /v1/tts"
        : plan.route === "speech-stream"
          ? `POST /v1/audio/speech (stream ${plan.stream})`
          : "POST /v1/audio/speech",
    voice: plan.voice ?? null,
    input_chars: plan.text.length,
    text_sha256: createHash("sha256").update(plan.text).digest("hex"),
    format: plan.format,
    encoding: plan.format ? (VIENEU_ENCODING[plan.format] ?? null) : null,
    mime: null,
    sample_rate_hz: null,
    bytes: null,
    sha256: null,
    duration_s: null,
    completion_proven: null,
    job_id: null,
    job_status: null,
    idempotency_key: null,
    replayed: null,
    resume: null,
    warnings: [...plan.warnings],
    path: null,
    output: null,
  };
}

async function runSpeech(
  plan: VieneuTtsPlan,
  format: VieneuFormat,
  output: string | undefined,
): Promise<VieneuTtsResult> {
  const client = requireVieneuClient();
  const speech = await createVieneuSpeech({
    ...client,
    body: speechBody(plan, format),
    maxBytes: maxDownloadBytes(),
  });
  const verdict = checkVieneuAudio(speech.audio, format, speech.mime);
  const dest = newOutputPath(format);
  fs.writeFileSync(dest, speech.audio);
  if (!verdict.ok) {
    throw new ProviderError(
      `VieNeu answered 200 but the body is not ${format} audio (${verdict.problems.join("; ")}); saved for inspection: ${dest}`,
      "vieneu",
    );
  }
  // Headerless formats fall back to the documented rate; a container's rate comes only from VieNeu.
  const raw = format === "pcm" || format === "ulaw";
  const sampleRate =
    speech.sample_rate_hz ??
    verdict.sample_rate_hz ??
    (raw ? (plan.sampleRate ?? vieneuDefaultSampleRate(format)) : null);
  const { audio: _audio, sample_rate_hz: _rate, mime, job_id, ...billing } = speech;
  return {
    ...baseResult(plan),
    ...billing,
    mime,
    sample_rate_hz: sampleRate,
    bytes: speech.audio.byteLength,
    sha256: createHash("sha256").update(speech.audio).digest("hex"),
    duration_s: durationOf(dest, format, speech.audio.byteLength, sampleRate),
    job_id,
    path: dest,
    output: copyToOutput(dest, output),
  };
}

async function runStream(
  plan: VieneuTtsPlan,
  format: VieneuFormat,
  mode: VieneuStreamMode,
  output: string | undefined,
  logger: Logger,
): Promise<VieneuTtsResult> {
  const client = requireVieneuClient();
  const file = new PartFile(newOutputPath(format));
  let streamed: Awaited<ReturnType<typeof streamVieneuSpeech>>;
  try {
    streamed = await discardOnSignal(file, () =>
      streamVieneuSpeech({
        ...client,
        body: { ...speechBody(plan, format), stream_format: mode },
        onChunk: (chunk) => file.write(chunk),
        maxBytes: maxDownloadBytes(),
      }),
    );
  } catch (error) {
    file.discard();
    throw error;
  }
  const dest = file.commit();
  const warnings = baseResult(plan).warnings;
  if (!streamed.completion_proven) {
    warnings.push(
      "a raw audio stream has no end marker, so completeness is not proven; use --stream sse to have VieNeu confirm the audio is whole",
    );
  }
  if (streamed.degraded) warnings.push("VieNeu marked this stream degraded (X-Stream-Degraded)");
  for (const w of warnings.slice(plan.warnings.length)) logger.warn(w);
  const sampleRate = streamed.sample_rate_hz ?? plan.sampleRate ?? vieneuDefaultSampleRate(format);
  const { bytes, completion_proven, mime, sample_rate_hz: _r, degraded: _d, ...billing } = streamed;
  return {
    ...baseResult(plan),
    ...billing,
    mime,
    sample_rate_hz: sampleRate,
    bytes,
    sha256: sha256File(dest),
    duration_s: durationOf(dest, format, bytes, sampleRate),
    completion_proven,
    warnings,
    path: dest,
    output: copyToOutput(dest, output),
  };
}

function fromJob(result: VieneuTtsResult, job: VieneuJobResult): VieneuTtsResult {
  return {
    ...result,
    job_id: job.job_id,
    job_status: job.status,
    format: job.format,
    encoding: null,
    mime: job.mime,
    sample_rate_hz: job.sample_rate_hz,
    bytes: job.bytes,
    sha256: job.sha256,
    duration_s: job.duration_s,
    resume: job.resume,
    warnings: [...result.warnings, ...job.warnings],
    path: job.path,
    output: job.output,
  };
}

async function runAsync(
  plan: VieneuTtsPlan,
  output: string | undefined,
  logger: Logger,
): Promise<VieneuTtsResult> {
  const client = requireVieneuClient();
  const idempotencyKey = plan.idempotencyKey ?? randomUUID();
  logger.debug(`VieNeu async TTS Idempotency-Key ${idempotencyKey}`);
  const submitted = await submitVieneuJob({
    ...client,
    idempotencyKey,
    body: {
      text: plan.text,
      ...(plan.voice ? { voiceId: plan.voice } : {}),
      ...(plan.speed !== undefined ? { speed: plan.speed } : {}),
      engine: plan.engine,
      ...(plan.aiRefine ? { aiRefine: true } : {}),
      ...(plan.applyPronunciation ? {} : { applyPronunciation: false }),
    },
  });
  if (submitted.replayed) {
    logger.info(
      `VieNeu replayed job ${submitted.job.jobId} for this Idempotency-Key (not charged again)`,
    );
  }
  const { job: first, idempotency_key, replayed, attempts: _a, ...billing } = submitted;
  const result: VieneuTtsResult = {
    ...baseResult(plan),
    ...billing,
    job_id: first.jobId,
    job_status: first.status,
    idempotency_key,
    replayed,
  };
  // A cache hit answers `completed` at once: nothing to poll.
  const job =
    plan.wait && first.status !== "completed" && first.status !== "failed"
      ? await waitForJob(client, first.jobId, plan.waitTimeoutMs, logger, output)
      : first;
  const settled = await settleJob(job, output);
  for (const w of settled.warnings) logger.warn(w);
  return fromJob(result, settled);
}

export async function runVieneuTts(
  plan: VieneuTtsPlan,
  ctx: { output?: string; logger: Logger },
): Promise<VieneuTtsResult> {
  for (const warning of plan.warnings) ctx.logger.warn(warning);
  ctx.logger.debug(
    `VieNeu ${plan.route} voice=${plan.voice ?? "(default)"} format=${plan.format ?? "(job)"} chars=${plan.text.length}`,
  );
  if (plan.route === "async") return runAsync(plan, ctx.output, ctx.logger);
  const format = plan.format as VieneuFormat;
  if (plan.route === "speech-stream") {
    return runStream(plan, format, plan.stream as VieneuStreamMode, ctx.output, ctx.logger);
  }
  return runSpeech(plan, format, ctx.output);
}

export function registerVieneuTtsCommand(parent: Command): void {
  parent
    .command("tts")
    .description(
      "Vietnamese text-to-speech on the VieNeu Cloud API v4 (one file, a pcm/ulaw stream, or an async job for long text) or, with --mode local, on your own VieNeu-TTS v3 Turbo server",
    )
    .option(
      "--mode <mode>",
      "cloud (hosted VieNeu Cloud API v4) or local (your server at VIENEU_LOCAL_BASE_URL); never falls back to the other",
      "cloud",
    )
    .option("--text <str>", "Text to speak (v4 cue tags such as [cười] are sent as written)")
    .option("--prompt <str>", "Alias for --text")
    .option("--text-file <path>", "Read the text to speak from a UTF-8 file")
    .option(
      "--voice <id>",
      "v4 voice id or display name (multix vieneu voices list), or your clone_… voice; with --mode local, a voice of that server",
    )
    .option(
      "--format <fmt>",
      `Output ${VIENEU_FORMATS.join("|")} (default mp3; pcm with --stream; not with --async). Self-hosted: wav (default) or pcm`,
    )
    .option(
      "--sample-rate <hz>",
      `${VIENEU_SAMPLE_RATES.join("|")} (opus is always 48000, ulaw 8000, pcm defaults to 24000). Self-hosted: ${VIENEU_LOCAL_SAMPLE_RATES.join("|")} (default ${VIENEU_LOCAL_DEFAULT_SAMPLE_RATE})`,
    )
    .option("--speed <n>", `Speaking rate, ${VIENEU_SPEED_MIN} to ${VIENEU_SPEED_MAX}`)
    .option("--engine <engine>", "Engine; only v4 (v3 was retired on 2026-09-24)")
    .option("--ai-refine", "VieNeu's AI text pass (formulas, acronyms, English); billed extra")
    .option("--no-pronunciation", "Read the text as sent, without your saved pronunciation rules")
    .option(
      "--stream [mode]",
      "Stream pcm/ulaw while it is generated: sse (default; proves the audio is whole) or audio. A self-hosted server always streams, over sse unless you ask for audio",
    )
    .option("--async", "Long text: submit a job (POST /v1/tts) instead of waiting on one response")
    .option("--wait", "With --async: poll until the job finishes and download the audio")
    .option(
      "--wait-timeout <ms>",
      "Polling timeout in milliseconds; on a self-hosted server, the limit for the whole run",
      String(DEFAULT_JOB_WAIT_MS),
    )
    .option(
      "--idempotency-key <key>",
      "With --async: resubmit an earlier request (same text and options) without paying twice",
    )
    .option(
      "--temperature <n>",
      "Self-hosted only: sampling temperature, 0 to 2 (server default 0.8)",
    )
    .option("--top-k <n>", "Self-hosted only: 1 to 1024 (server default 25)")
    .option("--top-p <n>", "Self-hosted only: above 0, up to 1 (server default 0.95)")
    .option("--repetition-penalty <n>", "Self-hosted only: 1 to 2 (server default 1.2)")
    .option(
      "--max-chars <n>",
      "Self-hosted only: longest text chunk, 64 to 512 (server default 256)",
    )
    .option("--output <path>", "Copy the generated audio to this path")
    .option("-v, --verbose", "Verbose logging")
    .action(async (opts: VieneuTtsOptions) => {
      const logger = createLogger({ verbose: opts.verbose ?? false, stderr: run.json });
      if (parseVieneuMode(opts.mode) === "local") {
        const local = await runVieneuLocalTts(planVieneuLocalTts(opts), {
          output: opts.output,
          logger,
        });
        printVieneuLocalTts(local, logger);
        return;
      }
      const plan = planVieneuTts(opts);
      run.requestModel = plan.engine;
      const result = await runVieneuTts(plan, { output: opts.output, logger });
      if (run.json) {
        console.log(JSON.stringify(result));
        return;
      }
      if (!result.path) {
        logger.success(`VieNeu job ${result.job_id} is ${result.job_status}`);
        if (result.resume) console.log(`  Resume with: ${result.resume}`);
        return;
      }
      logger.success(`Saved: ${result.path}`);
      if (result.output) logger.success(`Copied to: ${result.output}`);
      const details = [
        result.format ?? "",
        result.sample_rate_hz ? `${result.sample_rate_hz} Hz` : "",
        result.encoding ?? "",
        result.duration_s !== null ? `${result.duration_s}s` : "",
        result.tokens_charged !== null ? `${result.tokens_charged} tokens charged` : "",
      ].filter(Boolean);
      console.log(`  ${details.join(", ")}`);
      console.log(`\nGenerated audio: ${result.path}`);
    });
}
