/**
 * Atlas Cloud image and video prices (runtime-neutral: the caller passes
 * fetch, caching lives in the CLI layer).
 *
 * Priced from Atlas's public price list (GET /pricing/models, the data behind
 * https://www.atlascloud.ai/pricing/models), not from GET /models: its
 * `price.actual.base_price` matches the cheapest configuration at best
 * (Seedance v1 Pro Fast lists 0.009 while 720p and 1080p cost $0.018 and
 * $0.0432 per second). Each `price_rows` entry prices one configuration
 * (`quote_defaults`) per image, per second of video or per request. Atlas
 * marks most models `requires_runtime_quote`: it quotes the final price at
 * submit time, so those estimates are never a proven cap.
 */

import type { CostEstimate, UnitRange } from "../../budget/cost-estimate.js";
import type { DiscoveredModel, ListedPriceRow } from "../../capabilities/capability-types.js";
import type { CatalogRead, FetchFn } from "../../capabilities/model-discovery.js";
import { ATLAS_PRICE_MAX_AGE_MS, ATLAS_PRICING_URL, listedPriceOf } from "./pricing.js";

export type AtlasMediaKind = "image" | "video";

/** The cached image or video price list a caller passes in to price a run. */
export interface AtlasMediaPriceSnapshot {
  fetched_at: string;
  error?: string;
  models: DiscoveredModel[];
}

const TIMEOUT_MS = 20_000;
const REFRESH_HINT = "run the command again once api.atlascloud.ai is reachable";

/** Every image (or video) model Atlas lists a price for. */
export async function readAtlasMediaPrices(
  fetchFn: FetchFn,
  kind: AtlasMediaKind,
): Promise<CatalogRead> {
  const res = await fetchFn(ATLAS_PRICING_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(ATLAS_PRICING_URL).host}`);
  const data = ((await res.json()) as { data?: unknown }).data;
  if (!Array.isArray(data)) throw new Error("Atlas Cloud price list has no data list");
  const models: DiscoveredModel[] = [];
  for (const entry of data as Array<Record<string, unknown>>) {
    if (!entry || typeof entry !== "object") continue;
    const type = entry.type ?? entry.media_type;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (type !== kind || !id) continue;
    const price = listedPriceOf(entry);
    if (!price) continue;
    models.push({
      provider: "atlas",
      model: id,
      task: kind === "image" ? "image" : "video",
      price,
    });
  }
  return { url: ATLAS_PRICING_URL, models };
}

type Charge = "image" | "second" | "request";

/** What one price row is charged on, from its billing unit. */
function chargeOf(unit: string | undefined): Charge | undefined {
  const u = (unit ?? "")
    .toLowerCase()
    .replace(/\(estimated\)/, "")
    .trim();
  if (u === "/pic" || u === "/image") return "image";
  if (u === "/s") return "second";
  if (u === "/video" || u === "/request" || u === "/generation") return "request";
  return undefined;
}

/** Settings that pick a price row (the others are amounts or do not change the price). */
const TIER_SETTINGS = ["resolution", "quality", "size"] as const;

export interface AtlasMediaEstimateInput {
  command: string;
  kind: AtlasMediaKind;
  model: string;
  /** What the run sets: --resolution, --size, --duration, --num-images. */
  resolution?: string;
  size?: string;
  duration?: string;
  numImages?: string;
  prices?: AtlasMediaPriceSnapshot;
  at?: Date;
}

function unknown(model: string, at: Date, reason: string, detail: string): CostEstimate {
  return {
    status: "unknown",
    reason,
    detail,
    currency: "USD",
    provider: "atlas",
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

const same = (a: unknown, b: unknown) =>
  String(a).toLowerCase().replace(/\*/g, "x") === String(b).toLowerCase().replace(/\*/g, "x");
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** Price one Atlas image or video run from the cached price list. */
export function estimateAtlasMediaCost(input: AtlasMediaEstimateInput): CostEstimate {
  const at = input.at ?? new Date();
  const { model, command } = input;
  if (!model) return unknown(model, at, "missing_input", `Cannot price ${command} without a model`);
  const prices = input.prices;
  if (!prices) {
    return unknown(
      model,
      at,
      "no_price",
      `The Atlas Cloud ${input.kind} price list could not be read (the multix CLI reads it; ${REFRESH_HINT})`,
    );
  }
  const fetched = Date.parse(prices.fetched_at);
  if (Number.isNaN(fetched) || at.getTime() - fetched > ATLAS_PRICE_MAX_AGE_MS) {
    return unknown(
      model,
      at,
      "stale",
      `The cached Atlas Cloud price list (fetched ${prices.fetched_at}) is too old to price a run`,
    );
  }
  const price = prices.models.find((m) => m.model === model)?.price;
  const rows = (price?.rows ?? []).filter(
    (r): r is ListedPriceRow => typeof r?.usd === "number" && Number.isFinite(r.usd),
  );
  if (!price || rows.length === 0) {
    return unknown(
      model,
      at,
      "no_price",
      `The Atlas Cloud price list (fetched ${prices.fetched_at}) lists no ${input.kind} price for ${model}`,
    );
  }
  const set: Record<string, string | undefined> = {
    resolution: input.resolution,
    size: input.size,
  };
  const matching = rows.filter((r) =>
    TIER_SETTINGS.every((k) => {
      const want = set[k as string];
      const has = r.settings?.[k];
      return want === undefined || has === undefined || same(has, want);
    }),
  );
  if (matching.length === 0) {
    return unknown(
      model,
      at,
      "no_price",
      `Atlas lists no price for ${model} with ${Object.entries(set)
        .filter((e) => e[1] !== undefined)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}; listed: ${rows.map((r) => r.label ?? r.id).join(", ")}`,
    );
  }
  const charges = new Set(matching.map((r) => chargeOf(r.unit)));
  const charge = [...charges][0];
  if (charges.size !== 1 || charge === undefined) {
    return unknown(
      model,
      at,
      "unsupported",
      `Atlas bills ${model} ${[...new Set(matching.map((r) => r.unit ?? "?"))].join(" / ")}, which multix does not price before a run`,
    );
  }
  const assumptions: string[] = [];
  if (prices.error) {
    assumptions.push(
      `Atlas's price list could not be refreshed (${prices.error}); priced from the copy fetched ${prices.fetched_at}.`,
    );
  }
  let units: UnitRange;
  let durationAssumed = false;
  if (charge === "image") {
    const n = input.numImages === undefined ? 1 : Number(input.numImages);
    if (!Number.isInteger(n) || n < 1) {
      return unknown(model, at, "missing_input", "--num-images must be a positive integer");
    }
    units = { low: n, expected: n, high: n };
  } else if (charge === "second") {
    const defaults = [...new Set(matching.map((r) => r.settings?.duration))]
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)
      .sort((a, b) => a - b);
    if (input.duration !== undefined) {
      const seconds = Number(input.duration);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        return unknown(
          model,
          at,
          "missing_input",
          "--duration must be a positive number of seconds",
        );
      }
      units = { low: seconds, expected: seconds, high: seconds };
    } else if (defaults.length === 1) {
      const seconds = defaults[0] as number;
      assumptions.push(`No --duration set: priced at Atlas's quoted default of ${seconds} s.`);
      units = { low: seconds, expected: seconds, high: seconds };
    } else if (defaults.length > 1) {
      // The rows quote different default lengths: the run's length is not known up front.
      durationAssumed = true;
      const low = defaults[0] as number;
      const high = defaults.at(-1) as number;
      assumptions.push(
        `No --duration set and Atlas quotes defaults of ${defaults.join(", ")} s: priced from ${low} to ${high} s, not a cap. Pass --duration for a proven price.`,
      );
      units = { low, expected: high, high };
    } else {
      return unknown(model, at, "missing_input", `Cannot price ${model} without --duration`);
    }
  } else units = { low: 1, expected: 1, high: 1 };
  const usd = matching.map((r) => r.usd);
  const low = Math.min(...usd);
  const high = Math.max(...usd);
  const base =
    price.default_usd !== undefined && usd.includes(price.default_usd) ? price.default_usd : high;
  if (low !== high) {
    assumptions.push(
      `Listed prices: ${matching.map((r) => `${r.label ?? r.id} $${r.usd}${r.unit ?? ""}`).join("; ")}.`,
    );
  }
  const estimatedRow = matching.some((r) => /estimated/i.test(r.unit ?? ""));
  if (price.quoted_at_run || estimatedRow) {
    assumptions.push(
      "Atlas quotes the final price at submit time from the full request; this is its listed price, not a cap.",
    );
  }
  assumptions.push("Atlas does not charge failed tasks.");
  const proven = low === high && !price.quoted_at_run && !estimatedRow && !durationAssumed;
  return {
    status: "estimated",
    currency: "USD",
    provider: "atlas",
    model,
    low_usd: round(low * units.low),
    expected_usd: round(base * units.expected),
    high_usd: round(high * units.high),
    upper_bound: proven ? "proven" : "estimated",
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    units: {
      [charge === "image"
        ? "output_images"
        : charge === "second"
          ? "output_video_seconds"
          : "requests"]: units,
    },
    rate: {
      id: `atlas/${model}`,
      tier: "api",
      components: [],
      label: "Atlas Cloud list price",
      last_checked: prices.fetched_at,
      source: price.source,
    },
    assumptions,
    at: at.toISOString(),
  };
}
