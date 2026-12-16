/**
 * Lyria is billed per song: $0.04 for a lyria-3-clip-preview clip and $0.08
 * for a lyria-3.5 song. The estimate is a proven flat price that --max-cost
 * can enforce, and the receipt computes the actual cost from the request
 * count the command records. The retired `gemini music-live` (Lyria
 * RealTime, shut down 2026-12-15) is never priced: estimating it throws
 * the command's own CONFIG_ERROR. Pure functions, no network.
 */

import { describe, expect, it } from "vitest";
import { checkBudget, estimateCommand, pricedCommands } from "../../../src/budget/command-cost.js";
import { buildCostReceipt } from "../../../src/budget/cost-receipt.js";
import { BudgetError, ConfigError } from "../../../src/core/errors.js";
import { MUSIC_LIVE_RETIRED_MESSAGE } from "../../../src/providers/gemini/music-live-retired.js";

const AT = new Date("2026-10-31T12:00:00Z");

describe("gemini generate-music cost", () => {
  it("prices the default clip model and the full-song model per request", () => {
    expect(pricedCommands()).toContain("gemini generate-music");
    expect(estimateCommand("gemini generate-music", {}, { at: AT })).toMatchObject({
      status: "estimated",
      upper_bound: "proven",
      low_usd: 0.04,
      high_usd: 0.04,
      units: { requests: { low: 1, expected: 1, high: 1 } },
    });
    const song = estimateCommand("gemini generate-music", { model: "lyria-3.5" }, { at: AT });
    expect(song).toMatchObject({ status: "estimated", low_usd: 0.08, high_usd: 0.08 });
    expect(song.rate?.id).toBe("gemini/lyria-3.5@paid-standard");
  });

  it("enforces --max-cost against the per-song price", () => {
    const e = estimateCommand("gemini generate-music", { model: "lyria-3.5" }, { at: AT });
    expect(() => checkBudget(e, 0.05, "strict")).toThrow(BudgetError);
    expect(() => checkBudget(e, 0.08, "strict")).not.toThrow();
  });

  it("computes the actual cost from the recorded request", () => {
    const receipt = buildCostReceipt({
      operation_id: "op",
      outcome: "ok",
      provider: "gemini",
      model: "lyria-3.5",
      calls: [{ method: "POST", status: 200 }],
      usage: { metrics: { "request.count": 1 } },
      estimate: estimateCommand("gemini generate-music", { model: "lyria-3.5" }, { at: AT }),
      at: AT,
    });
    expect(receipt).toMatchObject({ status: "computed", actual_usd: 0.08, variance_usd: 0 });
  });

  it("prices lyria-4 at $0.10 per song or edit turn, with budget and receipt", () => {
    const AT4 = new Date("2026-12-16T12:00:00Z");
    const e = estimateCommand("gemini generate-music", { model: "lyria-4" }, { at: AT4 });
    expect(e).toMatchObject({ status: "estimated", upper_bound: "proven", high_usd: 0.1 });
    expect(e.rate?.id).toBe("gemini/lyria-4@paid-standard");
    expect(() => checkBudget(e, 0.08, "strict")).toThrow(BudgetError);
    expect(() => checkBudget(e, 0.1, "strict")).not.toThrow();
    const receipt = buildCostReceipt({
      operation_id: "op4",
      outcome: "ok",
      provider: "gemini",
      model: "lyria-4",
      calls: [
        { method: "POST", status: 200 },
        { method: "GET", status: 200 },
      ],
      usage: { metrics: { "request.count": 1 } },
      estimate: e,
      at: AT4,
    });
    expect(receipt).toMatchObject({ status: "computed", actual_usd: 0.1, variance_usd: 0 });
  });

  it("never prices the retired music-live command: it refuses as the command does", () => {
    expect(pricedCommands()).not.toContain("gemini music-live");
    for (const options of [{}, { "--estimate": true }, { "max-cost": 1 }]) {
      expect(() => estimateCommand("gemini music-live", options, { at: AT })).toThrow(ConfigError);
      expect(() => estimateCommand("gemini music-live", options, { at: AT })).toThrow(
        MUSIC_LIVE_RETIRED_MESSAGE,
      );
    }
  });
});
