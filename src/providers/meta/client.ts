/**
 * Meta Model API HTTP client: Muse Image generation and edits, Muse Video jobs,
 * Muse Voice Transcribe, Segment Anything Model segmentation and the keyed
 * model list.
 *
 * Runtime-neutral: no node:* imports and no env/logger/fs access, so the same
 * client runs in the CLI and in a Cloudflare Worker.
 *
 * API contract (https://dev.meta.ai/docs/api-reference.md, checked 2026-12-17):
 * - Auth:        `Authorization: Bearer <key>` on https://api.meta.ai/v1
 * - Images:      POST /images/generations, POST /images/edits (JSON, images[].image_url)
 * - Videos:      POST /videos → GET /videos/{id} until completed|failed → GET /videos/{id}/content
 * - Transcribe:  POST /asr/transcribe (multipart: `request` JSON + `audio`)
 * - Segment:     POST /responses with model sam-3.1, streamed (SSE output_text deltas)
 * - Models:      GET /models (OpenAI list shape, `created` in epoch seconds)
 * Errors use an OpenAI-style envelope `{ error: { message, type, param, code } }`.
 */

import { type PollOptions, pollUntil } from "../../core/async-poll.js";
import {
  ConfigError,
  HttpError,
  ProviderError,
  ProviderJobFailedError,
} from "../../core/errors.js";
import { toFetchError } from "../../core/fetch-error.js";
import { type FetchLike, fetchJson, httpErrorFromResponse } from "../../core/fetch-json.js";
import { fetchSameOrigin } from "../../core/redirect-fetch.js";
import { DEFAULT_META_BASE_URL, META_DASHBOARD_LINK, META_PROVIDER } from "./models.js";
import { SamLineCollector, parseSamLines } from "./sam-output.js";
import type {
  MetaClientOptions,
  MetaImageRequest,
  MetaImagesResponse,
  MetaModel,
  MetaSegmentRequest,
  MetaSegmentResult,
  MetaTranscribeRequest,
  MetaTranscribeResponse,
  MetaVideo,
  MetaVideoRequest,
} from "./types.js";

export { META_PROVIDER };

const IMAGE_TIMEOUT_MS = 300_000;
const SHORT_TIMEOUT_MS = 30_000;
const TRANSCRIBE_TIMEOUT_MS = 600_000;
const SEGMENT_TIMEOUT_MS = 900_000;

export class MetaVideoFailedError extends ProviderJobFailedError {
  constructor(readonly video: MetaVideo) {
    const e = video.error;
    super(
      `Meta video ${video.id} failed${e ? `: ${e.code}: ${e.message}${e.retryable ? " (retryable: a new request may succeed)" : ""}` : ""}`,
      META_PROVIDER,
    );
    this.name = "MetaVideoFailedError";
  }
}

export class MetaClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl?: FetchLike;

  constructor(opts: MetaClientOptions) {
    if (!opts.apiKey?.trim()) {
      throw new ConfigError(`META_API_KEY is not set. Create one at ${META_DASHBOARD_LINK}`);
    }
    this.apiKey = opts.apiKey.trim();
    this.baseUrl = (opts.baseUrl?.trim() || DEFAULT_META_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = opts.fetch;
  }

  private doFetch(input: string, init?: RequestInit): Promise<Response> {
    // Workers' native fetch throws "Illegal invocation" when called as a method.
    const f = this.fetchImpl;
    return f ? f(input, init) : globalThis.fetch(input, init);
  }

  private auth(accept = "application/json"): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}`, Accept: accept };
  }

  private json<T>(
    path: string,
    method: "GET" | "POST",
    body?: unknown,
    timeoutMs = SHORT_TIMEOUT_MS,
  ) {
    return fetchJson<T>({
      url: `${this.baseUrl}${path}`,
      method,
      headers: this.auth(),
      ...(body !== undefined ? { body } : {}),
      timeoutMs,
      fetch: this.fetchImpl,
    });
  }

  /** POST a non-JSON body (multipart or SSE request) and return the checked response. */
  private async raw(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    let response: Response;
    try {
      response = await fetchSameOrigin(
        url,
        { ...init, signal: AbortSignal.timeout(timeoutMs) },
        (u, i) => this.doFetch(u, i),
      );
    } catch (cause) {
      if (cause instanceof HttpError) throw cause;
      throw toFetchError(cause, url, { provider: META_PROVIDER });
    }
    if (!response.ok) throw await httpErrorFromResponse(response, url);
    return response;
  }

  /** POST /images/generations (no input images) or /images/edits (1..10 input images). */
  async image(req: MetaImageRequest): Promise<MetaImagesResponse> {
    const { images, ...rest } = req;
    const edit = images !== undefined && images.length > 0;
    const body = edit ? { ...rest, images: images.map((image_url) => ({ image_url })) } : rest;
    const res = await this.json<MetaImagesResponse>(
      edit ? "/images/edits" : "/images/generations",
      "POST",
      body,
      IMAGE_TIMEOUT_MS,
    );
    if (!res || !Array.isArray(res.data) || res.data.length === 0) {
      throw new ProviderError("Meta image request returned no images", META_PROVIDER);
    }
    return res;
  }

  /** POST /videos: start a video job (returns at once with status queued). */
  async createVideo(req: MetaVideoRequest): Promise<MetaVideo> {
    const video = await this.json<MetaVideo>("/videos", "POST", req);
    if (!video?.id) throw new ProviderError("Meta video job response has no id", META_PROVIDER);
    return video;
  }

  /** GET /videos/{id}. */
  getVideo(id: string, timeoutMs = SHORT_TIMEOUT_MS): Promise<MetaVideo> {
    return this.json<MetaVideo>(`/videos/${encodeURIComponent(id)}`, "GET", undefined, timeoutMs);
  }

  /** Poll a video job until it completes or fails (Meta suggests every 10 to 20 s). */
  waitForVideo(
    id: string,
    opts: Pick<PollOptions<MetaVideo>, "timeoutMs" | "resumeHint" | "onPoll" | "sleep" | "now">,
  ): Promise<MetaVideo> {
    return pollUntil<MetaVideo>({
      intervalMs: 10_000,
      maxIntervalMs: 20_000,
      ...opts,
      fetchStatus: ({ remainingMs }) =>
        this.getVideo(id, Math.max(1_000, Math.min(SHORT_TIMEOUT_MS, remainingMs))),
      isTerminal: (v) => v.status === "completed" || v.status === "failed",
    });
  }

  /** URL of a completed video's MP4 (needs the bearer header). */
  videoContentUrl(id: string): string {
    return `${this.baseUrl}/videos/${encodeURIComponent(id)}/content`;
  }

  /** Headers that download the content URL. */
  downloadHeaders(): Record<string, string> {
    return this.auth("video/mp4, video/quicktime");
  }

  /** POST /asr/transcribe with one complete recording (buffered JSON response). */
  async transcribe(
    req: MetaTranscribeRequest,
    audio: { bytes: Uint8Array; filename: string; mime: string },
  ): Promise<MetaTranscribeResponse> {
    const form = new FormData();
    form.append("request", new Blob([JSON.stringify(req)], { type: "application/json" }));
    form.append("audio", new Blob([audio.bytes], { type: audio.mime }), audio.filename);
    const res = await this.raw(
      "/asr/transcribe",
      { method: "POST", headers: this.auth(), body: form },
      TRANSCRIBE_TIMEOUT_MS,
    );
    const body = (await res.json()) as MetaTranscribeResponse;
    if (typeof body?.transcript !== "string") {
      throw new ProviderError("Meta transcription response has no transcript", META_PROVIDER);
    }
    return body;
  }

  /**
   * POST /responses with SAM, streamed: each `response.output_text.delta`
   * carries one frame line. Empty output means nothing matched.
   */
  async segment(req: MetaSegmentRequest): Promise<MetaSegmentResult> {
    const content: Record<string, unknown>[] = [{ type: "input_text", text: req.prompt }];
    content.push(
      req.media.kind === "image"
        ? { type: "input_image", image_url: req.media.url }
        : { type: "input_video", video_url: req.media.url },
    );
    const metadata: Record<string, string> = {};
    if (req.maskEncoding) metadata.mask_encoding = req.maskEncoding;
    if (req.includeConfidence) metadata.include_confidence = "true";
    if (req.direction) metadata.propagation_direction = req.direction;
    const body = {
      model: req.model,
      input: [{ type: "message", role: "user", content }],
      stream: true,
      store: false,
      ...(Object.keys(metadata).length ? { metadata } : {}),
    };
    const res = await this.raw(
      "/responses",
      {
        method: "POST",
        headers: { ...this.auth("text/event-stream"), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      SEGMENT_TIMEOUT_MS,
    );
    if (!res.body) throw new ProviderError("Meta segmentation returned no body", META_PROVIDER);
    const collector = new SamLineCollector();
    let usage: Record<string, unknown> | undefined;
    let id: string | undefined;
    let completed = false;
    for await (const event of sseEvents(res.body)) {
      const type = typeof event.type === "string" ? event.type : "";
      if (type === "response.output_text.delta" && typeof event.delta === "string") {
        collector.push(event.delta);
      } else if (type === "response.completed") {
        completed = true;
        const r = event.response as { id?: unknown; usage?: unknown } | undefined;
        if (typeof r?.id === "string") id = r.id;
        if (r?.usage && typeof r.usage === "object") usage = r.usage as Record<string, unknown>;
      } else if (
        type === "response.failed" ||
        type === "response.incomplete" ||
        type === "error" ||
        (!type && event.error)
      ) {
        const r = event.response as
          | { error?: { message?: unknown }; incomplete_details?: { reason?: unknown } }
          | undefined;
        const msg =
          r?.error?.message ??
          r?.incomplete_details?.reason ??
          (event as { message?: unknown }).message ??
          (event.error as { message?: unknown } | undefined)?.message;
        throw new ProviderError(
          `Meta segmentation ${type === "response.incomplete" ? "incomplete" : "failed"}${typeof msg === "string" ? `: ${msg}` : ""}`,
          META_PROVIDER,
        );
      }
    }
    if (!completed) {
      throw new ProviderError(
        "Meta segmentation stream ended before response.completed",
        META_PROVIDER,
      );
    }
    const { frames, errors } = parseSamLines(collector.lines);
    return {
      ...(id ? { id } : {}),
      frames,
      ...(errors.length ? { parse_errors: errors } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  /** GET /models: every model this key can call. */
  async listModels(): Promise<{ url: string; models: MetaModel[] }> {
    const url = `${this.baseUrl}/models`;
    const res = await this.json<{ data?: unknown }>("/models", "GET");
    if (!Array.isArray(res?.data)) {
      throw new ProviderError("Meta model list response has no data list", META_PROVIDER);
    }
    const models = res.data.filter(
      (m): m is MetaModel => !!m && typeof (m as MetaModel).id === "string",
    );
    return { url, models };
  }
}

/** Server-sent events of a response body, as parsed JSON `data:` payloads. */
export async function* sseEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<Record<string, unknown>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const flush = function* (block: string) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data || data === "[DONE]") return;
    try {
      const parsed = JSON.parse(data) as unknown;
      if (parsed && typeof parsed === "object") yield parsed as Record<string, unknown>;
    } catch {
      // ignore keep-alives and non-JSON frames
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    for (let m = /\r?\n\r?\n/.exec(buf); m; m = /\r?\n\r?\n/.exec(buf)) {
      const block = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      yield* flush(block);
    }
  }
  buf += decoder.decode();
  if (buf.trim()) yield* flush(buf);
}
