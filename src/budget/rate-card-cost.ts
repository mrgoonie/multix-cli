/**
 * Pre-flight prices of pass-through runs (`fal run`, `atlas run`,
 * `wavespeed run`) from the shipped rate cards, for the models `multix route`
 * can choose between (runtime-neutral, no network). The request body is read
 * with the provider's own field names and defaults, so a run is priced for the
 * configuration it will really use:
 *
 * - a per-second or per-run list price gives a proven ceiling;
 * - a token price (Seedance on fal) follows the provider's formula with its
 *   published frame sizes, so it is an estimate, never a cap;
 * - a provider that settles the final amount itself (Atlas Cloud) is always an
 *   estimate;
 * - anything the cards do not state (an automatic length, another aspect
 *   ratio, detailed textures) is unknown, never $0.
 */

import type { OfferingConfig, RateCard } from "../catalog/catalog-types.js";
import { ATLAS_TRIPO_RATE_CARDS, RATE_CARDS, frameSize } from "../catalog/rate-cards.js";
import type { CostEstimate, UnitRange } from "./cost-estimate.js";
import { type PriceMeter, priceOf, resolveRate } from "./pricing-catalog.js";

type Body = Record<string, unknown>;
type Read =
  | { ok: true; config: OfferingConfig; seconds?: number; aspect?: string }
  | { ok: false; reason: "missing_input" | "unsupported" | "unknown_duration"; detail: string };

const refuse = (
  reason: "missing_input" | "unsupported" | "unknown_duration",
  detail: string,
): Read => ({ ok: false, reason, detail });

/** Whole seconds inside the bounds, from the number or string form the providers use. */
function seconds(value: unknown, min: number, max: number): number | undefined {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}

function seedance(body: Body, provider: string): Read {
  const auto = body.duration === undefined || body.duration === "auto" || body.duration === -1;
  if (auto) {
    return refuse("unknown_duration", "the model picks the length; set duration (4 to 30 seconds)");
  }
  const s = seconds(body.duration, 4, 30);
  if (s === undefined) return refuse("unsupported", "duration must be 4 to 30 whole seconds");
  const resolution = body.resolution ?? (provider === "fal" ? "720p" : undefined);
  if (typeof resolution !== "string") {
    return refuse("missing_input", "set resolution: the price depends on it");
  }
  const aspect = provider === "fal" ? body.aspect_ratio : body.ratio;
  return {
    ok: true,
    config: {
      resolution,
      ...(body.generate_audio === false ? { audio: false } : { audio: true }),
    },
    seconds: s,
    ...(typeof aspect === "string" ? { aspect } : {}),
  };
}

function klingV3(body: Body, provider: string): Read {
  if (body.multi_prompt !== undefined || body.multi_shot === true) {
    return refuse("unsupported", "multi-shot requests are not priced");
  }
  if (Array.isArray(body.elements) && body.elements.length > 0) {
    return refuse("unsupported", "elements can add voice control, which has its own price");
  }
  const s = seconds(body.duration ?? 5, 3, 15);
  if (s === undefined) return refuse("unsupported", "duration must be 3 to 15 whole seconds");
  const audio = provider === "fal" ? body.generate_audio : body.sound;
  return { ok: true, config: { audio: audio !== false }, seconds: s };
}

/** Only the standard configuration has a card: textured, standard quality, triangles. */
function tripo(body: Body): Read {
  const standard =
    (body.texture ?? true) === true &&
    (body.texture_quality ?? "standard") === "standard" &&
    (body.geometry_quality ?? "standard") === "standard" &&
    (body.quad ?? false) === false &&
    (body.generate_parts ?? false) === false &&
    (body.smart_low_poly ?? false) === false;
  return standard
    ? { ok: true, config: {} }
    : refuse(
        "unsupported",
        "only standard textures and geometry without quads, parts or low-poly are priced",
      );
}

const READERS: ReadonlyArray<{ family: RegExp; read: (body: Body, provider: string) => Read }> = [
  { family: /^seedance-2\.5$/, read: seedance },
  { family: /^kling-v3-/, read: klingV3 },
  { family: /^tripo-h3\.1$/, read: tripo },
];

export const RATE_CARD_RUN_COMMANDS = ["fal run", "atlas run", "wavespeed run"] as const;

function cardsFor(
  command: string,
  model: string | undefined,
  cards: readonly RateCard[],
): RateCard[] {
  const provider = command.split(" ")[0];
  if (!model || !(RATE_CARD_RUN_COMMANDS as readonly string[]).includes(command)) return [];
  return cards.filter(
    (c) =>
      c.provider === provider &&
      c.models.includes(model) &&
      READERS.some((r) => r.family.test(c.family)),
  );
}

const SHIPPED_CARDS: readonly RateCard[] = [...RATE_CARDS, ...ATLAS_TRIPO_RATE_CARDS];

/** Whether `<command> <model>` is priced from the rate cards. */
export function isRateCardRun(command: string, model: string | undefined): boolean {
  return cardsFor(command, model, SHIPPED_CARDS).length > 0;
}

export interface RateCardRunInput {
  command: string;
  model: string;
  /** The parsed `--input` body, or undefined when it could not be read. */
  input?: Body;
  /** Rate cards to price from (tests); defaults to the shipped cards. */
  cards?: readonly RateCard[];
  at?: Date;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** Price one pass-through run. Never $0 without a price. */
export function estimateRateCardRun(req: RateCardRunInput): CostEstimate {
  const at = req.at ?? new Date();
  const provider = req.command.split(" ")[0] ?? "";
  const base = {
    currency: "USD" as const,
    provider,
    model: req.model,
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    at: at.toISOString(),
  };
  const unknown = (reason: string, detail: string): CostEstimate => ({
    ...base,
    status: "unknown",
    reason,
    detail,
    low_usd: null,
    expected_usd: null,
    high_usd: null,
    upper_bound: "none",
    units: {},
    assumptions: [],
  });
  const cards = cardsFor(req.command, req.model, req.cards ?? SHIPPED_CARDS);
  const reader = READERS.find((r) => cards.some((c) => r.family.test(c.family)));
  if (!reader) return unknown("unsupported", `No rate card prices ${req.command} ${req.model}`);
  if (!req.input) {
    return unknown(
      "missing_input",
      `Cannot price ${req.command} ${req.model} without a readable --input`,
    );
  }
  const read = reader.read(req.input, provider);
  if (!read.ok) return unknown(read.reason, `${req.model}: ${read.detail}`);
  const card = cards.find(
    (c) =>
      c.config.variant === undefined &&
      (["resolution", "audio"] as const).every(
        (k) =>
          c.config[k] === undefined ||
          (c.config_independent ?? []).includes(k) ||
          read.config[k] === undefined ||
          c.config[k] === read.config[k],
      ),
  );
  if (!card) {
    return unknown(
      "no_price",
      `No price on file for ${req.model} at ${JSON.stringify(read.config)}`,
    );
  }
  const lookup = resolveRate(provider, req.model, at, [card]);
  if (!lookup.ok) return unknown(lookup.reason, lookup.detail);

  const units: Partial<Record<PriceMeter, UnitRange>> = {};
  const assumptions: string[] = [];
  let total = 0;
  let tokenPriced = false;
  for (const c of lookup.rate.components) {
    let n: number | undefined;
    if (c.meter === "requests") n = 1;
    else if (c.meter === "output_video_seconds") n = read.seconds;
    else if (c.meter === "video_tokens") {
      tokenPriced = true;
      const size =
        read.aspect && read.config.resolution
          ? frameSize(read.config.resolution, read.aspect)
          : undefined;
      if (!size) {
        return unknown(
          "missing_input",
          `The frame size of ${read.config.resolution} at ${read.aspect ?? "an automatic aspect ratio"} is not on file, so the billed tokens are not known; 16:9 is priced`,
        );
      }
      if (read.seconds !== undefined && card.token_fps) {
        n = Math.round((size[0] * size[1] * read.seconds * card.token_fps) / 1024);
      }
    }
    if (n === undefined) return unknown("no_price", `No usable ${c.meter} price for ${req.model}`);
    units[c.meter] = { low: n, expected: n, high: n };
    total += priceOf([c], c.meter, n) ?? 0;
  }
  if (tokenPriced) {
    assumptions.push(
      "Priced from the provider's token formula and published frame size; the charge uses the tokens the run used.",
    );
  }
  if (card.basis === "estimated") {
    assumptions.push(
      "The provider settles the final amount itself; this is its listed price, not a cap.",
    );
  }
  const usd = round(total);
  return {
    ...base,
    status: "estimated",
    low_usd: usd,
    expected_usd: usd,
    high_usd: usd,
    upper_bound: card.basis === "list" && !tokenPriced ? "proven" : "estimated",
    units,
    rate: {
      id: card.id,
      tier: card.tier,
      components: lookup.rate.components,
      label: card.basis === "estimated" ? "provider list price (estimate)" : "list price",
      last_checked: card.last_checked,
      source: card.source,
      ...(card.notes ? { notes: card.notes } : {}),
    },
    assumptions,
  };
}
