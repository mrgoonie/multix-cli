/**
 * IteraCompute HTTP client: image generation, image editing, pre-flight price
 * estimation, and live model listing.
 *
 * Runtime-neutral: no node:* imports and no env/logger/fs access, so the same
 * client runs in the CLI and in a Cloudflare Worker.
 *
 * API contract (https://iteracompute.com/openapi.json, verified 2026-12-16):
 * - Auth:           `Authorization: Bearer <ITERACOMPUTE_API_KEY>` on https://api.iteracompute.com/v1
 * - Generate image: POST /v1/images/generations (application/json)
 * - Edit image:     POST /v1/images/edits (multipart/form-data)
 * - Price estimate: POST /v1/images/price-estimate (application/json, authenticated)
 * - Models:         GET  /v1/models (public, no key required)
 */

import { ConfigError, HttpError, ProviderError } from "../../core/errors.js";
import { toFetchError } from "../../core/fetch-error.js";
import { type FetchLike, fetchJson, httpErrorFromResponse } from "../../core/fetch-json.js";
import { fetchSameOrigin } from "../../core/redirect-fetch.js";
import {
  DEFAULT_ITERACOMPUTE_BASE_URL,
  ITERACOMPUTE_DASHBOARD_LINK,
  ITERACOMPUTE_PROVIDER,
} from "./models.js";
import { buildImageEditForm } from "./request-body.js";
import type {
  IteraComputeClientOptions,
  IteraComputeImageEditInput,
  IteraComputeImageGenerationRequest,
  IteraComputeImageResponse,
  IteraComputeModelEntry,
  IteraComputePriceEstimateRequest,
  IteraComputePriceEstimateResponse,
} from "./types.js";

export { ITERACOMPUTE_PROVIDER };

const DEFAULT_IMAGE_TIMEOUT_MS = 240_000;
const ESTIMATE_TIMEOUT_MS = 20_000;
const MODELS_TIMEOUT_MS = 20_000;

function normalizeBaseUrl(raw?: string): string {
  return (raw?.trim() || DEFAULT_ITERACOMPUTE_BASE_URL).replace(/\/+$/, "");
}

/** True when a `/v1/models` record advertises an IteraCompute image endpoint. */
export function isIteraComputeImageModel(model: IteraComputeModelEntry): boolean {
  const endpoints = model.model_disclosure?.request_contract?.gateway_endpoints ?? [];
  return endpoints.some((ep) => ep === "/v1/images/generations" || ep === "/v1/images/edits");
}

export class IteraComputeClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl?: FetchLike;
  private readonly timeoutMs: number;

  constructor(opts: IteraComputeClientOptions) {
    if (!opts.apiKey?.trim()) {
      throw new ConfigError(
        `ITERACOMPUTE_API_KEY is not set. Create one at ${ITERACOMPUTE_DASHBOARD_LINK}`,
      );
    }
    this.apiKey = opts.apiKey.trim();
    this.baseUrl = normalizeBaseUrl(opts.baseUrl);
    this.fetchImpl = opts.fetch;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  }

  private doFetch(input: string, init?: RequestInit): Promise<Response> {
    // Workers' native fetch throws "Illegal invocation" when called as a method.
    const f = this.fetchImpl;
    return f ? f(input, init) : globalThis.fetch(input, init);
  }

  private authHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" };
  }

  /** Generate images via POST /v1/images/generations. */
  async generateImage(
    body: IteraComputeImageGenerationRequest,
  ): Promise<IteraComputeImageResponse> {
    const json = await fetchJson<IteraComputeImageResponse>({
      url: `${this.baseUrl}/images/generations`,
      method: "POST",
      headers: this.authHeaders(),
      body,
      timeoutMs: this.timeoutMs,
      fetch: this.fetchImpl,
    });
    if (!json || !Array.isArray(json.data) || json.data.length === 0) {
      throw new ProviderError(
        "IteraCompute image generation returned no images",
        ITERACOMPUTE_PROVIDER,
      );
    }
    return json;
  }

  /** Edit images via POST /v1/images/edits (multipart/form-data). */
  async editImage(input: IteraComputeImageEditInput): Promise<IteraComputeImageResponse> {
    const form = buildImageEditForm(input);
    const url = `${this.baseUrl}/images/edits`;
    let response: Response;
    try {
      response = await fetchSameOrigin(
        url,
        {
          method: "POST",
          headers: this.authHeaders(),
          body: form,
          signal: AbortSignal.timeout(this.timeoutMs),
        },
        (reqUrl, init) => this.doFetch(reqUrl, init),
      );
    } catch (cause) {
      if (cause instanceof HttpError) throw cause;
      throw toFetchError(cause, url, { provider: ITERACOMPUTE_PROVIDER });
    }
    if (!response.ok) throw await httpErrorFromResponse(response, url);
    const json = (await response.json()) as IteraComputeImageResponse;
    if (!json || !Array.isArray(json.data) || json.data.length === 0) {
      throw new ProviderError("IteraCompute image edit returned no images", ITERACOMPUTE_PROVIDER);
    }
    return json;
  }

  /** Pre-flight USD cost estimate via POST /v1/images/price-estimate (not billed). */
  async estimateImagePrice(
    body: IteraComputePriceEstimateRequest,
    timeoutMs = ESTIMATE_TIMEOUT_MS,
  ): Promise<IteraComputePriceEstimateResponse> {
    const json = await fetchJson<IteraComputePriceEstimateResponse>({
      url: `${this.baseUrl}/images/price-estimate`,
      method: "POST",
      headers: this.authHeaders(),
      body,
      timeoutMs,
      fetch: this.fetchImpl,
    });
    if (!json || typeof json !== "object") {
      throw new ProviderError(
        "IteraCompute price-estimate returned an empty response",
        ITERACOMPUTE_PROVIDER,
      );
    }
    return json;
  }

  /** List models from GET /v1/models (image models only by default). */
  async listModels(opts: { imageOnly?: boolean } = {}): Promise<IteraComputeModelEntry[]> {
    return listIteraComputeModels({
      baseUrl: this.baseUrl,
      fetch: this.fetchImpl,
      imageOnly: opts.imageOnly,
    });
  }
}

/**
 * List models from the public, unauthenticated GET /v1/models endpoint.
 * Defaults to image models (`/v1/images/generations` or `/v1/images/edits`).
 */
export async function listIteraComputeModels(
  opts: {
    baseUrl?: string;
    fetch?: FetchLike;
    timeoutMs?: number;
    imageOnly?: boolean;
  } = {},
): Promise<IteraComputeModelEntry[]> {
  const baseUrl = normalizeBaseUrl(opts.baseUrl);
  const json = await fetchJson<{ data?: IteraComputeModelEntry[] }>({
    url: `${baseUrl}/models`,
    headers: { Accept: "application/json" },
    timeoutMs: opts.timeoutMs ?? MODELS_TIMEOUT_MS,
    fetch: opts.fetch,
  });
  const rows = Array.isArray(json?.data) ? json.data : [];
  return opts.imageOnly === false ? rows : rows.filter(isIteraComputeImageModel);
}
