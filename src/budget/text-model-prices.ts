/**
 * Prices of the text and embedding models the media library may use to
 * describe files, and the arithmetic that bounds one request before it is sent
 * (runtime-neutral). They are kept apart from the media price list: a CLI run
 * reports one total of input tokens that can mix text, image, audio and video,
 * which these prices cannot settle.
 *
 * A model that is not here has no known price, and nothing is sent to it.
 */

import {
  type PriceComponent,
  type PriceEntry,
  type PriceMeter,
  type ResolvedRate,
  priceOf,
  resolveRate,
} from "./pricing-catalog.js";

const GEMINI = "https://ai.google.dev/gemini-api/docs/pricing";
const OPENAI = "https://developers.openai.com/api/docs/pricing";
const LAST_CHECKED = "2026-12-23";
/** Gemini 3.6 and 3.8 Flash leave their introductory price. */
const FLASH_PRICE_CHANGE = "2027-01-01T00:00:00Z";

const perM = (meter: PriceMeter, usd: number): PriceComponent => ({ meter, usd, per: 1_000_000 });
const gemini = (input: number, output: number): PriceComponent[] => [
  perM("input_text_tokens", input),
  perM("input_image_tokens", input),
  perM("output_text_tokens", output),
];

function entry(
  provider: string,
  models: string[],
  source: string,
  windows: PriceEntry["windows"],
): PriceEntry {
  return {
    id: `${provider}/${models[0]}@standard`,
    provider,
    models,
    tier: "paid-standard",
    currency: "USD",
    region: "global",
    windows,
    last_checked: LAST_CHECKED,
    source,
    verified: true,
  };
}

export const TEXT_MODEL_PRICES: PriceEntry[] = [
  entry("gemini", ["gemini-3.5-flash-lite"], GEMINI, [{ components: gemini(0.3, 2.5) }]),
  entry("gemini", ["gemini-3.1-flash-lite"], GEMINI, [{ components: gemini(0.25, 1.5) }]),
  entry("gemini", ["gemini-3.6-flash", "gemini-3.8-flash"], GEMINI, [
    { until: FLASH_PRICE_CHANGE, label: "promotion", components: gemini(0.75, 3.75) },
    { from: FLASH_PRICE_CHANGE, components: gemini(1.5, 7.5) },
  ]),
  entry("gemini", ["gemini-embedding-2"], GEMINI, [
    { components: [perM("input_text_tokens", 0.2), perM("input_image_tokens", 0.45)] },
  ]),
  entry("openai", ["gpt-6-luna"], OPENAI, [
    { components: [perM("input_text_tokens", 0.1), perM("output_text_tokens", 0.5)] },
  ]),
  entry("openai", ["text-embedding-3-small"], OPENAI, [
    { components: [perM("input_text_tokens", 0.02)] },
  ]),
  entry("openai", ["text-embedding-3-large"], OPENAI, [
    { components: [perM("input_text_tokens", 0.13)] },
  ]),
];

export type TokenUnits = Partial<
  Record<"input_text_tokens" | "input_image_tokens" | "output_text_tokens", number>
>;

export type TokenPrice =
  | { ok: true; expectedUsd: number; highestUsd: number; rate: ResolvedRate }
  | { ok: false; detail: string };

function cost(components: PriceComponent[], units: TokenUnits): number | undefined {
  let total = 0;
  for (const [meter, count] of Object.entries(units)) {
    if (!count) continue;
    const usd = priceOf(components, meter as PriceMeter, count);
    if (usd === undefined) return undefined;
    total += usd;
  }
  return total;
}

/**
 * What a request is expected to cost and the most it can: `highest` are units
 * it cannot exceed, priced at the highest rate in force within a day of `at`.
 */
export function tokenPrice(
  provider: string,
  model: string,
  expected: TokenUnits,
  highest: TokenUnits,
  at: Date,
): TokenPrice {
  const lookup = resolveRate(provider, model, at, TEXT_MODEL_PRICES);
  if (!lookup.ok) return { ok: false, detail: lookup.detail };
  const { rate } = lookup;
  const expectedUsd = cost(rate.components, expected);
  const highestUsd = cost(rate.upper_components, highest);
  if (expectedUsd === undefined || highestUsd === undefined) {
    return { ok: false, detail: `Price ${rate.id} does not cover what would be sent` };
  }
  return { ok: true, expectedUsd: Math.min(expectedUsd, highestUsd), highestUsd, rate };
}

/** What the counted tokens cost; null when a price is missing. */
export function tokenCost(
  provider: string,
  model: string,
  units: TokenUnits,
  at: Date,
): number | null {
  const lookup = resolveRate(provider, model, at, TEXT_MODEL_PRICES);
  return lookup.ok ? (cost(lookup.rate.components, units) ?? null) : null;
}

/** Room for the tokens that mark turns and parts of a message. */
const MESSAGE_TOKENS = 64;
const encoder = new TextEncoder();

/** No tokenizer makes more tokens than there are UTF-8 bytes. */
export const mostTokensOf = (text: string): number =>
  encoder.encode(text).byteLength + MESSAGE_TOKENS;

/** About three bytes a token, which fits English and Vietnamese. */
export const likelyTokensOf = (text: string): number =>
  Math.ceil(encoder.encode(text).byteLength / 3);
