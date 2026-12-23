/**
 * Runtime-neutral WaveSpeedAI REST client: no node:* imports and no env, fs or
 * logger access (the command layer resolves the key and base URL). It never
 * retries a paid POST submission.
 */
import {
  ConfigError,
  HttpError,
  MultixError,
  ProviderError,
  ProviderJobFailedError,
  ResponseTooLargeError,
} from "../../core/errors.js";
import { fetchJson } from "../../core/fetch-json.js";
import { checkUrlSafety } from "../../core/url-safety.js";
import { WAVESPEED_ROUTING, validateWaveModelId } from "./models.js";

export interface WavePrediction {
  id: string;
  model?: string;
  status: string;
  outputs?: unknown[];
  error?: string | null;
  timings?: unknown;
}

/** One entry of GET /models; every field is untrusted until read by a caller that checks it. */
export interface WaveListedModel {
  model_id?: unknown;
  name?: unknown;
  base_price?: unknown;
  description?: unknown;
  type?: unknown;
  api_schema?: unknown;
}

/** Prediction IDs are used in API paths and output file names. */
export const WAVE_PREDICTION_ID = /^[a-zA-Z0-9_-]{1,150}$/;
interface WaveEnvelope<T> {
  code: number;
  message?: string;
  data: T;
}
interface WaveUploadTicket {
  download_url: string;
  upload: { url: string; method?: string; headers?: Record<string, string> };
}

export class WaveSpeedClient {
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string = WAVESPEED_ROUTING.defaultUrl,
    private readonly fetcher: typeof fetch = globalThis.fetch,
  ) {
    if (!apiKey.trim()) throw new ConfigError("WAVESPEED_API_KEY is not set");
  }

  private async send<T>(
    suffix: string,
    method: "GET" | "POST",
    body?: object,
    limits: { timeoutMs?: number; maxBytes?: number } = {},
  ): Promise<WaveEnvelope<T> | undefined> {
    const url = `${this.baseUrl.replace(/\/$/, "")}/${suffix.replace(/^\//, "")}`;
    return fetchJson<WaveEnvelope<T> | undefined>({
      url,
      method,
      body,
      headers: { authorization: `Bearer ${this.apiKey}`, accept: "application/json" },
      fetch: this.fetcher,
      timeoutMs: limits.timeoutMs ?? 60_000,
      maxBytes: limits.maxBytes ?? 2 * 1024 * 1024,
    });
  }

  /**
   * Every model WaveSpeedAI serves, with its input schema (GET /models, free;
   * https://wavespeed.ai/docs/docs-common-api/models). One response, no paging.
   */
  async listModels(): Promise<WaveListedModel[]> {
    const res = await this.send<WaveListedModel[]>("models", "GET", undefined, {
      maxBytes: 40 * 1024 * 1024,
    });
    if (res?.code !== 200 || !Array.isArray(res.data)) {
      throw new ProviderError("WaveSpeedAI model list has no data list", "wavespeed");
    }
    return res.data;
  }

  private async request<T>(suffix: string, method: "GET" | "POST", body?: object): Promise<T> {
    const res = await this.send<T>(suffix, method, body);
    if (!res || res.code !== 200 || res.data === undefined) {
      throw new ProviderError(
        `WaveSpeedAI API error: ${String(res?.message ?? "invalid response")}`,
        "wavespeed",
      );
    }
    return res.data;
  }

  /**
   * POST exactly once: an ambiguous network failure may already have incurred a
   * charge. Any failure once the server answered 2xx (empty, unreadable, oversized
   * or envelope-less body, no valid ID) is also ambiguous: the job may be running.
   */
  async submit(model: string, input: Record<string, unknown>): Promise<WavePrediction> {
    validateWaveModelId(model);
    const unknownState = (cause?: unknown) =>
      new MultixError(
        "WaveSpeedAI submit status unknown. It may have charged a job; check prediction history before retrying.",
        "UNKNOWN_REMOTE_STATE",
        cause === undefined ? undefined : { cause },
      );
    let res: WaveEnvelope<WavePrediction> | undefined;
    try {
      res = await this.send<WavePrediction>(model, "POST", input);
    } catch (error) {
      if (
        error instanceof ResponseTooLargeError ||
        (error instanceof HttpError &&
          (error.status === 0 ||
            error.status >= 500 ||
            (error.status >= 200 && error.status < 300)))
      ) {
        throw unknownState(error);
      }
      throw error;
    }
    const data = res && typeof res === "object" && res.code === 200 ? res.data : undefined;
    if (!data || typeof data.id !== "string" || !WAVE_PREDICTION_ID.test(data.id)) {
      throw unknownState();
    }
    return data;
  }

  async result(id: string): Promise<WavePrediction> {
    if (!WAVE_PREDICTION_ID.test(id)) throw new ProviderError("Invalid prediction ID", "wavespeed");
    return this.request<WavePrediction>(`predictions/${id}/result`, "GET");
  }

  async wait(
    id: string,
    options: { timeoutMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {},
  ): Promise<WavePrediction> {
    const timeoutMs = options.timeoutMs ?? 900_000;
    const sleep =
      options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const started = Date.now();
    let pause = Math.max(2000, options.pollMs ?? 2000);
    while (Date.now() - started < timeoutMs) {
      let prediction: WavePrediction;
      try {
        prediction = await this.result(id);
      } catch (err) {
        if (!(err instanceof HttpError) || ![0, 429, 500, 502, 503, 504].includes(err.status))
          throw err;
        await sleep(Math.min(10000, Math.max(pause, err.retryAfterMs ?? 0)));
        pause = Math.min(10000, pause + 1000);
        continue;
      }
      if (prediction.status === "completed") return prediction;
      if (["failed", "cancelled", "timeout", "deleted"].includes(prediction.status)) {
        throw new ProviderJobFailedError(
          `WaveSpeedAI prediction ${id} ended: ${prediction.status}${prediction.error ? ` (${prediction.error})` : ""}`,
          "wavespeed",
          { terminal: prediction.status === "failed" },
        );
      }
      await sleep(pause);
      pause = Math.min(10000, pause + 1000);
    }
    throw new MultixError(
      `WaveSpeedAI job ${id} still running; resume with multix wavespeed status ${id} --wait`,
      "POLL_TIMEOUT",
    );
  }

  async uploadTicket(
    filename: string,
    size: number,
    contentType?: string,
  ): Promise<WaveUploadTicket> {
    return this.request<WaveUploadTicket>("media/uploads", "POST", {
      filename,
      size,
      ...(contentType ? { content_type: contentType } : {}),
    });
  }

  /** Upload target is a temporary credential. NEVER forward our API key to it. */
  async uploadBytes(ticket: WaveUploadTicket, body: Uint8Array): Promise<string> {
    const url = new URL(ticket?.upload?.url ?? "");
    if (url.protocol !== "https:" || url.username || url.password)
      throw new ProviderError("Untrusted WaveSpeedAI upload ticket", "wavespeed");
    checkUrlSafety(url.toString(), { provider: "wavespeed", action: "upload to" });
    const method = (ticket.upload.method ?? "PUT").toUpperCase();
    if (method !== "PUT" && method !== "POST")
      throw new ProviderError("Untrusted WaveSpeedAI upload method", "wavespeed");
    // Check the returned media URL before sending any bytes, so a refused ticket uploads nothing.
    if (typeof ticket.download_url !== "string" || !/^https:\/\//.test(ticket.download_url))
      throw new ProviderError("Invalid WaveSpeedAI upload download URL", "wavespeed");
    checkUrlSafety(ticket.download_url, { provider: "wavespeed", action: "fetch" });
    const headers = Object.fromEntries(
      Object.entries(ticket.upload.headers ?? {}).filter(
        ([name]) => name.toLowerCase() !== "authorization",
      ),
    );
    const response = await this.fetcher(url, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok)
      throw new ProviderError(
        `WaveSpeedAI upload failed with HTTP ${response.status}`,
        "wavespeed",
      );
    return ticket.download_url;
  }
}

export function waveOutputUrls(result: WavePrediction): string[] {
  return (result.outputs ?? []).flatMap((item) => {
    if (typeof item === "string" && /^https:\/\//.test(item)) return [item];
    if (
      item &&
      typeof item === "object" &&
      "url" in item &&
      typeof item.url === "string" &&
      /^https:\/\//.test(item.url)
    )
      return [item.url];
    return [];
  });
}
