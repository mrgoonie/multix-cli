/**
 * IteraCompute image API shapes (https://iteracompute.com/docs,
 * https://iteracompute.com/openapi.json, and GET https://api.iteracompute.com/v1/models,
 * verified 2026-12-16).
 * Runtime-neutral: no node:* imports.
 */

import type { FetchLike } from "../../core/fetch-json.js";
import type { IteraComputeResponseFormat } from "./models.js";

export type IteraComputeImageOperation = "generation" | "edit";

export interface IteraComputeClientOptions {
  apiKey: string;
  /** Default https://api.iteracompute.com/v1 */
  baseUrl?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

export interface IteraComputeImageGenerationRequest {
  model: string;
  prompt: string;
  n?: number;
  size?: string;
  quality?: string;
  response_format?: IteraComputeResponseFormat;
  output_format?: string;
  aspect_ratio?: string;
  area?: string;
  background?: string;
  seed?: number;
  [key: string]: unknown;
}

export interface IteraComputeImageFile {
  blob: Blob;
  filename: string;
}

export interface IteraComputeImageEditInput {
  model: string;
  prompt: string;
  images: readonly IteraComputeImageFile[];
  mask?: IteraComputeImageFile;
  n?: number;
  size?: string;
  quality?: string;
  outputFormat?: string;
  responseFormat?: IteraComputeResponseFormat;
  extra?: Record<string, unknown>;
}

export interface IteraComputeImageItem {
  b64_json?: string;
  url?: string;
  revised_prompt?: string;
  [key: string]: unknown;
}

export interface IteraComputeImageResponse {
  created?: number;
  data: IteraComputeImageItem[];
  usage?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface IteraComputePriceEstimateRequest {
  model: string;
  prompt: string;
  n?: number;
  size?: string;
  quality?: string;
  [key: string]: unknown;
}

/**
 * Live `POST /v1/images/price-estimate` response (total across all `n` images).
 *
 * - OpenAI GPT-Image 2.6 models return `reservation_cost_usd` (decimal string)
 *   and `reservation_cost_micros` (integer) — conservative balance reservation
 *   for the full request (`n` images).
 * - Gemini image models return `maximum_cost_usd` and `maximum_cost_micros` —
 *   request output-limit maximum for all `n` images.
 * - The OpenAPI schema (`ImagePriceEstimateResponse`) also lists
 *   `estimated_cost_usd` for total request cost.
 */
export interface IteraComputePriceEstimateResponse {
  model?: string;
  currency?: string;
  n?: number;
  reservation_cost_usd?: string | number;
  reservation_cost_micros?: number;
  maximum_cost_usd?: string | number;
  maximum_cost_micros?: number;
  estimated_cost_usd?: number | string;
  billing?: string;
  [key: string]: unknown;
}

export interface IteraComputeModelEntry {
  id: string;
  object?: string;
  created?: number;
  owned_by?: string;
  model_disclosure?: {
    vendor?: string;
    request_contract?: {
      gateway_endpoints?: string[];
      billing_dimensions?: string[];
      mapping_reviewed_at?: string;
    };
    model_parameters?: {
      parameters?: Record<string, unknown>;
    };
  };
  pricing?: Record<string, unknown>;
}
