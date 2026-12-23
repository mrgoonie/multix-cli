/**
 * Client for a self-hosted VieNeu-TTS v3 Turbo server (runtime-neutral: no
 * `node:*` imports; the caller passes `fetch`, the base URL and the optional
 * Bearer key). Contract: apps/openai_speech.py in
 * https://github.com/pnnbao97/VieNeu-TTS.
 *
 * Routes, under a base URL that ends in /v1:
 * - POST /audio/speech: see local-speech.ts.
 * - GET /models, GET /voices, POST /voices (multipart clone, kept in the
 *   server's memory only).
 * - GET /health at the server root.
 *
 * Nothing here is billed. Errors never echo the text or the key.
 */

import { HttpError, MultixError, ProviderError } from "../../core/errors.js";
import { toFetchError } from "../../core/fetch-error.js";
import { type FetchLike, parseRetryAfter } from "../../core/fetch-json.js";
import { fetchFollowingRedirects } from "../../core/redirect-fetch.js";
import { NOT_SENT_CODES, errorCodes, readCappedText } from "../../core/response-read.js";
import { parseVieneuError } from "./cloud-client.js";
import { VIENEU_LOCAL_ROUTING, VIENEU_PROVIDER } from "./models.js";

const ERROR_BODY_MAX = 64 * 1024;
const JSON_BODY_MAX = 4 * 1024 * 1024;

export interface VieneuLocalClientOptions {
  /** The server's own key (its VIENEU_API_KEY); never the VieNeu Cloud key. */
  apiKey?: string;
  /** Default http://127.0.0.1:8000/v1. */
  baseUrl?: string;
  fetch?: FetchLike;
  /** Cancels the request, including a wait between retries. */
  signal?: AbortSignal;
}

export function localBase(opts: VieneuLocalClientOptions): string {
  return (opts.baseUrl?.trim() || VIENEU_LOCAL_ROUTING.defaultUrl).replace(/\/+$/, "");
}

/** /health sits beside /v1, not under it. */
export function vieneuLocalHealthUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "")}/health`;
}

export function localHeaders(opts: VieneuLocalClientOptions, extra: Record<string, string> = {}) {
  return {
    Accept: "application/json",
    ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
    ...extra,
  };
}

function hintFor(status: number, message: string): string {
  switch (status) {
    case 400:
      return /voice '/.test(message)
        ? "list voices with multix vieneu voices list --mode local; a cloned voice is gone once the server restarts, so enroll it again"
        : "";
    case 401:
    case 403:
      return "set VIENEU_LOCAL_API_KEY to the key the server was started with; a VieNeu Cloud key is never sent here";
    case 404:
      return "no such route: VIENEU_LOCAL_BASE_URL must point at a VieNeu-TTS v3 Turbo server and include /v1";
    case 409:
      return "pick another --name";
    case 413:
      return "use a clip of 3 to 8 seconds";
    case 429:
      return "every stream slot and the queue are taken: retry later, or raise VIENEU_MAX_STREAMS or VIENEU_QUEUE on the server";
    case 503:
      return "the server's speech engine is down and does not recover by itself: restart the server";
    default:
      return status >= 500 ? "server error: see the server's log" : "";
  }
}

function localHttpError(status: number, text: string, h: Headers, url: string): HttpError {
  const { message } = parseVieneuError(text);
  const hint = hintFor(status, message);
  const requestId = h.get("x-request-id");
  const rid = requestId ? ` (request id ${requestId.slice(0, 80)})` : "";
  return new HttpError(
    status,
    `${message || "no error message"}${hint ? `; ${hint}` : ""}${rid}`,
    url,
    parseRetryAfter(h.get("retry-after")),
  );
}

/** One deadline and the caller's cancellation, shared by every attempt and the body read. */
export class Deadline {
  readonly signal: AbortSignal;
  private readonly controller = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly onCancel = () => this.controller.abort();
  private readonly endsAt: number;
  timedOut = false;

  constructor(
    private readonly timeoutMs: number,
    private readonly cancel: AbortSignal | undefined,
  ) {
    this.signal = this.controller.signal;
    this.endsAt = Date.now() + timeoutMs;
    this.timer = setTimeout(() => {
      this.timedOut = true;
      this.controller.abort();
    }, timeoutMs);
    if (cancel?.aborted) this.controller.abort();
    else cancel?.addEventListener("abort", this.onCancel, { once: true });
  }

  get remainingMs(): number {
    return this.endsAt - Date.now();
  }

  /** Why the signal fired, as the error to report; undefined when it did not. */
  error(url: string): Error | undefined {
    if (this.cancel?.aborted) {
      return new MultixError("VieNeu local request cancelled", "CANCELLED");
    }
    if (!this.timedOut) return undefined;
    return new HttpError(0, `timed out after ${Math.round(this.timeoutMs / 1000)} s`, url);
  }

  /** `promise`, or a rejection as soon as the deadline passes or the caller cancels. */
  async race<T>(promise: Promise<T>): Promise<T> {
    let stop: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      stop = () => reject(new Error("aborted"));
      if (this.signal.aborted) stop();
      else this.signal.addEventListener("abort", stop, { once: true });
    });
    try {
      return await Promise.race([promise, aborted]);
    } finally {
      if (stop) this.signal.removeEventListener("abort", stop);
    }
  }

  close(): void {
    clearTimeout(this.timer);
    this.cancel?.removeEventListener("abort", this.onCancel);
  }
}

function connectionError(cause: unknown, url: string, deadline: Deadline): Error {
  const stopped = deadline.error(url);
  if (stopped) return stopped;
  if (cause instanceof MultixError) return cause;
  if (errorCodes(cause).some((code) => NOT_SENT_CODES.has(code))) {
    return new HttpError(
      0,
      "cannot connect: is the VieNeu-TTS server running? It loads its weights before it listens, so a first start takes minutes. Start it with `uv run python -m apps.openai_speech` or point VIENEU_LOCAL_BASE_URL at it",
      url,
      undefined,
      { cause },
    );
  }
  return toFetchError(cause, url, { provider: VIENEU_PROVIDER });
}

/** Send one request; HttpError on a non-2xx answer or a connection failure. */
export async function sendLocal(
  opts: VieneuLocalClientOptions,
  url: string,
  init: RequestInit,
  deadline: Deadline,
): Promise<Response> {
  let response: Response;
  try {
    // crossOrigin "error": neither the key nor the text follows a redirect to another host.
    ({ response } = await deadline.race(
      fetchFollowingRedirects(
        url,
        { ...init, signal: deadline.signal },
        { fetch: opts.fetch, crossOrigin: "error" },
      ),
    ));
  } catch (cause) {
    throw connectionError(cause, url, deadline);
  }
  if (response.ok) return response;
  const text = await readCappedText(response, ERROR_BODY_MAX);
  throw localHttpError(response.status, text, response.headers, url);
}

/** Read a JSON body; `what` names the route in an error. */
async function readJson(response: Response, what: string): Promise<Record<string, unknown>> {
  const text = await readCappedText(response, JSON_BODY_MAX);
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {}
  throw new ProviderError(
    `The VieNeu local server sent no JSON object for ${what}; check that VIENEU_LOCAL_BASE_URL is a VieNeu-TTS v3 Turbo server`,
    VIENEU_PROVIDER,
  );
}

async function getJson(
  opts: VieneuLocalClientOptions & { timeoutMs?: number },
  url: string,
  what: string,
): Promise<Record<string, unknown>> {
  const deadline = new Deadline(opts.timeoutMs ?? 30_000, opts.signal);
  try {
    const init = { method: "GET", headers: localHeaders(opts) };
    return await readJson(await sendLocal(opts, url, init, deadline), what);
  } finally {
    deadline.close();
  }
}

const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The object entries of a list answer's `data`. */
function rows(body: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(body.data)
    ? body.data.filter((r): r is Record<string, unknown> => r !== null && typeof r === "object")
    : [];
}

export interface VieneuLocalHealth {
  status: string | null;
  backend: string | null;
  max_streams: number | null;
  active: number | null;
  waiting: number | null;
  sample_rate: number | null;
}

/** GET /health: HttpError 503 with the server's reason once its engine died. */
export async function getVieneuLocalHealth(
  opts: VieneuLocalClientOptions & { timeoutMs?: number },
): Promise<VieneuLocalHealth> {
  const body = await getJson(opts, vieneuLocalHealthUrl(localBase(opts)), "GET /health");
  return {
    status: str(body.status),
    backend: str(body.backend),
    max_streams: num(body.max_streams),
    active: num(body.active),
    waiting: num(body.waiting),
    sample_rate: num(body.sample_rate),
  };
}

export interface VieneuLocalModel {
  id: string;
  backend: string | null;
  sample_rate: number | null;
  max_streams: number | null;
  response_formats: string[];
  stream_formats: string[];
  sample_rates: number[];
}

export async function listVieneuLocalModels(
  opts: VieneuLocalClientOptions,
): Promise<VieneuLocalModel[]> {
  const list = <T>(v: unknown, is: (x: unknown) => x is T): T[] =>
    Array.isArray(v) ? v.filter(is) : [];
  const isString = (x: unknown): x is string => typeof x === "string";
  const isNumber = (x: unknown): x is number => typeof x === "number";
  return rows(await getJson(opts, `${localBase(opts)}/models`, "GET /v1/models")).map((m) => ({
    id: str(m.id) ?? "",
    backend: str(m.backend),
    sample_rate: num(m.sample_rate),
    max_streams: num(m.max_streams),
    response_formats: list(m.response_formats, isString),
    stream_formats: list(m.stream_formats, isString),
    sample_rates: list(m.sample_rates, isNumber),
  }));
}

export interface VieneuLocalVoice {
  id: string;
  name: string | null;
  description: string | null;
  gender: string | null;
  featured: boolean;
  aliases: string[];
}

export async function listVieneuLocalVoices(
  opts: VieneuLocalClientOptions,
): Promise<VieneuLocalVoice[]> {
  return rows(await getJson(opts, `${localBase(opts)}/voices`, "GET /v1/voices"))
    .map((v) => ({
      id: str(v.id) ?? str(v.name) ?? "",
      name: str(v.name),
      description: str(v.description),
      gender: str(v.gender),
      featured: v.featured === true,
      aliases: Array.isArray(v.aliases)
        ? v.aliases.filter((a): a is string => typeof a === "string")
        : [],
    }))
    .filter((v) => v.id !== "");
}

export interface VieneuLocalCloneInput {
  name: string;
  clip: Blob;
  /** Only its extension matters to the server: it picks the decoder. */
  filename: string;
  /** Server default true: background noise is removed from the clip first. */
  denoise?: boolean;
  description?: string;
}

/** Enroll a voice. The server keeps it in memory only; the same name replaces an earlier clone. */
export async function cloneVieneuLocalVoice(
  opts: VieneuLocalClientOptions & VieneuLocalCloneInput & { timeoutMs?: number },
): Promise<{ id: string; name: string; description: string | null }> {
  const form = new FormData();
  form.append("name", opts.name);
  form.append("file", opts.clip, opts.filename);
  form.append("denoise", String(opts.denoise ?? true));
  if (opts.description) form.append("description", opts.description);
  const deadline = new Deadline(opts.timeoutMs ?? 300_000, opts.signal);
  try {
    const init = { method: "POST", headers: localHeaders(opts), body: form };
    const body = await readJson(
      await sendLocal(opts, `${localBase(opts)}/voices`, init, deadline),
      "POST /v1/voices",
    );
    const id = str(body.id) ?? str(body.name);
    if (!id) {
      throw new ProviderError("The VieNeu local server named no enrolled voice", VIENEU_PROVIDER);
    }
    return { id, name: str(body.name) ?? id, description: str(body.description) };
  } finally {
    deadline.close();
  }
}
