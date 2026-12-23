/**
 * VieNeu Cloud API v4 client (runtime-neutral: no `node:*` imports; the caller
 * passes `fetch`, the API key and the base URL).
 *
 * Routes (https://docs.vieneu.io/openapi.json):
 * - POST /audio/speech: synchronous audio (OpenAI shape), or a stream of
 *   pcm/ulaw as chunked bytes (`stream_format: "audio"`) or SSE
 *   (`stream_format: "sse"`, complete only with `speech.audio.done`).
 *   Never retried: a second request is a second paid generation.
 * - POST /tts: an async job. Charged before it answers, so every attempt
 *   carries one `Idempotency-Key` and the same body; an ambiguous failure is
 *   retried with that key and nothing else (409 in flight waits, 422 means
 *   the key was reused with another body).
 * - GET /tts/{jobId}, GET /tts?ids=: job state (not billed, not throttled).
 * - GET /voices?engine=v4, GET /engines (no key needed), GET /balance.
 *
 * Errors never echo the text, the key or a signed audio URL.
 */

import { HttpError, MultixError, ProviderError, ResponseTooLargeError } from "../../core/errors.js";
import { toFetchError } from "../../core/fetch-error.js";
import { type FetchLike, parseRetryAfter } from "../../core/fetch-json.js";
import { fetchFollowingRedirects } from "../../core/redirect-fetch.js";
import {
  NOT_SENT_CODES,
  UNKNOWN_REMOTE_STATE,
  errorCodes,
  readCappedBytes,
  readCappedText,
} from "../../core/response-read.js";
import {
  DEFAULT_VIENEU_CLOUD_BASE_URL,
  VIENEU_MAX_BATCH_IDS,
  VIENEU_PROVIDER,
  type VieneuFormat,
  type VieneuStreamMode,
} from "./models.js";

const ERROR_BODY_MAX = 64 * 1024;
const JSON_BODY_MAX = 4 * 1024 * 1024;
const SNIPPET_MAX = 500;
const USAGE_CHECK =
  "so it may be billed: check GET /v1/usage or the VieNeu Developer page before sending it again";

export interface VieneuClientOptions {
  /** Optional on the routes that need no key (voices, engines). */
  apiKey?: string;
  /** Default https://api.vieneu.io/api/v1. */
  baseUrl?: string;
  fetch?: FetchLike;
}

function base(opts: VieneuClientOptions): string {
  return (opts.baseUrl?.trim() || DEFAULT_VIENEU_CLOUD_BASE_URL).replace(/\/+$/, "");
}

function headers(opts: VieneuClientOptions, extra: Record<string, string> = {}) {
  return {
    Accept: "application/json",
    ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
    ...extra,
  };
}

/** Billing headers VieNeu sends on calls that spend tokens. */
export interface VieneuBilling {
  request_id: string | null;
  tokens_charged: number | null;
  tokens_remaining: number | null;
}

function numHeader(h: Headers, name: string): number | null {
  const raw = h.get(name);
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function vieneuBilling(h: Headers): VieneuBilling {
  return {
    request_id: h.get("x-request-id"),
    tokens_charged: numHeader(h, "x-tokens-charged"),
    tokens_remaining: numHeader(h, "x-tokens-remaining"),
  };
}

interface ParsedError {
  message: string;
  code?: string;
  json: boolean;
}

/** Native `{statusCode, message, code}` or OpenAI `{error: {message, type, code, param}}`. */
export function parseVieneuError(text: string): ParsedError {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object") {
      const inner = parsed.error;
      if (inner && typeof inner === "object") {
        const e = inner as Record<string, unknown>;
        const code =
          typeof e.code === "string" ? e.code : typeof e.type === "string" ? e.type : undefined;
        const param = typeof e.param === "string" ? ` (param ${e.param})` : "";
        const msg = typeof e.message === "string" ? e.message : "error";
        return { message: `${msg}${param}`.slice(0, SNIPPET_MAX), code, json: true };
      }
      const raw = parsed.message;
      const msg = Array.isArray(raw)
        ? raw.filter((m) => typeof m === "string").join("; ")
        : typeof raw === "string"
          ? raw
          : typeof parsed.error === "string"
            ? parsed.error
            : undefined;
      if (msg !== undefined || parsed.statusCode !== undefined) {
        return {
          message: (msg ?? "error").slice(0, SNIPPET_MAX),
          code: typeof parsed.code === "string" ? parsed.code : undefined,
          json: true,
        };
      }
    }
  } catch {}
  return { message: text.replace(/\s+/g, " ").trim().slice(0, 200), json: false };
}

/** What to do next for an error status; the provider message stays in front. */
function hintFor(status: number, code: string | undefined, h: Headers): string {
  switch (status) {
    case 400:
      return "check the voice id (multix vieneu voices list), the format and sample rate; v3 voice ids do not work on v4";
    case 401:
      return "VIENEU_API_KEY is missing, malformed or revoked";
    case 403:
      return code === "insufficient_quota"
        ? "the token grant is used up or expired: top up or renew on the VieNeu Developer page"
        : "no active token grant, tokens used up, or the plan does not include this feature";
    case 404:
      return "no job with that id belongs to this key's account";
    case 409:
      return "a request with this Idempotency-Key is still in flight: retry with the same key";
    case 422:
      return code === "IDEMPOTENCY_KEY_REUSED"
        ? "this Idempotency-Key was already used with a different body: use a new key for a new request"
        : "refused by moderation (aiRefine)";
    case 429:
      return h.get("x-ratelimit-limit") !== null || h.get("retry-after") !== null
        ? "rate limit or daily/weekly token cap for this key: wait for Retry-After"
        : "the edge proxy throttled this IP address (shared by every caller behind it): back off";
    default:
      return status >= 500 ? "VieNeu server or worker error: retry shortly" : "";
  }
}

function vieneuHttpError(
  status: number,
  text: string,
  h: Headers,
  url: string,
  options?: ErrorOptions,
): HttpError {
  const parsed = parseVieneuError(text);
  const hint = hintFor(status, parsed.code, h);
  const code = parsed.code ? ` [${parsed.code}]` : "";
  const requestId = h.get("x-request-id");
  const rid = requestId ? ` (request id ${requestId.slice(0, 80)})` : "";
  return new HttpError(
    status,
    `${parsed.message}${code}${hint ? `; ${hint}` : ""}${rid}`,
    url,
    parseRetryAfter(h.get("retry-after")),
    options,
  );
}

/** A paid request cut off after it may have been accepted. */
export function vieneuUnknownState(what: string, reason: string, cause?: unknown): MultixError {
  return new MultixError(
    `VieNeu ${what} request was cut off (${reason}) after it may have been accepted, ${USAGE_CHECK}.`,
    UNKNOWN_REMOTE_STATE,
    cause === undefined ? undefined : { cause },
  );
}

async function send(opts: VieneuClientOptions, url: string, init: RequestInit): Promise<Response> {
  // crossOrigin "error": the key is never forwarded to a redirect on another host.
  const { response } = await fetchFollowingRedirects(url, init, {
    fetch: opts.fetch,
    crossOrigin: "error",
  });
  return response;
}

/** GET a JSON route (free and safe to repeat); HttpError on a non-2xx answer. */
async function getJson<T>(opts: VieneuClientOptions, path: string, timeoutMs = 60_000): Promise<T> {
  const url = `${base(opts)}${path}`;
  let response: Response;
  try {
    response = await send(opts, url, {
      method: "GET",
      headers: headers(opts),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    if (cause instanceof MultixError) throw cause;
    throw toFetchError(cause, url, { provider: VIENEU_PROVIDER });
  }
  const text = await readCappedText(response, response.ok ? JSON_BODY_MAX : ERROR_BODY_MAX);
  if (!response.ok) throw vieneuHttpError(response.status, text, response.headers, url);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ProviderError(`VieNeu returned invalid JSON from ${path.split("?")[0]}`, "vieneu");
  }
}

// ---------------------------------------------------------------------------
// Voices, engines, balance

export interface VieneuVoice {
  id: string;
  name: string | null;
  slug: string | null;
  gender: string | null;
  region: string | null;
  description: string | null;
  engine: string | null;
  kind: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** GET /voices?engine=v4: the catalogue, plus the key owner's clones when a key is sent. */
export async function listVieneuVoices(
  opts: VieneuClientOptions & { engine?: string },
): Promise<VieneuVoice[]> {
  const engine = opts.engine ?? "v4";
  const body = await getJson<{ voices?: unknown; error?: unknown }>(
    opts,
    `/voices?engine=${encodeURIComponent(engine)}`,
  );
  if (typeof body.error === "string" && body.error !== "") {
    // VieNeu answers 200 with an empty list and `error` when its catalogue is unavailable.
    throw new HttpError(
      503,
      `VieNeu could not list voices: ${body.error.slice(0, 200)}; retry shortly`,
      `${base(opts)}/voices`,
    );
  }
  if (!Array.isArray(body.voices)) {
    throw new ProviderError("VieNeu GET /voices returned no voices array", "vieneu");
  }
  return body.voices
    .map((v) => v as Record<string, unknown>)
    .filter((v) => typeof v?.id === "string" && v.id !== "")
    .map((v) => ({
      id: v.id as string,
      name: str(v.name),
      slug: str(v.slug),
      gender: str(v.gender),
      region: str(v.region),
      description: str(v.description),
      engine: str(v.engine),
      kind: str(v.kind),
    }));
}

export interface VieneuEngines {
  globalMultiplier: number | null;
  engines: Array<{
    key: string;
    isDefault: boolean;
    sampleRate: number | null;
    billingMultiplier: number | null;
    features: string[];
  }>;
}

/** GET /engines: live engines, features and billing multipliers (no key needed). */
export async function getVieneuEngines(opts: VieneuClientOptions): Promise<VieneuEngines> {
  const body = await getJson<Record<string, unknown>>({ ...opts, apiKey: undefined }, "/engines");
  const list = Array.isArray(body.engines) ? body.engines : [];
  return {
    globalMultiplier: typeof body.globalMultiplier === "number" ? body.globalMultiplier : null,
    engines: list
      .map((e) => e as Record<string, unknown>)
      .filter((e) => typeof e?.key === "string")
      .map((e) => ({
        key: e.key as string,
        isDefault: e.isDefault === true,
        sampleRate: typeof e.sampleRate === "number" ? e.sampleRate : null,
        billingMultiplier: typeof e.billingMultiplier === "number" ? e.billingMultiplier : null,
        features: Array.isArray(e.features)
          ? e.features.filter((f): f is string => typeof f === "string")
          : [],
      })),
  };
}

/** GET /balance: tokens this key can spend (not billed; 60 calls a minute per IP). */
export async function getVieneuBalance(
  opts: VieneuClientOptions,
): Promise<Record<string, unknown>> {
  return getJson<Record<string, unknown>>(opts, "/balance");
}

// ---------------------------------------------------------------------------
// Synchronous speech

export interface VieneuSpeechBody {
  input: string;
  voice?: string;
  response_format: VieneuFormat;
  sample_rate?: number;
  speed?: number;
  engine?: "v4";
  aiRefine?: boolean;
  applyPronunciation?: boolean;
  stream_format?: VieneuStreamMode;
}

export interface VieneuSpeechAudio extends VieneuBilling {
  audio: Uint8Array;
  /** Content-Type VieNeu sent, lower-cased, without parameters. */
  mime: string | null;
  /** X-Sample-Rate, the only source of the rate for headerless pcm/ulaw. */
  sample_rate_hz: number | null;
  /** X-Vieneu-Job-Id: the library entry of this generation. */
  job_id: string | null;
}

/** Send the one paid POST /audio/speech; never retried. */
async function postSpeech(
  opts: VieneuClientOptions,
  body: VieneuSpeechBody,
  signal: AbortSignal,
): Promise<{ response: Response; url: string }> {
  const url = `${base(opts)}/audio/speech`;
  let response: Response;
  try {
    response = await send(opts, url, {
      method: "POST",
      headers: headers(opts, { "Content-Type": "application/json" }),
      body: JSON.stringify(body),
      signal,
    });
  } catch (cause) {
    throw failureAfterSend(cause, url, "speech");
  }
  if (!response.ok) {
    const text = await readCappedText(response, ERROR_BODY_MAX);
    // An edge page (502/504 HTML) does not say whether VieNeu went on; its JSON does.
    if (response.status >= 500 && !parseVieneuError(text).json) {
      throw vieneuUnknownState("speech", `HTTP ${response.status} from the edge`);
    }
    throw vieneuHttpError(response.status, text, response.headers, url);
  }
  return { response, url };
}

function failureAfterSend(cause: unknown, url: string, what: string): Error {
  if (cause instanceof MultixError) return cause;
  const mapped = toFetchError(cause, url, { provider: VIENEU_PROVIDER });
  const notSent = errorCodes(cause).some((c) => NOT_SENT_CODES.has(c));
  if (mapped instanceof HttpError && !notSent) {
    return vieneuUnknownState(what, mapped.snippet || "connection lost", cause);
  }
  return mapped;
}

function mimeOf(h: Headers): string | null {
  return h.get("content-type")?.split(";")[0]?.trim().toLowerCase() || null;
}

function sampleRateOf(h: Headers): number | null {
  const n = numHeader(h, "x-sample-rate");
  return n !== null && n > 0 ? n : null;
}

/**
 * Synthesize speech in one response. Errors: HttpError for VieNeu's own error
 * answer (nothing billed), ProviderError for a 2xx answer without audio,
 * ResponseTooLargeError past `maxBytes`, UNKNOWN_REMOTE_STATE when the
 * connection broke after the request may have been accepted.
 */
export async function createVieneuSpeech(
  opts: VieneuClientOptions & {
    body: VieneuSpeechBody;
    maxBytes: number;
    /** Whole request. Default 600 s (50 000 characters is about 50 minutes of audio). */
    timeoutMs?: number;
    idleTimeoutMs?: number;
  },
): Promise<VieneuSpeechAudio> {
  const { stream_format: _ignored, ...body } = opts.body;
  const { response, url } = await postSpeech(
    opts,
    body,
    AbortSignal.timeout(opts.timeoutMs ?? 600_000),
  );
  const mime = mimeOf(response.headers);
  if (mime && /json|text\//.test(mime)) {
    const text = await readCappedText(response, ERROR_BODY_MAX);
    throw new ProviderError(
      `VieNeu answered 200 with ${mime} instead of audio: ${parseVieneuError(text).message}`,
      "vieneu",
    );
  }
  let audio: Uint8Array;
  try {
    audio = await readCappedBytes(response, opts.maxBytes, opts.idleTimeoutMs ?? 120_000, url);
  } catch (err) {
    if (err instanceof ResponseTooLargeError) {
      err.message += "; the generation is still billed by VieNeu";
      throw err;
    }
    throw vieneuUnknownState(
      "speech",
      `audio stream failed: ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }
  if (audio.byteLength === 0) {
    throw new ProviderError("VieNeu returned no audio (0 bytes)", "vieneu");
  }
  return {
    audio,
    mime,
    sample_rate_hz: sampleRateOf(response.headers),
    job_id: response.headers.get("x-vieneu-job-id"),
    ...vieneuBilling(response.headers),
  };
}

// ---------------------------------------------------------------------------
// Streaming speech (pcm / ulaw)

export interface VieneuStreamResult extends VieneuBilling {
  bytes: number;
  /** True when VieNeu proved the audio whole (SSE `speech.audio.done`). */
  completion_proven: boolean;
  mime: string | null;
  sample_rate_hz: number | null;
  degraded: boolean;
}

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** One SSE event's data, joined across `data:` lines; comment lines (`:`) are skipped. */
export function* sseEvents(buffer: { text: string }, final = false): Generator<string> {
  for (;;) {
    const match = /\r?\n\r?\n/.exec(buffer.text);
    let block: string;
    if (match) {
      block = buffer.text.slice(0, match.index);
      buffer.text = buffer.text.slice(match.index + match[0].length);
    } else if (final && buffer.text.trim() !== "") {
      block = buffer.text;
      buffer.text = "";
    } else {
      return;
    }
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""));
    if (data.length > 0) yield data.join("\n");
  }
}

/**
 * Stream pcm or ulaw. Each audio chunk goes to `onChunk` as it arrives; the
 * caller writes it and must discard everything when this throws. SSE is
 * accepted only after `speech.audio.done`; `speech.audio.error` or an end
 * before it fails (VieNeu refunds that stream). Raw `audio` streams carry no
 * end marker, so `completion_proven` is false for them.
 */
export async function streamVieneuSpeech(
  opts: VieneuClientOptions & {
    body: VieneuSpeechBody & { stream_format: VieneuStreamMode };
    onChunk: (chunk: Uint8Array) => void | Promise<void>;
    maxBytes: number;
    timeoutMs?: number;
    idleTimeoutMs?: number;
  },
): Promise<VieneuStreamResult> {
  const { response, url } = await postSpeech(
    opts,
    opts.body,
    AbortSignal.timeout(opts.timeoutMs ?? 600_000),
  );
  const mime = mimeOf(response.headers);
  const sse = opts.body.stream_format === "sse";
  if (sse ? mime !== "text/event-stream" : mime !== null && /json|text\//.test(mime)) {
    const text = await readCappedText(response, ERROR_BODY_MAX);
    throw new ProviderError(
      `VieNeu answered 200 with ${mime ?? "no Content-Type"} instead of ${sse ? "an SSE stream" : "audio"}: ${parseVieneuError(text).message}`,
      "vieneu",
    );
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError("VieNeu stream has no body", "vieneu");
  const idleMs = opts.idleTimeoutMs ?? 120_000;
  const decoder = new TextDecoder();
  const buffer = { text: "" };
  let bytes = 0;
  let done = false;

  const emit = async (chunk: Uint8Array) => {
    if (chunk.byteLength === 0) return;
    bytes += chunk.byteLength;
    if (bytes > opts.maxBytes) throw new ResponseTooLargeError(opts.maxBytes, url);
    await opts.onChunk(chunk);
  };

  const handle = async (data: string) => {
    if (done) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data) as Record<string, unknown>;
    } catch {
      throw new ProviderError("VieNeu sent an SSE event that is not JSON", "vieneu");
    }
    if (event.type === "speech.audio.delta") {
      if (typeof event.audio !== "string") {
        throw new ProviderError("VieNeu speech.audio.delta carried no audio", "vieneu");
      }
      await emit(decodeBase64(event.audio));
    } else if (event.type === "speech.audio.done") {
      done = true;
    } else if (event.type === "speech.audio.error") {
      const err = event.error as Record<string, unknown> | undefined;
      const msg =
        typeof err?.message === "string"
          ? err.message
          : typeof event.message === "string"
            ? event.message
            : "generation failed";
      throw new ProviderError(
        `VieNeu stream failed (speech.audio.error): ${msg.slice(0, SNIPPET_MAX)}; the stream is refunded`,
        "vieneu",
      );
    }
  };

  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no stream bytes for ${Math.round(idleMs / 1000)} s`)),
          idleMs,
        );
      });
      let step: Awaited<ReturnType<typeof reader.read>>;
      try {
        step = await Promise.race([reader.read(), idle]);
      } finally {
        clearTimeout(timer);
      }
      if (step.done) break;
      if (!sse) {
        await emit(step.value);
        continue;
      }
      buffer.text += decoder.decode(step.value, { stream: true });
      for (const data of sseEvents(buffer)) await handle(data);
    }
    if (sse) {
      buffer.text += decoder.decode();
      for (const data of sseEvents(buffer, true)) await handle(data);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    if (err instanceof MultixError) throw err;
    throw new ProviderError(
      `VieNeu stream broke before it finished (${err instanceof Error ? err.message : String(err)}); the partial audio is discarded`,
      "vieneu",
      { cause: err },
    );
  }
  if (sse && !done) {
    throw new ProviderError(
      "VieNeu stream ended without speech.audio.done, so the audio is incomplete; it is discarded (VieNeu refunds a stream that does not finish)",
      "vieneu",
    );
  }
  if (bytes === 0) throw new ProviderError("VieNeu stream carried no audio", "vieneu");
  return {
    bytes,
    completion_proven: sse && done,
    mime,
    sample_rate_hz: sampleRateOf(response.headers),
    degraded: response.headers.get("x-stream-degraded") !== null,
    ...vieneuBilling(response.headers),
  };
}

// ---------------------------------------------------------------------------
// Async jobs

export interface VieneuTtsJobBody {
  text: string;
  voiceId?: string;
  speed?: number;
  engine?: "v4";
  aiRefine?: boolean;
  applyPronunciation?: boolean;
}

export interface VieneuJob {
  jobId: string;
  status: string;
  audioUrl: string | null;
  audioUrlExpiresIn: number | null;
  duration: number | null;
  voiceId: string | null;
  textLength: number | null;
  queuePosition: number | null;
  estimatedWaitSeconds: number | null;
  error: string | null;
}

export function toVieneuJob(raw: unknown): VieneuJob {
  const j = (raw ?? {}) as Record<string, unknown>;
  if (typeof j.jobId !== "string" || typeof j.status !== "string") {
    throw new ProviderError("VieNeu job answer has no jobId or status", "vieneu");
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    jobId: j.jobId,
    status: j.status,
    audioUrl: str(j.audioUrl),
    audioUrlExpiresIn: num(j.audioUrlExpiresIn),
    duration: num(j.duration),
    voiceId: str(j.voiceId),
    textLength: num(j.textLength),
    queuePosition: num(j.queuePosition),
    estimatedWaitSeconds: num(j.estimatedWaitSeconds),
    error: str(j.error),
  };
}

/** 8-128 printable ASCII characters, no whitespace (VieNeu's rule). */
export function isValidIdempotencyKey(key: string): boolean {
  return /^[\x21-\x7e]{8,128}$/.test(key);
}

export interface VieneuSubmitResult extends VieneuBilling {
  job: VieneuJob;
  idempotency_key: string;
  /** True when VieNeu answered with the job of an earlier attempt under this key. */
  replayed: boolean;
  attempts: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Submit POST /tts with `idempotencyKey`. The body is serialized once and the
 * same bytes and key are sent on every attempt. Retried (bounded): network
 * failures and timeouts, edge 5xx pages, 409 IDEMPOTENCY_IN_FLIGHT, 503 and an
 * application 429. Not retried: any other 4xx, including 422
 * IDEMPOTENCY_KEY_REUSED. When attempts run out on an ambiguous failure the
 * error is UNKNOWN_REMOTE_STATE naming the key to resubmit with.
 */
export async function submitVieneuJob(
  opts: VieneuClientOptions & {
    body: VieneuTtsJobBody;
    idempotencyKey: string;
    /** Default 4. */
    maxAttempts?: number;
    /** Per attempt. Default 60 s. */
    timeoutMs?: number;
    /** Longest wait between attempts, Retry-After included. Default 30 s. */
    maxDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<VieneuSubmitResult> {
  if (!isValidIdempotencyKey(opts.idempotencyKey)) {
    throw new ProviderError(
      "Idempotency-Key must be 8-128 printable ASCII characters with no whitespace",
      "vieneu",
    );
  }
  const url = `${base(opts)}/tts`;
  const payload = JSON.stringify(opts.body);
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 4);
  const maxDelay = opts.maxDelayMs ?? 30_000;
  const sleep = opts.sleep ?? defaultSleep;
  let ambiguous: string | undefined;
  let lastCause: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let retryAfterMs: number | undefined;
    let response: Response | undefined;
    try {
      response = await send(opts, url, {
        method: "POST",
        headers: headers(opts, {
          "Content-Type": "application/json",
          "Idempotency-Key": opts.idempotencyKey,
        }),
        body: payload,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
      });
    } catch (cause) {
      if (cause instanceof MultixError) throw cause;
      const mapped = toFetchError(cause, url, { provider: VIENEU_PROVIDER });
      if (!(mapped instanceof HttpError)) throw mapped;
      const notSent = errorCodes(cause).some((c) => NOT_SENT_CODES.has(c));
      // Proven not sent only matters if no earlier attempt may have reached VieNeu.
      if (!notSent) ambiguous = mapped.snippet || "connection lost";
      lastCause = mapped;
    }
    if (response) {
      if (response.ok) {
        const text = await readCappedText(response, JSON_BODY_MAX);
        let job: VieneuJob | undefined;
        try {
          job = toVieneuJob(JSON.parse(text));
        } catch {
          // Created and charged, but the answer was lost: ask again under the same key.
          ambiguous = "the job answer could not be read";
        }
        if (job) {
          return {
            job,
            idempotency_key: opts.idempotencyKey,
            replayed: response.headers.get("idempotent-replayed") === "true",
            attempts: attempt,
            ...vieneuBilling(response.headers),
          };
        }
      } else {
        const text = await readCappedText(response, ERROR_BODY_MAX);
        const status = response.status;
        const error = vieneuHttpError(status, text, response.headers, url);
        lastCause = error;
        retryAfterMs = error.retryAfterMs;
        if (status >= 500 || status === 409) {
          // Resending under the same key is always safe, so every 5xx is retried.
          if (status !== 503) {
            ambiguous = status === 409 ? "the first attempt is still in flight" : `HTTP ${status}`;
          }
        } else if (status === 429 && (retryAfterMs ?? 0) <= maxDelay) {
          // A short rate limit: nothing was created by this attempt.
        } else if (ambiguous) {
          // An earlier attempt may have created the job; this answer does not say otherwise.
          throw unknownJob(opts.idempotencyKey, `${ambiguous}, then HTTP ${status}`, error);
        } else {
          // VieNeu's own answer: nothing was created, or (422) the key is spent on another body.
          throw error;
        }
      }
    }
    if (attempt < maxAttempts) {
      const backoff = Math.min(1000 * 2 ** (attempt - 1), maxDelay);
      await sleep(Math.min(Math.max(retryAfterMs ?? backoff, 250), maxDelay));
    }
  }
  if (ambiguous) {
    throw unknownJob(
      opts.idempotencyKey,
      `no clear answer after ${maxAttempts} attempts: ${ambiguous}`,
      lastCause,
    );
  }
  throw lastCause instanceof Error
    ? lastCause
    : new ProviderError("VieNeu async TTS submission failed", "vieneu");
}

/** The job may exist and be charged: name the key that recovers it without a second charge. */
function unknownJob(key: string, reason: string, cause?: unknown): MultixError {
  return new MultixError(
    `VieNeu async TTS submission is in an unknown state (${reason}). The job may exist and be charged. Resubmit the SAME text and options with --idempotency-key ${key} (within 24 h): VieNeu then returns that job instead of charging again.`,
    UNKNOWN_REMOTE_STATE,
    cause === undefined ? undefined : { cause },
  );
}

/** GET /tts/{jobId}. */
export async function getVieneuJob(
  opts: VieneuClientOptions & { jobId: string; timeoutMs?: number },
): Promise<VieneuJob> {
  const raw = await getJson<unknown>(
    opts,
    `/tts/${encodeURIComponent(opts.jobId)}`,
    opts.timeoutMs ?? 60_000,
  );
  return toVieneuJob(raw);
}

/** GET /tts?ids=: up to 50 jobs in one call; unknown or foreign ids come back in `missing`. */
export async function getVieneuJobs(
  opts: VieneuClientOptions & { jobIds: readonly string[]; timeoutMs?: number },
): Promise<{ jobs: VieneuJob[]; missing: string[] }> {
  if (opts.jobIds.length === 0 || opts.jobIds.length > VIENEU_MAX_BATCH_IDS) {
    throw new ProviderError(
      `VieNeu batch polling takes 1 to ${VIENEU_MAX_BATCH_IDS} job ids`,
      "vieneu",
    );
  }
  const ids = opts.jobIds.map((id) => encodeURIComponent(id)).join(",");
  const raw = await getJson<{ jobs?: unknown; missing?: unknown }>(
    opts,
    `/tts?ids=${ids}`,
    opts.timeoutMs ?? 60_000,
  );
  return {
    jobs: Array.isArray(raw.jobs) ? raw.jobs.map(toVieneuJob) : [],
    missing: Array.isArray(raw.missing)
      ? raw.missing.filter((m): m is string => typeof m === "string")
      : [],
  };
}
