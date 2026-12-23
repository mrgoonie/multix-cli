/**
 * Speech from a self-hosted VieNeu-TTS v3 Turbo server (runtime-neutral, like
 * local-client.ts). The server always streams, as raw chunks or SSE. multix
 * asks for pcm (s16le mono) in both cases: the server's own WAV header carries
 * an unknown length, so the caller writes a real one around the samples.
 *
 * A 429 means the server took nothing on, so it is retried a bounded number of
 * times.
 */

import { HttpError, MultixError, ProviderError, ResponseTooLargeError } from "../../core/errors.js";
import { decodeBase64, parseVieneuError, sseEvents } from "./cloud-client.js";
import {
  Deadline,
  type VieneuLocalClientOptions,
  localBase,
  localHeaders,
  sendLocal,
} from "./local-client.js";
import {
  VIENEU_LOCAL_MODEL,
  VIENEU_PROVIDER,
  type VieneuLocalSampling,
  type VieneuStreamMode,
} from "./models.js";

const MAX_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 15_000;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export interface VieneuLocalSpeechInput {
  text: string;
  /** Omitted: the server's default voice. */
  voice?: string;
  sampleRate: number;
  sampling?: VieneuLocalSampling;
}

export function vieneuLocalSpeechBody(input: VieneuLocalSpeechInput, stream: VieneuStreamMode) {
  return {
    model: VIENEU_LOCAL_MODEL,
    input: input.text,
    ...(input.voice ? { voice: input.voice } : {}),
    response_format: "pcm",
    stream_format: stream,
    sample_rate: input.sampleRate,
    ...input.sampling,
  };
}

export interface VieneuLocalSpeechResult {
  /** Bytes of 16-bit little-endian mono PCM handed to `onChunk`. */
  bytes: number;
  sample_rate_hz: number;
  /** True only when `speech.audio.done` arrived (SSE); its sample count is checked when sent. */
  completion_proven: boolean;
  request_id: string | null;
  attempts: number;
}

export interface VieneuLocalSpeechOptions extends VieneuLocalClientOptions, VieneuLocalSpeechInput {
  stream: VieneuStreamMode;
  onChunk: (chunk: Uint8Array) => void | Promise<void>;
  maxBytes: number;
  /** Whole run, waits for a free slot included. */
  timeoutMs: number;
  /** Longest gap between two pieces of audio. Default 120 s. */
  idleTimeoutMs?: number;
  onRetry?: (waitMs: number, attempt: number) => void;
}

/** POST /audio/speech, waiting out a full queue (429) up to MAX_ATTEMPTS times. */
async function openSpeech(
  opts: VieneuLocalSpeechOptions,
  url: string,
  deadline: Deadline,
): Promise<{ response: Response; attempts: number }> {
  const init = {
    method: "POST",
    headers: localHeaders(opts, {
      Accept: opts.stream === "sse" ? "text/event-stream" : "audio/pcm",
      "Content-Type": "application/json",
    }),
    body: JSON.stringify(vieneuLocalSpeechBody(opts, opts.stream)),
  };
  for (let attempt = 1; ; attempt++) {
    try {
      return { response: await sendLocal(opts, url, init, deadline), attempts: attempt };
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 429 || attempt >= MAX_ATTEMPTS) throw err;
      const wait = Math.min(
        Math.max(err.retryAfterMs ?? 0, 1000 * 2 ** (attempt - 1)),
        MAX_BACKOFF_MS,
      );
      if (wait >= deadline.remainingMs) throw err;
      opts.onRetry?.(wait, attempt);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await deadline.race(
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, wait);
          }),
        );
      } catch {
        throw deadline.error(url) ?? err;
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

/** The PCM of one SSE event, or the sample count that ends the stream. */
function readSpeechEvent(data: string): { pcm?: Uint8Array; done?: { samples: number | null } } {
  let event: Record<string, unknown> | null = null;
  try {
    event = JSON.parse(data) as Record<string, unknown> | null;
  } catch {}
  if (!event || typeof event !== "object") {
    throw new ProviderError("The VieNeu local server sent an SSE event that is not JSON", "vieneu");
  }
  if (event.type === "speech.audio.delta") {
    if (typeof event.audio !== "string") {
      throw new ProviderError("VieNeu speech.audio.delta carried no audio", VIENEU_PROVIDER);
    }
    return { pcm: decodeBase64(event.audio) };
  }
  if (event.type === "speech.audio.done") {
    const usage = event.usage as Record<string, unknown> | undefined;
    return { done: { samples: num(usage?.output_samples) } };
  }
  if (event.type === "speech.audio.error" || event.error !== undefined) {
    throw new ProviderError(
      `VieNeu local stream failed: ${parseVieneuError(data).message}; the partial audio is discarded`,
      VIENEU_PROVIDER,
    );
  }
  return {};
}

/**
 * Synthesize speech as 16-bit mono PCM. Each piece goes to `onChunk` as it
 * arrives; the caller must discard everything when this throws, since a stream
 * that breaks, stalls, or ends before `speech.audio.done` is incomplete.
 */
export async function streamVieneuLocalSpeech(
  opts: VieneuLocalSpeechOptions,
): Promise<VieneuLocalSpeechResult> {
  const url = `${localBase(opts)}/audio/speech`;
  const deadline = new Deadline(opts.timeoutMs, opts.signal);
  try {
    const { response, attempts } = await openSpeech(opts, url, deadline);
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? null;
    const sse = opts.stream === "sse";
    if (sse ? mime !== "text/event-stream" : mime !== null && /json|text\//.test(mime)) {
      await response.body?.cancel().catch(() => {});
      throw new ProviderError(
        `The VieNeu local server answered with ${mime ?? "no Content-Type"} instead of ${sse ? "an SSE stream" : "audio"}`,
        VIENEU_PROVIDER,
      );
    }
    const { bytes, done } = await readSpeech(opts, response, url, deadline);
    return {
      bytes,
      // The server resamples to the rate it was sent, or refuses it.
      sample_rate_hz: Number(response.headers.get("x-sample-rate")) || opts.sampleRate,
      completion_proven: done,
      request_id: response.headers.get("x-request-id")?.slice(0, 80) ?? null,
      attempts,
    };
  } finally {
    deadline.close();
  }
}

async function readSpeech(
  opts: VieneuLocalSpeechOptions,
  response: Response,
  url: string,
  deadline: Deadline,
): Promise<{ bytes: number; done: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError("VieNeu local stream has no body", VIENEU_PROVIDER);
  const sse = opts.stream === "sse";
  const idleMs = opts.idleTimeoutMs ?? 120_000;
  const decoder = new TextDecoder();
  const buffer = { text: "" };
  let bytes = 0;
  let done: { samples: number | null } | undefined;

  const emit = async (chunk: Uint8Array) => {
    bytes += chunk.byteLength;
    if (bytes > opts.maxBytes) throw new ResponseTooLargeError(opts.maxBytes, url);
    if (chunk.byteLength > 0) await opts.onChunk(chunk);
  };
  const drain = async (final: boolean) => {
    for (const data of sseEvents(buffer, final)) {
      if (done) return;
      const event = readSpeechEvent(data);
      if (event.pcm) await emit(event.pcm);
      done = event.done;
    }
  };

  try {
    while (!done) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no audio for ${Math.round(idleMs / 1000)} s`)),
          idleMs,
        );
      });
      let step: Awaited<ReturnType<typeof reader.read>>;
      try {
        step = await deadline.race(Promise.race([reader.read(), idle]));
      } finally {
        clearTimeout(timer);
      }
      if (step.done) break;
      if (sse) {
        buffer.text += decoder.decode(step.value, { stream: true });
        await drain(false);
      } else {
        await emit(step.value);
      }
    }
    if (sse && !done) {
      buffer.text += decoder.decode();
      await drain(true);
    }
  } catch (err) {
    // Closing the connection frees the server's stream slot.
    await reader.cancel().catch(() => {});
    const stopped = deadline.error(url);
    if (stopped) throw stopped;
    if (err instanceof MultixError) throw err;
    throw new HttpError(
      0,
      `the stream broke before it finished (${err instanceof Error ? err.message : String(err)}); the partial audio is discarded, run it again`,
      url,
      undefined,
      { cause: err },
    );
  }
  await reader.cancel().catch(() => {});
  const incomplete = (reason: string) =>
    new HttpError(0, `${reason}, so the audio is incomplete and discarded; run it again`, url);
  if (sse && !done) throw incomplete("the stream ended without speech.audio.done");
  if (bytes === 0) throw new ProviderError("VieNeu local stream carried no audio", VIENEU_PROVIDER);
  if (bytes % 2 !== 0) throw incomplete("the stream ended inside a 16-bit sample");
  if (done?.samples != null && done.samples * 2 !== bytes) {
    throw incomplete(`the server sent ${done.samples} samples but ${bytes / 2} arrived`);
  }
  return { bytes, done: done !== undefined };
}
