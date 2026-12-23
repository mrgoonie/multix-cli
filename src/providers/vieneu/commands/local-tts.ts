/**
 * multix vieneu tts --mode local — speech from a self-hosted VieNeu-TTS v3
 * Turbo server. The server always streams; the audio goes to a `.part` file
 * that is kept only once the stream is complete, and a WAV gets a header with
 * its real length (the server's own says "unknown"). Nothing is billed, and
 * neither the text nor a key is logged.
 */

import { createHash } from "node:crypto";
import { run } from "../../../agent/run-state.js";
import { ProviderError, ValidationError } from "../../../core/errors.js";
import { maxDownloadBytes } from "../../../core/http-client.js";
import type { Logger } from "../../../core/logger.js";
import { parseWaitTimeoutMs } from "../../../core/wait-timeout.js";
import { pcmToWav } from "../../openrouter/speech-audio.js";
import { localVieneuClient } from "../client.js";
import { type VieneuLocalSpeechResult, streamVieneuLocalSpeech } from "../local-speech.js";
import {
  VIENEU_LOCAL_DEFAULT_SAMPLE_RATE,
  VIENEU_LOCAL_FORMATS,
  VIENEU_LOCAL_MAX_CHARS,
  VIENEU_LOCAL_MODEL,
  VIENEU_LOCAL_SAMPLE_RATES,
  VIENEU_LOCAL_SAMPLING,
  type VieneuLocalFormat,
  type VieneuLocalRange,
  type VieneuLocalSampling,
  type VieneuStreamMode,
} from "../models.js";
import {
  PartFile,
  VIENEU_ENCODING,
  checkOutputExtension,
  copyToOutput,
  newOutputPath,
  rawDuration,
  sha256File,
} from "./audio-output.js";
import { parseStreamMode, refuseOptions } from "./options.js";
import { type SpeechTextOptions, readSpeechText } from "./text-input.js";

const WAV_HEADER_BYTES = 44;
const SIGNAL_EXIT = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/** Options only the self-hosted server has. */
export interface VieneuLocalTtsOptions {
  temperature?: string;
  topK?: string;
  topP?: string;
  repetitionPenalty?: string;
  maxChars?: string;
}

interface LocalTtsInput extends VieneuLocalTtsOptions, SpeechTextOptions {
  voice?: string;
  format?: string;
  sampleRate?: string;
  stream?: string | boolean;
  waitTimeout: string;
  output?: string;
  speed?: string;
  engine?: string;
  aiRefine?: boolean;
  pronunciation?: boolean;
  async?: boolean;
  wait?: boolean;
  idempotencyKey?: string;
}

export function localOnlyOptions(opts: VieneuLocalTtsOptions): Record<string, boolean> {
  return {
    "--temperature": opts.temperature !== undefined,
    "--top-k": opts.topK !== undefined,
    "--top-p": opts.topP !== undefined,
    "--repetition-penalty": opts.repetitionPenalty !== undefined,
    "--max-chars": opts.maxChars !== undefined,
  };
}

function parseInRange(flag: string, value: string, range: VieneuLocalRange): number {
  const n = Number(value.trim());
  const ok =
    value.trim() !== "" &&
    Number.isFinite(n) &&
    (range.exclusiveMin ? n > range.min : n >= range.min) &&
    n <= range.max &&
    (!range.integer || Number.isInteger(n));
  if (!ok) {
    throw new ValidationError(
      `${flag} must be ${range.integer ? "a whole number" : "a number"} ${range.exclusiveMin ? `above ${range.min} and up to` : `from ${range.min} to`} ${range.max}`,
    );
  }
  return n;
}

function parseSampling(opts: VieneuLocalTtsOptions): VieneuLocalSampling {
  const given = [
    ["temperature", "--temperature", opts.temperature],
    ["top_k", "--top-k", opts.topK],
    ["top_p", "--top-p", opts.topP],
    ["repetition_penalty", "--repetition-penalty", opts.repetitionPenalty],
    ["max_chars", "--max-chars", opts.maxChars],
  ] as const;
  const out: VieneuLocalSampling = {};
  for (const [field, flag, value] of given) {
    if (value !== undefined) out[field] = parseInRange(flag, value, VIENEU_LOCAL_SAMPLING[field]);
  }
  return out;
}

export interface VieneuLocalTtsPlan {
  text: string;
  voice: string | undefined;
  format: VieneuLocalFormat;
  sampleRate: number;
  sampling: VieneuLocalSampling;
  stream: VieneuStreamMode;
  timeoutMs: number;
}

/** Validate every option; nothing is sent. */
export function planVieneuLocalTts(opts: LocalTtsInput): VieneuLocalTtsPlan {
  refuseOptions(
    { "--speed": opts.speed !== undefined },
    "local",
    ": the server accepts it but ignores it, so the audio would not change",
  );
  refuseOptions(
    {
      "--engine": opts.engine !== undefined,
      "--ai-refine": opts.aiRefine === true,
      "--no-pronunciation": opts.pronunciation === false,
      "--async": opts.async === true,
      "--wait": opts.wait === true,
      "--idempotency-key": opts.idempotencyKey !== undefined,
    },
    "local",
    " (hosted VieNeu Cloud API only)",
  );
  const text = readSpeechText(opts);
  const chars = [...text].length;
  if (chars > VIENEU_LOCAL_MAX_CHARS) {
    throw new ValidationError(
      `The text is ${chars} characters; a VieNeu-TTS server takes at most ${VIENEU_LOCAL_MAX_CHARS} per request`,
    );
  }
  const format = (opts.format ?? "wav").trim().toLowerCase() as VieneuLocalFormat;
  if (!VIENEU_LOCAL_FORMATS.includes(format)) {
    throw new ValidationError(
      `--format must be ${VIENEU_LOCAL_FORMATS.join(" or ")} with --mode local, got "${opts.format}"`,
    );
  }
  const sampleRate =
    opts.sampleRate === undefined
      ? VIENEU_LOCAL_DEFAULT_SAMPLE_RATE
      : Number(opts.sampleRate.trim());
  if (!(VIENEU_LOCAL_SAMPLE_RATES as readonly number[]).includes(sampleRate)) {
    throw new ValidationError(
      `--sample-rate must be one of ${VIENEU_LOCAL_SAMPLE_RATES.join(", ")} with --mode local`,
    );
  }
  checkOutputExtension(opts.output, format);
  return {
    text,
    voice: opts.voice?.trim() || undefined,
    format,
    sampleRate,
    sampling: parseSampling(opts),
    stream: parseStreamMode(opts.stream) ?? "sse",
    timeoutMs: parseWaitTimeoutMs(opts.waitTimeout),
  };
}

export interface VieneuLocalTtsResult {
  provider: "vieneu";
  mode: "local";
  model: string;
  base_url_host: string;
  route: string;
  /** Null: the server's default voice. */
  voice: string | null;
  input_chars: number;
  text_sha256: string;
  format: VieneuLocalFormat;
  encoding: string | null;
  sample_rate_hz: number;
  bytes: number;
  sha256: string;
  duration_s: number | null;
  completion_proven: boolean;
  request_id: string | null;
  attempts: number;
  warnings: string[];
  path: string;
  output: string | null;
}

/** Delete the partial file and end the run when it is interrupted (nothing was billed). */
function discardOnSignal(discard: () => void): () => void {
  const signals = Object.keys(SIGNAL_EXIT) as Array<keyof typeof SIGNAL_EXIT>;
  const stop = (signal: keyof typeof SIGNAL_EXIT) => {
    run.interrupted = {
      hint: "The run stopped before the audio was complete, so nothing was saved. Your server bills nothing: rerun the command.",
      retryable: false,
    };
    discard();
    process.exit(SIGNAL_EXIT[signal]);
  };
  for (const signal of signals) process.on(signal, stop);
  return () => {
    for (const signal of signals) process.off(signal, stop);
  };
}

export async function runVieneuLocalTts(
  plan: VieneuLocalTtsPlan,
  ctx: { output?: string; logger: Logger },
): Promise<VieneuLocalTtsResult> {
  const client = localVieneuClient();
  run.requestModel = VIENEU_LOCAL_MODEL;
  const wav = plan.format === "wav";
  // Opened by the first piece of audio, so a refused or dry run leaves no file.
  const part: { file?: PartFile } = {};
  const discard = () => part.file?.discard();
  const save = (chunk: Uint8Array) => {
    if (!part.file) {
      part.file = new PartFile(newOutputPath(plan.format));
      if (wav) part.file.write(new Uint8Array(WAV_HEADER_BYTES));
    }
    part.file.write(chunk);
  };
  const release = discardOnSignal(discard);
  let speech: VieneuLocalSpeechResult;
  let dest: string;
  try {
    speech = await streamVieneuLocalSpeech({
      ...client,
      text: plan.text,
      voice: plan.voice,
      sampleRate: plan.sampleRate,
      sampling: plan.sampling,
      stream: plan.stream,
      timeoutMs: plan.timeoutMs,
      maxBytes: maxDownloadBytes(),
      onChunk: save,
      onRetry: (waitMs, attempt) =>
        ctx.logger.info(
          `The VieNeu server is full (429): attempt ${attempt + 1} in ${Math.round(waitMs / 1000)} s`,
        ),
    });
    if (!part.file) throw new ProviderError("The VieNeu local server sent no audio", "vieneu");
    if (wav) part.file.patch(0, wavHeader(speech.bytes, speech.sample_rate_hz));
    dest = part.file.commit();
  } catch (error) {
    discard();
    throw error;
  } finally {
    release();
  }
  const warnings: string[] = [];
  if (!speech.completion_proven) {
    warnings.push(
      "a raw audio stream has no end marker, so completeness is not proven; the default --stream sse has the server confirm the audio is whole",
    );
  }
  if (speech.sample_rate_hz !== plan.sampleRate) {
    warnings.push(`the server answered at ${speech.sample_rate_hz} Hz, not ${plan.sampleRate} Hz`);
  }
  for (const warning of warnings) ctx.logger.warn(warning);
  return {
    provider: "vieneu",
    mode: "local",
    model: VIENEU_LOCAL_MODEL,
    base_url_host: new URL(client.baseUrl).host,
    route: `POST /v1/audio/speech (stream ${plan.stream})`,
    voice: plan.voice ?? null,
    input_chars: [...plan.text].length,
    text_sha256: createHash("sha256").update(plan.text).digest("hex"),
    format: plan.format,
    encoding: VIENEU_ENCODING[plan.format] ?? null,
    sample_rate_hz: speech.sample_rate_hz,
    bytes: speech.bytes + (wav ? WAV_HEADER_BYTES : 0),
    sha256: sha256File(dest),
    duration_s: rawDuration("pcm", speech.bytes, speech.sample_rate_hz),
    completion_proven: speech.completion_proven,
    request_id: speech.request_id,
    attempts: speech.attempts,
    warnings,
    path: dest,
    output: copyToOutput(dest, ctx.output),
  };
}

/** The 44-byte header of a mono 16-bit WAV holding `pcmBytes` of samples. */
function wavHeader(pcmBytes: number, sampleRate: number): Uint8Array {
  const header = pcmToWav(new Uint8Array(0), sampleRate, 1);
  const view = new DataView(header.buffer);
  view.setUint32(4, WAV_HEADER_BYTES - 8 + pcmBytes, true);
  view.setUint32(40, pcmBytes, true);
  return header;
}

export function printVieneuLocalTts(result: VieneuLocalTtsResult, logger: Logger): void {
  if (run.json) {
    console.log(JSON.stringify(result));
    return;
  }
  logger.success(`Saved: ${result.path}`);
  if (result.output) logger.success(`Copied to: ${result.output}`);
  const details = [
    result.format,
    `${result.sample_rate_hz} Hz`,
    result.encoding ?? "",
    result.duration_s !== null ? `${result.duration_s}s` : "",
    `from ${result.base_url_host}`,
  ].filter(Boolean);
  console.log(`  ${details.join(", ")}`);
  console.log(`\nGenerated audio: ${result.path}`);
}
