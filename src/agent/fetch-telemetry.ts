/**
 * Wraps globalThis.fetch for the CLI process (never in library or Worker
 * code): records each provider call (method, host, status, time) and the
 * usage its JSON response reports, and in --dry-run stops before the first
 * request leaves the machine. Bodies are read from a clone and only for
 * JSON responses: whole under a size cap; above it (Gemini TTS returns its
 * audio inline as base64) only a rolling tail is kept, where the usage block
 * sits, so downloads are never buffered twice.
 */

import { redactUrl, redactUrlsInText } from "../core/redact.js";
import { keyStandIn, missingKeys } from "../core/required-key.js";
import { extractUsage, hasUsage } from "../core/usage-extract.js";
import { DECISIONS_URL } from "../providers/gemini/decisions.js";
import { type HttpCall, namesJob, run } from "./run-state.js";

/** Uploads and saved QA copies are not paid passes, even if a response echoes usage. */
export function tracksProviderUsage(call: Pick<HttpCall, "host" | "path">): boolean {
  return (
    !["gemini decide", "video judge", "video defects"].includes(run.command) ||
    `https://${call.host}${call.path}` === DECISIONS_URL ||
    (run.command !== "gemini decide" &&
      `https://${call.host}${call.path}` ===
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent")
  );
}

const MAX_JSON_BYTES = 2_000_000;
/** Tail of an oversized JSON body searched for its trailing usage block. */
const TAIL_BYTES = 64_000;
/** Bodies larger than this are not scanned at all. */
const MAX_SCAN_BYTES = 200_000_000;

export interface DryRunRequest {
  method: string;
  url: string;
  /** Top-level JSON body keys with values shortened; never header values. */
  body?: unknown;
  body_bytes?: number;
  headers?: string[];
  /**
   * Values of headers that carry no secret: ones that select behaviour (Fish Audio's
   * `model`), and an auth header whose key is not set (`Bearer FAL_KEY_NOT_SET`).
   */
  header_values?: Record<string, string>;
}

/** Header values a dry run may show: they choose what runs and is billed, and hold no credential. */
const SHOWN_HEADER_VALUES = new Set(["model"]);

/** Request URL without query string or fragment (signed URLs, keys). */
export function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return "(invalid url)";
  }
}

/**
 * A string as a dry run shows it: every URL's query, fragment and userinfo
 * redacted (pre-signed URLs carry credentials), then capped, so a long signed
 * URL keeps its origin and path. Data URLs and long text show only their length.
 */
export function shortenText(value: string): string {
  if (value.startsWith("data:")) return `<${value.length} chars>`;
  // A single URL goes through redactUrl whole (a quote inside its query included);
  // in text, the rest of a query cut at a quote is dropped with it.
  const redacted = /^[a-z][a-z0-9+.-]{0,31}:\/\/\S+$/i.test(value)
    ? redactUrl(value)
    : redactUrlsInText(value).replace(/\?\[redacted\][^\s"<>\\]+/g, "?[redacted]");
  return redacted.length > 400 ? `<${value.length} chars>` : redacted;
}

function shorten(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return shortenText(value);
  if (Array.isArray(value)) {
    const items = value.slice(0, 10).map((v) => shorten(v, depth + 1));
    return value.length > 10 ? [...items, `<+${value.length - 10} more>`] : items;
  }
  if (value && typeof value === "object") {
    if (depth > 4) return "<object>";
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        /key|token|secret|password|authorization/i.test(k) ? "[redacted]" : shorten(v, depth + 1),
      ]),
    );
  }
  return value;
}

function describeRequest(input: string | URL | Request, init?: RequestInit): DryRunRequest {
  const url = input instanceof Request ? input.url : String(input);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const out: DryRunRequest = { method, url: safeUrl(url) };
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const names = [...headers.keys()];
  if (names.length > 0) out.headers = names;
  // A header that carries a missing key's stand-in holds no credential either.
  const standIns = missingKeys().map(keyStandIn);
  const shown = names.filter(
    (n) => SHOWN_HEADER_VALUES.has(n) || standIns.some((s) => (headers.get(n) ?? "").includes(s)),
  );
  if (shown.length > 0) {
    out.header_values = Object.fromEntries(
      shown.map((n) => [n, (headers.get(n) ?? "").slice(0, 100)]),
    );
  }
  const body = init?.body;
  if (typeof body === "string") {
    out.body_bytes = body.length;
    try {
      out.body = shorten(JSON.parse(body));
    } catch {
      out.body = `<${body.length} chars>`;
    }
  } else if (body instanceof FormData) {
    out.body = Object.fromEntries(
      [...body.entries()].map(([k, v]) => [
        k,
        typeof v === "string" ? shorten(v) : `<file ${v.size} bytes>`,
      ]),
    );
  } else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    out.body_bytes = body.byteLength;
  }
  return out;
}

let untracked: typeof fetch | undefined;

/**
 * fetch without the wrapper, for multix's own reads (a price list) that are
 * not the provider request: they are neither shown by --dry-run nor counted
 * in the run's calls. The current global fetch before the wrapper is installed.
 */
export function untrackedFetch(): typeof fetch {
  return untracked ?? globalThis.fetch;
}

/**
 * Install the wrapper. `onDryRun` is called with the first request when the
 * run is a dry run; it must end the process (it never returns normally).
 */
export function installFetchTelemetry(onDryRun: (request: DryRunRequest) => never): void {
  const original = globalThis.fetch;
  if (typeof original !== "function") return;
  untracked = original;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (run.dryRun) onDryRun(describeRequest(input, init));
    const started = Date.now();
    const url = input instanceof Request ? input.url : String(input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    let host = "";
    let path = "";
    try {
      const u = new URL(url);
      host = u.host;
      path = u.pathname;
    } catch {}
    // The model this request names; a GET is a poll or lookup (fal status and result
    // paths carry the model too), never the generation request.
    const track = tracksProviderUsage({ host, path });
    const named = track
      ? (modelFromRequest(path, init?.body) ?? (method === "GET" ? undefined : modelInPath(path)))
      : undefined;
    if (!run.requestModel) run.requestModel = named;
    let response: Response;
    run.requestsStarted++;
    const unfinished = { method, host, path, started };
    unfinishedCalls.add(unfinished);
    try {
      response = await original(input, init);
    } catch (error) {
      run.calls.push({ method, host, path, status: 0, ms: Date.now() - started, started });
      throw error;
    } finally {
      unfinishedCalls.delete(unfinished);
    }
    const call: HttpCall = {
      method,
      host,
      path,
      status: response.status,
      ms: Date.now() - started,
      started,
    };
    const callIndex = run.calls.push(call) - 1;
    if (method === "GET" && response.ok && !isJson(response)) timeDownload(response, call);
    if (!track) return response;
    if (response.ok && method !== "GET" && named && !run.generation) {
      run.generation = { call: callIndex, requested: named };
    }
    // Read in the background: the caller keeps its own size caps and stall detection.
    const pending = recordUsage(response, method, host, path, callIndex).catch(() => {
      // Telemetry never breaks a command.
    });
    pendingReads.add(pending);
    void pending.finally(() => pendingReads.delete(pending));
    return response;
  }) as typeof fetch;
}

/**
 * The model a request names: a JSON body's `model`/`model_id`/`modelId`
 * (OpenAI, OpenRouter, BytePlus, MiniMax, Leonardo, ...) or a Gemini-style
 * `/models/<name>:method` path.
 */
export function modelFromRequest(path: string, body: unknown): string | undefined {
  const fromPath = path.match(/\/models\/([^/:]+):/)?.[1];
  if (fromPath) return decodeURIComponent(fromPath);
  if (typeof body !== "string" || body.length > 5_000_000) return undefined;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    for (const key of ["model", "model_id", "modelId", "version"]) {
      const value = parsed?.[key];
      if (typeof value === "string" && value.length > 0 && value.length <= 200) return value;
    }
  } catch {}
  return undefined;
}

/**
 * The command's model (`--model` or a `<model>` argument) when the request path
 * carries it, as fal (`/fal-ai/flux/dev`) and Replicate
 * (`/v1/models/<owner>/<name>/predictions`) submit a job whose body names no model.
 */
export function modelInPath(path: string): string | undefined {
  const option = typeof run.options.model === "string" ? run.options.model : undefined;
  for (const model of [option, run.positionalModel]) {
    if (model?.includes("/") && path.includes(`/${model}`)) return model;
  }
  return undefined;
}

const MODEL_KEYS = ["model", "modelVersion", "model_version"];

/**
 * The model a successful response names as the one that served it: a
 * top-level `model` (OpenAI, OpenRouter, Replicate), Gemini's `modelVersion`,
 * or the same keys under a `data` object (Atlas Cloud). Never a guess.
 */
export function modelFromResponse(body: unknown): string | undefined {
  const levels = [body, (body as Record<string, unknown> | undefined)?.data];
  for (const level of levels) {
    if (!level || typeof level !== "object" || Array.isArray(level)) continue;
    for (const key of MODEL_KEYS) {
      const value = (level as Record<string, unknown>)[key];
      if (typeof value === "string" && value.length > 0 && value.length <= 200) return value;
    }
  }
  return undefined;
}

/** Gemini's `modelVersion` in the tail of an oversized body (inline TTS audio, which puts it after the audio). */
function modelFromTail(tail: string): string | undefined {
  const value = tail.match(/"modelVersion"\s*:\s*"([^"\\]{1,200})"/)?.[1];
  return value || undefined;
}

const pendingReads = new Set<Promise<void>>();

/** Requests handed to fetch that have not answered yet. */
const unfinishedCalls = new Set<{ method: string; host: string; path: string; started: number }>();

/**
 * Record requests still unanswered (a signal stopped the run mid-request) as
 * cut off: the provider may have accepted and billed the work, so the cost
 * receipt must not settle the run at zero as if nothing was sent.
 */
export function recordUnfinishedCalls(): void {
  for (const { method, host, path, started } of unfinishedCalls) {
    run.calls.push({ method, host, path, status: 0, ms: Date.now() - started, started });
  }
  unfinishedCalls.clear();
}

/** Wait (bounded) for background usage reads, so the summary includes them. */
export async function settleTelemetry(timeoutMs = 2_000): Promise<void> {
  if (pendingReads.size === 0) return;
  await Promise.race([
    Promise.allSettled([...pendingReads]),
    new Promise((resolve) => setTimeout(resolve, timeoutMs).unref()),
  ]);
}

/**
 * Collects a JSON body's bytes as they are read: whole up to MAX_JSON_BYTES,
 * then only a rolling tail; nothing past MAX_SCAN_BYTES.
 */
class BodyCollector {
  private chunks: Uint8Array[] = [];
  private size = 0;
  private tail: Buffer | undefined;
  overflow = false;

  /** False once the body passed MAX_SCAN_BYTES (stop reading). */
  push(value: Uint8Array): boolean {
    this.size += value.byteLength;
    if (this.size > MAX_SCAN_BYTES) {
      this.overflow = true;
      this.chunks = [];
      this.tail = undefined;
      return false;
    }
    if (this.tail) {
      this.tail = Buffer.concat([this.tail, value]);
      if (this.tail.byteLength > TAIL_BYTES * 2) {
        this.tail = this.tail.subarray(this.tail.byteLength - TAIL_BYTES);
      }
      return true;
    }
    this.chunks.push(value);
    if (this.size > MAX_JSON_BYTES) {
      const all = Buffer.concat(this.chunks);
      this.tail = all.subarray(Math.max(0, all.byteLength - TAIL_BYTES));
      this.chunks = [];
    }
    return true;
  }

  result(): JsonRead {
    if (this.overflow) return {};
    if (this.tail) return { tail: this.tail.toString("utf8") };
    return readFromText(Buffer.concat(this.chunks).toString("utf8"));
  }
}

/** Read a clone of the response in the background (started before the caller reads the body). */
async function readClone(response: Response): Promise<JsonRead> {
  const reader = response.clone().body?.getReader();
  if (!reader) return {};
  const collector = new BodyCollector();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!collector.push(value)) {
      await reader.cancel();
      return {};
    }
  }
  return collector.result();
}

const isJson = (response: Response) =>
  (response.headers.get("content-type") ?? "").includes("json");

/** Note when the caller has read a downloaded file to its end, however it reads it. */
function timeDownload(response: Response, call: HttpCall): void {
  call.download = true;
  const done = () => {
    call.ended = Date.now();
  };
  for (const name of ["arrayBuffer", "blob", "text"] as const) {
    const read = response[name].bind(response) as () => Promise<unknown>;
    wrapRead(response, name, async () => {
      const value = await read();
      done();
      return value;
    });
  }
  tapBodyReader(response, () => {}, done);
}

/** Wrap the reader a caller takes from `response.body` (fetchJson reads in chunks this way). */
function tapBodyReader(
  response: Response,
  onChunk: (value: Uint8Array) => void,
  onEnd: () => void,
): void {
  const stream = response.body;
  if (!stream) return;
  const original = stream.getReader;
  const tapped = () => {
    const reader = original.call(stream) as ReadableStreamDefaultReader<Uint8Array>;
    const read = reader.read.bind(reader);
    Object.defineProperty(reader, "read", {
      configurable: true,
      writable: true,
      value: async () => {
        const chunk = await read();
        if (chunk.done) onEnd();
        else onChunk(chunk.value);
        return chunk;
      },
    });
    return reader;
  };
  Object.defineProperty(stream, "getReader", {
    configurable: true,
    writable: true,
    // A BYOB reader (never used for JSON here) is passed through untapped.
    value: (...args: unknown[]) =>
      (args[0] as { mode?: string } | undefined)?.mode
        ? (original as (...a: unknown[]) => unknown).apply(stream, args)
        : tapped(),
  });
}

/**
 * The last top-level-looking `"usageMetadata": {...}` or `"usage": {...}` in a
 * JSON tail, parsed on its own. Strings in a usage block hold no braces, so
 * counting braces finds its end.
 */
export function usageFromTail(tail: string): Record<string, unknown> | undefined {
  for (const key of ["usageMetadata", "usage"]) {
    const at = tail.lastIndexOf(`"${key}"`);
    if (at < 0) continue;
    const open = tail.indexOf("{", at);
    if (open < 0 || !/^"\w+"\s*:\s*$/.test(tail.slice(at, open))) continue;
    let depth = 0;
    for (let i = open; i < tail.length; i++) {
      if (tail[i] === "{") depth++;
      else if (tail[i] === "}" && --depth === 0) {
        try {
          return { [key]: JSON.parse(tail.slice(open, i + 1)) };
        } catch {
          break;
        }
      }
    }
  }
  return undefined;
}

/** A JSON body as read: parsed whole, or only the tail of an oversized one. */
interface JsonRead {
  value?: unknown;
  tail?: string;
}

function readFromText(text: string): JsonRead {
  if (text.length > MAX_JSON_BYTES) return { tail: text.slice(-TAIL_BYTES) };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return {};
  }
}

/**
 * Record a response's usage, model and ids. A JSON body is recorded once, by
 * whichever read finishes first: the caller's own `json()` / `text()` (wrapped
 * here, so the record is complete when the caller's await resumes, even if it
 * then calls process.exit) or the background read of a clone (for callers
 * that stream the body or never read it).
 */
async function recordUsage(
  response: Response,
  method: string,
  host: string,
  path: string,
  callIndex: number,
): Promise<void> {
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  const record = (read: JsonRead) => recordRead(response, method, host, path, callIndex, read);
  if (!(response.ok && isJson(response) && !(declared > MAX_SCAN_BYTES))) {
    record({});
    return;
  }
  let recorded = false;
  const once = (read: JsonRead) => {
    if (recorded) return;
    recorded = true;
    try {
      record(read);
    } catch {
      // Telemetry never breaks a command.
    }
  };
  const json = response.json.bind(response);
  const text = response.text.bind(response);
  wrapRead(response, "json", async () => {
    const value: unknown = await json();
    once({ value });
    return value;
  });
  wrapRead(response, "text", async () => {
    const value = await text();
    once(readFromText(value));
    return value;
  });
  // Cloned before the caller can read the body (this runs before fetch returns);
  // the clone tees the body, so the caller's stream is tapped after it.
  const background = readClone(response);
  const collector = new BodyCollector();
  tapBodyReader(
    response,
    (chunk) => collector.push(chunk),
    () => once(collector.result()),
  );
  once(await background);
}

/** Replace one body reader on this response object only (telemetry errors never reach the caller). */
function wrapRead(
  response: Response,
  name: "json" | "text" | "arrayBuffer" | "blob",
  read: () => Promise<unknown>,
): void {
  Object.defineProperty(response, name, { value: read, configurable: true, writable: true });
}

function recordRead(
  response: Response,
  method: string,
  host: string,
  path: string,
  callIndex: number,
  read: JsonRead,
): void {
  let body: unknown = read.value;
  if (read.tail !== undefined) {
    const tail = read.tail;
    const responseId = tail.match(/"responseId"\s*:\s*"([^"\\]{1,128})"/)?.[1];
    body = { ...usageFromTail(tail), ...(responseId ? { responseId } : {}) };
    if (run.generation?.call === callIndex) run.generation.served ??= modelFromTail(tail);
  } else if (read.value !== undefined && run.generation?.call === callIndex) {
    run.generation.served ??= modelFromResponse(read.value);
  }
  const usage = extractUsage(body, response.headers);
  // A submit's id is kept past the cap once, so uploads before it never hide the job.
  let jobPastCap =
    namesJob(run.calls[callIndex], true, run.group) &&
    !run.ids.some((id) => namesJob(run.calls[run.idCalls.get(id) ?? -1], true, run.group));
  for (const id of usage.ids) {
    if (run.ids.includes(id)) continue;
    if (run.ids.length >= 10) {
      if (!jobPastCap) continue;
      jobPastCap = false;
    }
    run.ids.push(id);
    run.idCalls.set(id, callIndex);
  }
  if (!hasUsage(usage)) return;
  if (usage.sources) {
    usage.sources = Object.fromEntries(
      Object.entries(usage.sources).map(([k, v]) => [k, `${host} ${v}`]),
    );
  }
  if (method === "GET") {
    // Polls repeat the job's running totals: keep the latest per job, or per
    // endpoint family when the response names none. Each read of a job (status,
    // result, the job itself) reports its whole charge, so a reading replaces
    // any earlier one that names the same job.
    // A per-request header id (x-request-id) names the request, not the job.
    const headerValues = new Set(response.headers.values());
    const jobIds = usage.ids.filter((id) => !headerValues.has(id));
    for (const [key, earlier] of run.getUsage) {
      if (key.startsWith(`${host}/`) && earlier.ids.some((id) => jobIds.includes(id))) {
        run.getUsage.delete(key);
      }
    }
    const job = jobIds[0];
    run.getUsage.set(
      job ? `${host}/#job/${job}` : `${host}${path.replace(/[^/]{16,}/g, ":id")}`,
      usage,
    );
  } else {
    run.postUsage.push(usage);
  }
}
