/**
 * Pre-flight cost estimation for `iteracompute image` and `iteracompute edit`
 * (runtime-neutral, no network, no disk).
 *
 * The CLI pre-flight fetches a live quote from `POST /v1/images/price-estimate`
 * and passes the snapshot in here. Without a live quote (e.g. missing key,
 * `--dry-run`, or a caller that did not fetch one), this returns "unknown",
 * never $0.
 *
 * Contract for `n > 1` (verified against https://iteracompute.com/docs and
 * live `POST https://api.iteracompute.com/v1/images/price-estimate` on
 * 2026-12-16): the returned amount (`reservation_cost_usd` / `_micros` for
 * OpenAI GPT-Image 2.6, `maximum_cost_usd` / `_micros` for Gemini, or
 * `estimated_cost_usd` in OpenAPI) is the TOTAL for all `n` images in the
 * request, not per-image (e.g. `n=1` -> $1.9743, `n=2` -> $3.9486, `n=3` ->
 * $5.9229 on `openai/gpt-image-2.6-sunburst`; `n=1` -> $0.25368, `n=2` ->
 * $0.50736 on `gemini/gemini-nano-banana-2.1`). When the response echoes `n`,
 * we verify `res.n === count` and fail closed to "unknown" on any mismatch so
 * `--max-cost` can never under-count a multi-image request.
 */

import type { CostEstimate } from "../../budget/cost-estimate.js";
import { ITERACOMPUTE_OPENAPI_LINK, ITERACOMPUTE_PROVIDER } from "./models.js";
import type { IteraComputeImageOperation, IteraComputePriceEstimateResponse } from "./types.js";

/** Live quote read from `POST /v1/images/price-estimate` before running. */
export interface IteraComputePriceEstimateSnapshot {
  fetched_at: string;
  source: string;
  operation: IteraComputeImageOperation;
  response?: IteraComputePriceEstimateResponse;
  error?: string;
}

export interface IteraComputeEstimateInput {
  operation: IteraComputeImageOperation;
  model: string;
  options: Record<string, unknown>;
  quote?: IteraComputePriceEstimateSnapshot;
  at?: Date;
}

export interface ParsedPriceEstimateAmount {
  usd: number;
  kind: "reservation" | "maximum" | "estimated";
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

function str(o: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = o[n];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

function parseNonNegativeUsd(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}

function parseMicrosToUsd(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return undefined;
  return raw / 1_000_000;
}

/**
 * Extract the total request USD quote from a `POST /v1/images/price-estimate`
 * response across OpenAI (`reservation_cost_*`), Gemini (`maximum_cost_*`),
 * and OpenAPI (`estimated_cost_usd`) shapes.
 */
export function extractEstimateTotalUsd(
  res: IteraComputePriceEstimateResponse | undefined,
): ParsedPriceEstimateAmount | undefined {
  if (!res) return undefined;
  const reservation =
    parseNonNegativeUsd(res.reservation_cost_usd) ?? parseMicrosToUsd(res.reservation_cost_micros);
  if (reservation !== undefined) return { usd: reservation, kind: "reservation" };

  const maximum =
    parseNonNegativeUsd(res.maximum_cost_usd) ?? parseMicrosToUsd(res.maximum_cost_micros);
  if (maximum !== undefined) return { usd: maximum, kind: "maximum" };

  const estimated = parseNonNegativeUsd(res.estimated_cost_usd);
  if (estimated !== undefined) return { usd: estimated, kind: "estimated" };

  return undefined;
}

function unknownEstimate(model: string, at: Date, reason: string, detail: string): CostEstimate {
  return {
    status: "unknown",
    reason,
    detail,
    currency: "USD",
    provider: ITERACOMPUTE_PROVIDER,
    model,
    low_usd: null,
    expected_usd: null,
    high_usd: null,
    upper_bound: "none",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: {},
    assumptions: [],
    at: at.toISOString(),
  };
}

/** Price an `iteracompute image|edit` run from a live `/v1/images/price-estimate` snapshot. */
export function estimateIteraComputeCost(input: IteraComputeEstimateInput): CostEstimate {
  const at = input.at ?? new Date();
  const model = input.model.trim();
  if (!model) {
    return unknownEstimate(
      model,
      at,
      "missing_input",
      "Cannot price iteracompute without a model id",
    );
  }

  const countRaw = str(input.options, "count", "n");
  const count = countRaw === undefined ? 1 : Number(countRaw);
  if (!Number.isInteger(count) || count <= 0) {
    return unknownEstimate(model, at, "missing_input", "--count must be a positive integer");
  }

  const quote = input.quote;
  if (!quote) {
    return unknownEstimate(
      model,
      at,
      "no_price",
      `IteraCompute prices image requests via POST /v1/images/price-estimate (requires ITERACOMPUTE_API_KEY); run \`multix iteracompute ${input.operation === "edit" ? "edit" : "image"} ... --estimate\` or \`multix iteracompute estimate -m ${model}\``,
    );
  }
  if (quote.error) {
    return unknownEstimate(
      model,
      at,
      "no_price",
      `IteraCompute price-estimate failed: ${quote.error}`,
    );
  }

  const res = quote.response;
  const currency = (res?.currency ?? "USD").toUpperCase();
  if (currency !== "USD") {
    return unknownEstimate(
      model,
      at,
      "no_price",
      `IteraCompute price-estimate returned unsupported currency "${res?.currency ?? ""}"`,
    );
  }

  // Guard against silent under-counting when the response echoes a different `n`.
  if (res?.n !== undefined && res.n !== count) {
    return unknownEstimate(
      model,
      at,
      "no_price",
      `IteraCompute price-estimate returned n=${String(res.n)} for requested --count ${count}`,
    );
  }

  const parsed = extractEstimateTotalUsd(res);
  if (!parsed) {
    return unknownEstimate(
      model,
      at,
      "no_price",
      "IteraCompute price-estimate returned no valid USD amount (reservation_cost_usd, maximum_cost_usd, or estimated_cost_usd)",
    );
  }

  const rounded = round(parsed.usd);
  // The quote endpoint takes no source images or mask, so for an edit it omits
  // the input-image tokens some models bill. It is a floor, not a ceiling: fail
  // closed so --max-cost never accepts an edit on it.
  if (input.operation === "edit") {
    return unknownEstimate(
      model,
      at,
      "no_price",
      `IteraCompute price-estimate covers image output only ($${rounded} for n=${count}); it does not price input or mask image tokens, so an edit costs at least that and has no known ceiling`,
    );
  }
  const kindLabel =
    parsed.kind === "reservation"
      ? "total balance reservation across all requested images"
      : parsed.kind === "maximum"
        ? "total request maximum across all requested images"
        : "total request estimate across all requested images";
  const assumptions = [
    `Quoted live via POST /v1/images/price-estimate (${kindLabel}, n=${count}) at ${quote.fetched_at}.`,
    "Pre-flight quote before execution; actual settlement uses supplier text/image tokens. Pass --cost-policy estimate to enforce --max-cost against this quote.",
  ];

  return {
    status: "estimated",
    currency: "USD",
    provider: ITERACOMPUTE_PROVIDER,
    model: res?.model?.trim() || model,
    low_usd: rounded,
    expected_usd: rounded,
    high_usd: rounded,
    upper_bound: "estimated",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: {
      output_images: { low: count, expected: count, high: count },
    },
    rate: {
      id: `iteracompute/${model}`,
      tier: "api",
      components: [],
      label: "IteraCompute live price estimate",
      last_checked: quote.fetched_at,
      source: quote.source || ITERACOMPUTE_OPENAPI_LINK,
    },
    assumptions,
    at: at.toISOString(),
  };
}
