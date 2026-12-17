import { describe, expect, it } from "vitest";
import { checkBudget, estimateCommand } from "../../../../src/budget/command-cost.js";
import {
  estimateIteraComputeCost,
  extractEstimateTotalUsd,
} from "../../../../src/providers/iteracompute/cost.js";

const at = new Date("2026-12-16T00:00:00Z");

describe("IteraCompute cost estimation", () => {
  it("converts a live OpenAI reservation_cost_usd quote (n > 1 total) into an estimated upper bound", () => {
    // Live POST /v1/images/price-estimate scales reservation_cost_usd linearly with n
    // (e.g. n=1 -> "1.9743", n=3 -> "5.9229" total across all 3 images).
    const est = estimateIteraComputeCost({
      operation: "generation",
      model: "openai/gpt-image-2.6-sunburst",
      options: { count: 3, size: "1024x1024", quality: "low" },
      quote: {
        fetched_at: "2026-12-16T00:00:00Z",
        source: "https://api.iteracompute.com/v1/images/price-estimate",
        operation: "generation",
        response: {
          model: "openai/gpt-image-2.6-sunburst",
          currency: "USD",
          n: 3,
          reservation_cost_micros: 5922900,
          reservation_cost_usd: "5.9229",
        },
      },
      at,
    });

    expect(est.status).toBe("estimated");
    expect(est.upper_bound).toBe("estimated");
    expect(est.low_usd).toBe(5.9229);
    expect(est.expected_usd).toBe(5.9229);
    expect(est.high_usd).toBe(5.9229);
    expect(est.units.output_images).toEqual({ low: 3, expected: 3, high: 3 });
    expect(est.rate?.source).toBe("https://api.iteracompute.com/v1/images/price-estimate");
    // --max-cost enforces the full n=3 total (refuses $4.00, allows $6.00)
    expect(() => checkBudget(est, 4.0, "estimate")).toThrow();
    expect(() => checkBudget(est, 6.0, "estimate")).not.toThrow();
  });

  it("supports Gemini maximum_cost_usd / micros and OpenAPI estimated_cost_usd for n > 1", () => {
    const geminiEst = estimateIteraComputeCost({
      operation: "generation",
      model: "gemini/gemini-nano-banana-2.1",
      options: { count: 2 },
      quote: {
        fetched_at: "2026-12-16T00:00:00Z",
        source: "https://api.iteracompute.com/v1/images/price-estimate",
        operation: "generation",
        response: {
          model: "gemini/gemini-nano-banana-2.1",
          currency: "USD",
          n: 2,
          maximum_cost_micros: 507360,
          maximum_cost_usd: "0.50736",
        },
      },
      at,
    });
    expect(geminiEst.status).toBe("estimated");
    expect(geminiEst.high_usd).toBe(0.50736);
    expect(geminiEst.units.output_images?.expected).toBe(2);

    expect(extractEstimateTotalUsd({ reservation_cost_micros: 1_974_300 })).toEqual({
      usd: 1.9743,
      kind: "reservation",
    });
    expect(extractEstimateTotalUsd({ maximum_cost_micros: 253_680 })).toEqual({
      usd: 0.25368,
      kind: "maximum",
    });
    expect(extractEstimateTotalUsd({ estimated_cost_usd: 0.084 })).toEqual({
      usd: 0.084,
      kind: "estimated",
    });
  });

  it("fails closed to unknown when echoed response.n disagrees with requested --count", () => {
    const mismatched = estimateIteraComputeCost({
      operation: "generation",
      model: "openai/gpt-image-2.6-sunburst",
      options: { count: 3 },
      quote: {
        fetched_at: "2026-12-16T00:00:00Z",
        source: "https://api.iteracompute.com/v1/images/price-estimate",
        operation: "generation",
        response: {
          model: "openai/gpt-image-2.6-sunburst",
          currency: "USD",
          n: 1,
          reservation_cost_usd: "1.9743",
        },
      },
      at,
    });
    expect(mismatched.status).toBe("unknown");
    expect(mismatched.detail).toContain("n=1");
    expect(mismatched.detail).toContain("--count 3");
    expect(() => checkBudget(mismatched, 10, "estimate")).toThrow();
  });

  it("treats an edit quote as a floor, so --max-cost refuses the edit", () => {
    const edit = estimateIteraComputeCost({
      operation: "edit",
      model: "openai/gpt-image-2.6-sunburst",
      options: { count: "2" },
      quote: {
        fetched_at: "2026-12-16T00:00:00Z",
        source: "https://api.iteracompute.com/v1/images/price-estimate",
        operation: "edit",
        response: { reservation_cost_usd: "3.9486", n: 2, currency: "USD" },
      },
      at,
    });
    expect(edit.status).toBe("unknown");
    expect(edit.reason).toBe("no_price");
    expect(edit.high_usd).toBeNull();
    expect(edit.detail).toContain("$3.9486");
    expect(edit.detail).toContain("input or mask image tokens");
    expect(() => checkBudget(edit, 100, "estimate")).toThrow(/unknown/);
  });

  it("returns unknown (never $0) when quote is absent, errored, non-USD or invalid", () => {
    const noQuote = estimateIteraComputeCost({
      operation: "generation",
      model: "openai/gpt-image-2.6-sunburst",
      options: {},
      at,
    });
    expect(noQuote.status).toBe("unknown");
    expect(noQuote.high_usd).toBeNull();

    const errored = estimateIteraComputeCost({
      operation: "edit",
      model: "openai/gpt-image-2.6-sunburst",
      options: {},
      quote: {
        fetched_at: "2026-12-16T00:00:00Z",
        source: "https://api.iteracompute.com/v1/images/price-estimate",
        operation: "edit",
        error: "HTTP 401",
      },
      at,
    });
    expect(errored.status).toBe("unknown");
    expect(errored.detail).toContain("HTTP 401");

    const badCurrency = estimateIteraComputeCost({
      operation: "generation",
      model: "openai/gpt-image-2.6-sunburst",
      options: {},
      quote: {
        fetched_at: "2026-12-16T00:00:00Z",
        source: "https://api.iteracompute.com/v1/images/price-estimate",
        operation: "generation",
        response: { estimated_cost_usd: 0.05, currency: "EUR" },
      },
      at,
    });
    expect(badCurrency.status).toBe("unknown");
  });

  it("wires estimateCommand and checkBudget for iteracompute image, edit and free commands", () => {
    const free = estimateCommand("iteracompute estimate", {}, { at });
    expect(free).toMatchObject({ status: "estimated", high_usd: 0, upper_bound: "proven" });

    const liveEst = estimateCommand(
      "iteracompute image",
      { model: "openai/gpt-image-2.6-sunburst", count: 2 },
      {
        at,
        iteracomputeQuote: {
          fetched_at: "2026-12-16T00:00:00Z",
          source: "https://api.iteracompute.com/v1/images/price-estimate",
          operation: "generation",
          response: {
            model: "openai/gpt-image-2.6-sunburst",
            n: 2,
            reservation_cost_usd: "3.9486",
            currency: "USD",
          },
        },
      },
    );
    expect(liveEst.status).toBe("estimated");
    expect(liveEst.high_usd).toBe(3.9486);

    // strict policy requires a proven upper bound; estimate policy enforces the live quote ceiling
    expect(() => checkBudget(liveEst, 5.0, "strict")).toThrow();
    expect(() => checkBudget(liveEst, 5.0, "estimate")).not.toThrow();
    expect(() => checkBudget(liveEst, 2.0, "estimate")).toThrow();

    // Without a live quote, --max-cost fails closed
    const unknown = estimateCommand(
      "iteracompute edit",
      { model: "openai/gpt-image-2.6-sunburst" },
      { at },
    );
    expect(unknown.status).toBe("unknown");
    expect(() => checkBudget(unknown, 1, "estimate")).toThrow();
  });
});
