/**
 * Team and public ratings: one rating per account in the summary, the
 * minimum sample before `recommend` uses them, the source breakdown, and
 * that leaving them out keeps the local weights and scores unchanged.
 */

import { describe, expect, it } from "vitest";
import { buildOfferings } from "../../../src/catalog/catalog-build.js";
import {
  type RecommendInput,
  SHARED_WEIGHT,
  WEIGHTS,
  recommend,
} from "../../../src/catalog/recommend.js";
import {
  MIN_SHARED_RATINGS,
  type SharedRating,
  offeringRef,
  parseSharedScope,
  summarizeShared,
} from "../../../src/catalog/shared-reviews.js";
import { ValidationError } from "../../../src/core/errors.js";

const AT = new Date("2026-10-28T12:00:00Z");
const offerings = buildOfferings(AT);
const SEEDANCE = "fal:bytedance/seedance-2.5/text-to-video";

function rating(author: string, score: number, extra: Partial<SharedRating> = {}): SharedRating {
  return {
    offering: SEEDANCE,
    score,
    scope: "team",
    verified: false,
    author,
    updated_at: "2026-10-01T00:00:00Z",
    ...extra,
  };
}

const base = (extra: Partial<RecommendInput> = {}): RecommendInput => ({
  offerings,
  request: {
    task: "video",
    resolution: "720p",
    duration_s: 10,
    audio: true,
    aspect_ratio: "16:9",
    at: AT,
  },
  usage: [],
  reviews: [],
  notes: [],
  ready: () => true,
  ...extra,
});

describe("summarizeShared", () => {
  it("counts one rating per account, its latest, and splits team from public", () => {
    const summary = summarizeShared([
      rating("a", 1, { updated_at: "2026-09-01T00:00:00Z" }),
      rating("a", 5, { updated_at: "2026-10-02T00:00:00Z", use_case: "ads" }),
      rating("b", 3, { scope: "public", verified: true }),
    ]);
    expect(summary).toEqual({
      accounts: 2,
      average: 4,
      verified: 1,
      by_source: { team: { accounts: 1, average: 5 }, public: { accounts: 1, average: 3 } },
    });
  });

  it("has no average without ratings", () => {
    expect(summarizeShared([]).average).toBeNull();
  });
});

describe("shared_rating in recommend", () => {
  it("leaves the local weights and scores unchanged without shared ratings", () => {
    const result = recommend(base());
    for (const r of result.recommendations) {
      expect(r.factors.shared_rating).toBeUndefined();
      if (r.factors.price) expect(r.factors.price.weight).toBe(WEIGHTS.price);
    }
  });

  it("scores exactly like the CLI while no offering has enough shared ratings", () => {
    const local = recommend(base()).recommendations;
    const few = Array.from({ length: MIN_SHARED_RATINGS - 1 }, (_, i) => rating(`u${i}`, 5));
    for (const shared of [[], few]) {
      const rows = recommend(base({ shared })).recommendations;
      expect(rows.map((r) => [r.offering, r.score, r.coverage])).toEqual(
        local.map((r) => [r.offering, r.score, r.coverage]),
      );
      for (const r of rows) {
        expect(r.factors.shared_rating).toBeUndefined();
        if (r.factors.price) expect(r.factors.price.weight).toBe(WEIGHTS.price);
      }
    }
  });

  it("needs ratings from MIN_SHARED_RATINGS accounts and says how many it has", () => {
    const few = Array.from({ length: MIN_SHARED_RATINGS - 1 }, (_, i) => rating(`u${i}`, 5));
    const row = recommend(base({ shared: few })).recommendations.find(
      (r) => r.offering === SEEDANCE,
    );
    expect(row?.factors.shared_rating).toBeUndefined();
    expect(row?.reasons).toContain(
      `shared rating: ${MIN_SHARED_RATINGS - 1} accounts (needs ${MIN_SHARED_RATINGS})`,
    );
  });

  it("does not let one account reach the sample by rating several use cases", () => {
    const one = Array.from({ length: MIN_SHARED_RATINGS }, (_, i) =>
      rating("same", 5, { use_case: `case-${i}` }),
    );
    const row = recommend(base({ shared: one })).recommendations.find(
      (r) => r.offering === SEEDANCE,
    );
    expect(row?.factors.shared_rating).toBeUndefined();
  });

  it("scores the shared rating with its sample per source and rebalanced weights", () => {
    const shared = [
      rating("a", 5),
      rating("b", 4),
      rating("c", 4, { scope: "public", verified: true }),
      rating("d", 3, { scope: "public" }),
      rating("e", 4, { scope: "public" }),
    ];
    const row = recommend(base({ shared })).recommendations.find((r) => r.offering === SEEDANCE);
    const factor = row?.factors.shared_rating;
    expect(factor?.value).toBeCloseTo((4 - 1) / 4, 5);
    expect(factor?.weight).toBeCloseTo(SHARED_WEIGHT / (1 + SHARED_WEIGHT), 5);
    expect(factor?.evidence).toBe(
      "average 4/5 from 5 accounts (team 2, public 3; 1 tied to a job on this server)",
    );
    expect(factor?.sample?.by_source.public.accounts).toBe(3);
    if (row?.factors.price) {
      expect(row.factors.price.weight).toBeCloseTo(WEIGHTS.price / (1 + SHARED_WEIGHT), 5);
    }
    expect(row?.coverage).toBeLessThanOrEqual(1);
  });

  it("filters shared ratings by use case", () => {
    const shared = Array.from({ length: MIN_SHARED_RATINGS }, (_, i) =>
      rating(`u${i}`, 5, { use_case: "anime" }),
    );
    const row = recommend(base({ shared, use_case: "product-ugc" })).recommendations.find(
      (r) => r.offering === SEEDANCE,
    );
    expect(row?.factors.shared_rating).toBeUndefined();
  });
});

describe("scopes and offering references", () => {
  it("defaults to team and refuses local scopes", () => {
    expect(parseSharedScope(undefined)).toBe("team");
    expect(parseSharedScope("PUBLIC")).toBe("public");
    expect(() => parseSharedScope("private")).toThrow(ValidationError);
  });

  it("resolves a model id one provider offers and refuses an unknown provider", () => {
    expect(offeringRef(offerings, SEEDANCE)).toBe(SEEDANCE);
    expect(() => offeringRef(offerings, "nope:model")).toThrow("Unknown provider nope");
  });
});
