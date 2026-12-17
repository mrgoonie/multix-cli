/**
 * Build IteraCompute image generation, edit and price-estimate payloads.
 * Runtime-neutral: no node:* imports.
 */

import { ValidationError } from "../../core/errors.js";
import type { IteraComputeResponseFormat } from "./models.js";
import type {
  IteraComputeImageEditInput,
  IteraComputeImageGenerationRequest,
  IteraComputePriceEstimateRequest,
} from "./types.js";

type Body = Record<string, unknown>;

const FORBIDDEN_PATH_PARTS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Fields that affect pricing and have dedicated flags. Setting them through
 * `--param` would charge for a run other than the one priced in pre-flight.
 */
const PRICED_FIELDS = new Set([
  "model",
  "prompt",
  "n",
  "size",
  "quality",
  "area",
  "aspect_ratio",
  "operation",
]);

function setPath(body: Body, key: string, value: unknown): void {
  const parts = key
    .split(".")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) throw new ValidationError(`Invalid --param key "${key}"`);
  for (const part of parts) {
    if (FORBIDDEN_PATH_PARTS.has(part)) {
      throw new ValidationError(`Disallowed --param key segment "${part}"`);
    }
  }
  let node = body;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      node[part] = Object.create(null) as Body;
    }
    node = node[part] as Body;
  }
  node[parts[parts.length - 1] as string] = value;
}

/** Parse `key=value` pairs; values that parse as JSON (numbers, booleans, arrays) keep that type. */
export function parseParams(pairs: readonly string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at <= 0) throw new ValidationError(`--param needs key=value, got "${pair}"`);
    const key = pair.slice(0, at).trim();
    if (!key) throw new ValidationError(`--param needs key=value, got "${pair}"`);
    const raw = pair.slice(at + 1);
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // Plain string.
    }
    out[key] = value;
  }
  return out;
}

function assertPositiveInt(value: number | undefined, flag: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
    throw new ValidationError(`${flag} must be a positive integer`);
  }
}

export interface BuildGenerationBodyOptions {
  model: string;
  prompt: string;
  count?: number;
  size?: string;
  quality?: string;
  aspectRatio?: string;
  area?: string;
  outputFormat?: string;
  responseFormat?: IteraComputeResponseFormat;
  background?: string;
  seed?: number;
  extra?: Record<string, unknown>;
}

export function buildImageGenerationBody(
  opts: BuildGenerationBodyOptions,
): IteraComputeImageGenerationRequest {
  const model = opts.model.trim();
  if (!model) throw new ValidationError("An IteraCompute model id is required");
  const prompt = opts.prompt.trim();
  if (!prompt) throw new ValidationError("A prompt is required");
  assertPositiveInt(opts.count, "--count");
  if (opts.seed !== undefined && !Number.isInteger(opts.seed)) {
    throw new ValidationError("--seed must be an integer");
  }

  const body: IteraComputeImageGenerationRequest = { model, prompt: opts.prompt };
  if (opts.count !== undefined) body.n = opts.count;
  if (opts.size?.trim()) body.size = opts.size.trim();
  if (opts.quality?.trim()) body.quality = opts.quality.trim();
  if (opts.aspectRatio?.trim()) body.aspect_ratio = opts.aspectRatio.trim();
  if (opts.area?.trim()) body.area = opts.area.trim().toUpperCase();
  if (opts.outputFormat?.trim()) body.output_format = opts.outputFormat.trim();
  if (opts.responseFormat) body.response_format = opts.responseFormat;
  if (opts.background?.trim()) body.background = opts.background.trim();
  if (opts.seed !== undefined) body.seed = opts.seed;

  for (const [key, value] of Object.entries(opts.extra ?? {})) {
    if (PRICED_FIELDS.has(key)) {
      throw new ValidationError(
        `--param ${key} is priced; use the matching flag (--model, --count, --size, --quality, --area) instead`,
      );
    }
    setPath(body, key, value);
  }
  return body;
}

export function buildImageEditForm(opts: IteraComputeImageEditInput): FormData {
  const model = opts.model.trim();
  if (!model) throw new ValidationError("An IteraCompute model id is required");
  if (!opts.prompt.trim()) throw new ValidationError("A prompt is required");
  if (opts.images.length === 0) {
    throw new ValidationError("At least one --image is required for iteracompute edit");
  }
  assertPositiveInt(opts.n, "--count");

  const form = new FormData();
  form.append("model", model);
  form.append("prompt", opts.prompt);
  for (const img of opts.images) {
    form.append("image", img.blob, img.filename);
  }
  if (opts.mask) {
    form.append("mask", opts.mask.blob, opts.mask.filename);
  }
  if (opts.n !== undefined) form.append("n", String(opts.n));
  if (opts.size?.trim()) form.append("size", opts.size.trim());
  if (opts.quality?.trim()) form.append("quality", opts.quality.trim());
  if (opts.outputFormat?.trim()) form.append("output_format", opts.outputFormat.trim());
  if (opts.responseFormat) form.append("response_format", opts.responseFormat);

  for (const [key, value] of Object.entries(opts.extra ?? {})) {
    if (PRICED_FIELDS.has(key)) {
      throw new ValidationError(
        `--param ${key} is priced; use the matching flag (--model, --count, --size, --quality) instead`,
      );
    }
    if (FORBIDDEN_PATH_PARTS.has(key) || key.includes(".")) {
      throw new ValidationError(`--param "${key}" is not a valid multipart form field name`);
    }
    form.append(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  return form;
}

export interface BuildPriceEstimateOptions {
  model: string;
  prompt?: string;
  count?: number;
  size?: string;
  quality?: string;
  area?: string;
  aspectRatio?: string;
  extra?: Record<string, unknown>;
}

const DEFAULT_ESTIMATE_PROMPT = "estimate";

/**
 * Build the JSON body for `POST /v1/images/price-estimate`.
 *
 * The live endpoint requires `prompt` and rejects an `operation` key with
 * `400 invalid_image_request`; when the caller does not supply a prompt (e.g.
 * standalone `multix iteracompute estimate`), a short placeholder is sent.
 */
export function buildPriceEstimateBody(
  opts: BuildPriceEstimateOptions,
): IteraComputePriceEstimateRequest {
  const model = opts.model.trim();
  if (!model) throw new ValidationError("An IteraCompute model id is required");
  assertPositiveInt(opts.count, "--count");

  const prompt = opts.prompt?.trim() || DEFAULT_ESTIMATE_PROMPT;
  const body: IteraComputePriceEstimateRequest = { model, prompt };
  if (opts.count !== undefined) body.n = opts.count;
  if (opts.size?.trim()) body.size = opts.size.trim();
  if (opts.quality?.trim()) body.quality = opts.quality.trim();
  if (opts.area?.trim()) body.area = opts.area.trim().toUpperCase();
  if (opts.aspectRatio?.trim()) body.aspect_ratio = opts.aspectRatio.trim();

  for (const [key, value] of Object.entries(opts.extra ?? {})) {
    if (PRICED_FIELDS.has(key)) {
      throw new ValidationError(
        `--param ${key} is priced; use the matching flag (--model, --prompt, --count, --size, --quality, --area) instead`,
      );
    }
    setPath(body, key, value);
  }
  return body;
}
