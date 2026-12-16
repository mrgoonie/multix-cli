/**
 * Explainable recommendations for a task (and optionally a use case) from
 * what multix knows: observed reliability in the run ledger, the user's own
 * ratings, use-case notes and the quoted price for the request. Every factor
 * carries its evidence and sample size; a factor without enough evidence is
 * left out (its weight drops from the coverage) instead of being guessed.
 * Offerings noted "avoid" for the use case are excluded with the reason.
 * A multix server also passes its team and public ratings (`shared`): they
 * become the `shared_rating` factor once enough accounts rated the offering,
 * with the sample size per source (team, public) in the evidence. Without
 * `shared`, or while no offering has enough shared ratings, the weights and
 * scores are exactly those of the local factors.
 * Runtime-neutral: the caller supplies usage rows, reviews and notes.
 */

import type { Offering, QuoteRequest, Review, UseCaseNote } from "./catalog-types.js";
import { compareOfferings, notRankedReasons } from "./price-compare.js";
import { summarizeReviews } from "./reviews.js";
import {
  MIN_SHARED_RATINGS,
  type SharedRating,
  type SharedRatingSummary,
  summarizeShared,
} from "./shared-reviews.js";

/** Minimum operations before reliability counts, and ratings before the average counts. */
export const MIN_OPERATIONS = 5;
export const MIN_RATINGS = 3;

export const WEIGHTS = { reliability: 0.35, rating: 0.25, note: 0.2, price: 0.2 } as const;
/**
 * Weight of the shared (team and public) rating, next to WEIGHTS. When some
 * offering has enough shared ratings to count, every weight is divided by the
 * new total so the weights still sum to 1.
 */
export const SHARED_WEIGHT = 0.25;
type Factor = keyof typeof WEIGHTS | "shared_rating";

export interface FactorView {
  value: number;
  weight: number;
  evidence: string;
  /** shared_rating only: who rated, per source. */
  sample?: SharedRatingSummary;
}

/**
 * What recommend reads of a usage row (usage-aggregate's UsageRow), typed
 * here so the Worker can import recommend without the run ledger's types.
 */
export interface UsageEvidence {
  key: string;
  operations: number;
  completed: number;
  success_rate: number | null;
}

export interface RecommendInput {
  offerings: Offering[];
  request: QuoteRequest;
  use_case?: string;
  usage: UsageEvidence[];
  reviews: Review[];
  notes: UseCaseNote[];
  ready: (provider: string) => boolean;
  /** Only providers the caller has keys for. */
  ready_only?: boolean;
  /** Team and public ratings from a multix server; absent in the CLI. */
  shared?: readonly SharedRating[];
}

export interface Recommendation {
  offering: string;
  provider: string;
  model: string;
  ready: boolean;
  /** Weighted mean of the factors with evidence, 0–1, times coverage. */
  score: number;
  /** Share of the total weight backed by evidence (0–1). */
  coverage: number;
  factors: Partial<Record<Factor, FactorView>>;
  /** Cheapest ranked quote; null when there is none. */
  quote_usd: number | null;
  /** Cheapest priced quote that is not ranked, and why, when there is no ranked one. */
  unranked_quote?: { usd: number; reasons: string[] };
  reasons: string[];
}

export interface RecommendResult {
  task?: string;
  use_case?: string;
  recommendations: Recommendation[];
  excluded: Array<{ offering: string; reason: string }>;
  note: string;
}

const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

export function recommend(input: RecommendInput): RecommendResult {
  const { request, use_case } = input;
  const candidates = input.offerings.filter(
    (o) =>
      (!request.task || o.tasks.includes(request.task)) &&
      (!input.ready_only || input.ready(o.provider)),
  );
  const notesFor = (id: string) =>
    input.notes.filter((n) => n.offering === id && (!use_case || n.use_case === use_case));
  const excluded: RecommendResult["excluded"] = [];
  const kept = candidates.filter((o) => {
    const avoid = use_case ? notesFor(o.id).find((n) => n.verdict === "avoid") : undefined;
    if (avoid) excluded.push({ offering: o.id, reason: `noted "avoid" for ${use_case}` });
    return !avoid;
  });

  // Cheapest ranked quote per offering for this exact request. An unranked
  // quote (estimate, assumption, unstated or open setting) gets no price factor.
  const comparison = compareOfferings(kept, request);
  const quote = new Map<string, number>();
  const unranked = new Map<string, { usd: number; reasons: string[] }>();
  for (const r of comparison.rows) {
    if (r.total_usd === null) continue;
    if (r.price_rank === undefined) {
      const prev = unranked.get(r.offering);
      if (prev === undefined || r.total_usd < prev.usd) {
        unranked.set(r.offering, { usd: r.total_usd, reasons: notRankedReasons(r) });
      }
      continue;
    }
    const prev = quote.get(r.offering);
    if (prev === undefined || r.total_usd < prev) quote.set(r.offering, r.total_usd);
  }
  const prices = [...quote.values()];
  const [lo, hi] = [Math.min(...prices), Math.max(...prices)];
  const usage = new Map(input.usage.map((u) => [u.key, u]));
  // Shared samples per offering; the factor (and the weight rescale) applies only
  // once some offering has enough accounts, so otherwise scores equal the CLI's.
  const shared = input.shared;
  const sharedSample = new Map(
    shared
      ? kept.map((o) => [
          o.id,
          summarizeShared(
            shared.filter((r) => r.offering === o.id && (!use_case || r.use_case === use_case)),
          ),
        ])
      : [],
  );
  const sharedCounts = (s: SharedRatingSummary): s is SharedRatingSummary & { average: number } =>
    s.average !== null && s.accounts >= MIN_SHARED_RATINGS;
  const sharedActive = [...sharedSample.values()].some(sharedCounts);
  const total = 1 + (sharedActive ? SHARED_WEIGHT : 0);
  const weight = (raw: number) => raw / total;

  const recommendations = kept.map((o): Recommendation => {
    const factors: Recommendation["factors"] = {};
    const reasons: string[] = [];
    const u = usage.get(o.id);
    if (u && u.operations >= MIN_OPERATIONS && u.success_rate !== null) {
      factors.reliability = {
        value: u.success_rate,
        weight: weight(WEIGHTS.reliability),
        evidence: `${u.completed}/${u.operations} operations completed through multix`,
      };
    } else reasons.push(`reliability: ${u?.operations ?? 0} operations (needs ${MIN_OPERATIONS})`);

    const own = input.reviews.filter(
      (r) => r.offering === o.id && (!use_case || r.use_case === use_case),
    );
    const summary = summarizeReviews(own);
    if (summary.average !== null && summary.rated >= MIN_RATINGS) {
      factors.rating = {
        value: (summary.average - 1) / 4,
        weight: weight(WEIGHTS.rating),
        evidence: `average ${summary.average}/5 from ${summary.rated} ratings (${summary.verified} tied to a run)`,
      };
    } else reasons.push(`rating: ${summary.rated} ratings (needs ${MIN_RATINGS})`);

    const sample = sharedSample.get(o.id);
    if (sample) {
      if (sharedCounts(sample)) {
        const { team, public: pub } = sample.by_source;
        factors.shared_rating = {
          value: (sample.average - 1) / 4,
          weight: weight(SHARED_WEIGHT),
          evidence: `average ${sample.average}/5 from ${sample.accounts} accounts (team ${team.accounts}, public ${pub.accounts}; ${sample.verified} tied to a job on this server)`,
          sample,
        };
      } else {
        reasons.push(`shared rating: ${sample.accounts} accounts (needs ${MIN_SHARED_RATINGS})`);
      }
    }

    const notes = notesFor(o.id);
    if (notes.length) {
      const value =
        notes.reduce(
          (s, n) => s + (n.verdict === "recommended" ? 1 : n.verdict === "mixed" ? 0.5 : 0),
          0,
        ) / notes.length;
      factors.note = {
        value,
        weight: weight(WEIGHTS.note),
        evidence: notes.map((n) => `${n.verdict} for ${n.use_case}`).join("; "),
      };
    }

    const q = quote.get(o.id);
    if (q !== undefined) {
      factors.price = {
        value: hi === lo ? 1 : 1 - (q - lo) / (hi - lo),
        weight: weight(WEIGHTS.price),
        evidence: `quoted $${q} for this request (range $${lo}–$${hi})`,
      };
    } else {
      const u = unranked.get(o.id);
      reasons.push(
        u
          ? `price: quote not ranked: ${u.reasons.join("; ")}`
          : "price: no comparable quote for this request",
      );
    }

    const used = Object.values(factors);
    const coverage = used.reduce((s, f) => s + f.weight, 0);
    const mean = coverage ? used.reduce((s, f) => s + f.value * f.weight, 0) / coverage : 0;
    const ready = input.ready(o.provider);
    if (!ready) reasons.push("provider key not set");
    return {
      offering: o.id,
      provider: o.provider,
      model: o.model,
      ready,
      score: round(mean * coverage),
      coverage: round(coverage),
      factors,
      quote_usd: q ?? null,
      ...(q === undefined && unranked.has(o.id) ? { unranked_quote: unranked.get(o.id) } : {}),
      reasons,
    };
  });

  recommendations.sort(
    (a, b) =>
      b.score - a.score ||
      b.coverage - a.coverage ||
      Number(b.ready) - Number(a.ready) ||
      a.offering.localeCompare(b.offering),
  );
  return {
    ...(request.task ? { task: request.task } : {}),
    ...(use_case ? { use_case } : {}),
    recommendations,
    excluded,
    note: "Scores combine only the evidence shown per factor; coverage is how much of the weight had evidence. Price compares this exact request only.",
  };
}
