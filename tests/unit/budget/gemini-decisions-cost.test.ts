import { afterEach, describe, expect, it, vi } from "vitest";
import { costReceiptFor, formatEstimate } from "../../../src/agent/cost-preflight.js";
import { installFetchTelemetry, settleTelemetry } from "../../../src/agent/fetch-telemetry.js";
import { run, summarizeUsage } from "../../../src/agent/run-state.js";
import {
  checkBudget,
  estimateCommand,
  isFreeCommand,
  pricedCommands,
} from "../../../src/budget/command-cost.js";
import { buildCostReceipt } from "../../../src/budget/cost-receipt.js";
import { BudgetError } from "../../../src/core/errors.js";
import { DEFAULT_DECISION_MODEL, decide } from "../../../src/providers/gemini/decisions.js";

const at = new Date("2026-12-27T00:00:00Z");
const ceiling = 0.0262144;

describe("Decisions spend guard", () => {
  it.each([
    ["gemini decide", {}, 1],
    ["gemini decide", { "--model": "gemini-decision-1" }, 1],
    ["video judge", { adaptive: false }, 1],
    ["video judge", { "--adaptive": true }, 2],
    ["video defects", { adaptive: false }, 2],
  ] as const)("caps %s %j at %i shared-input pass(es)", (command, options, count) => {
    expect(pricedCommands()).toContain(command);
    const estimate = estimateCommand(command, options, { at });
    const cap = count * ceiling;
    expect(estimate).toMatchObject({
      provider: "gemini",
      status: "estimated",
      high_usd: cap,
      expected_usd: null,
      upper_bound: "proven",
      units: { requests: { high: count } },
      rate: { components: [{ meter: "input_tokens", usd: 0.1, per: 1_000_000 }] },
    });
    expect(formatEstimate(estimate)).toContain(`$${cap}`);
    expect(() => checkBudget(estimate, cap, "strict")).not.toThrow();
    expect(() => checkBudget(estimate, cap - 0.0000001, "strict")).toThrow(`$${cap}`);
    expect(() => checkBudget(estimate, 0, "estimate")).toThrow(BudgetError);
  });

  it("never uses unrelated, unknown or stale rates as a ceiling", () => {
    for (const estimate of [
      estimateCommand("gemini decide", { model: "lyria-4" }, { at }),
      estimateCommand("gemini decide", { model: "unknown" }, { at }),
      estimateCommand("video judge", {}, { at: new Date("2028-01-01") }),
    ]) {
      expect(estimate.status).toBe("unknown");
      expect(() => checkBudget(estimate, 20, "estimate")).toThrow(BudgetError);
    }
  });

  it("prices work on saved footage at zero", () => {
    for (const command of ["video rank", "video salvage", "video qa-history", "video qa-save"]) {
      expect(isFreeCommand(command)).toBe(true);
      const estimate = estimateCommand(command, {}, { at });
      expect(estimate).toMatchObject({ high_usd: 0, upper_bound: "proven" });
      expect(() => checkBudget(estimate, 0, "strict")).not.toThrow();
    }
  });

  it("prices measured tokens across all media and preserves sub-microdollar precision", () => {
    for (const model of ["gemini-decision-1", "gemini-decision-2"]) {
      const receipt = buildCostReceipt({
        operation_id: "test",
        provider: "gemini",
        model,
        outcome: "ok",
        at,
        usage: { tokens: { input: 123, output: 0 } },
        calls: [{ method: "POST", status: 200 }],
        estimate: estimateCommand("gemini decide", { model }, { at }),
      });
      expect(receipt).toMatchObject({
        status: "computed",
        actual_usd: 0.0000123,
        actual_source: "computed_from_usage",
        provider_reported: { cost_usd: null },
        variance_usd: null,
      });
      expect(receipt.measured).toEqual({ input_tokens: 123 });
    }
  });
});

describe("Decisions telemetry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.assign(run, {
      group: "",
      command: "",
      calls: [],
      postUsage: [],
      getUsage: new Map(),
      generation: undefined,
      requestModel: undefined,
      requestsStarted: 0,
    });
  });

  it("counts two passes but never recharges usage echoed by a saved report", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    try {
      run.group = "gemini";
      run.command = "video judge";
      vi.stubGlobal("fetch", async (url: string) =>
        url.startsWith("https://library.test")
          ? Response.json({ usage: { input_tokens: 4000, cost_usd: 0.4 } })
          : Response.json({
              answers: { visible: { type: "noul", noul: 1, confidence: 1 } },
              usage: { total_input_tokens: 2000, total_output_tokens: 0, total_tokens: 2000 },
            }),
      );
      installFetchTelemetry(() => {
        throw new Error("Unexpected dry run");
      });
      const receipt = () =>
        costReceiptFor({
          failed: false,
          notSent: false,
          model: DEFAULT_DECISION_MODEL,
          usage: summarizeUsage(),
        });
      const save = async () =>
        (await fetch("https://library.test/save", { method: "POST" })).json();
      await save();
      expect(receipt()).toMatchObject({ actual_source: "no_request", actual_usd: 0 });
      for (let i = 0; i < 2; i++) {
        await decide({
          apiKey: "test-key",
          input: [{ type: "text", text: "Candidate" }],
          questions: { visible: { type: "noul", instructions: "In frame?" } },
        });
      }
      await save();
      await settleTelemetry();
      expect(run.calls).toHaveLength(4);
      expect(summarizeUsage()?.tokens).toEqual({ input: 4000, output: 0, total: 4000 });
      expect(receipt()).toMatchObject({ actual_usd: 0.0004, status: "computed" });
    } finally {
      vi.useRealTimers();
    }
  });
});
