import { describe, expect, it } from "vitest";
import {
  type RouteAttempt,
  committedUsd,
  fallbackEnabled,
  judgeAttempt,
  nextStep,
} from "../../../src/routing/route-gate.js";
import { planRoutes } from "../../../src/routing/route-plan.js";
import type { RouteProvider } from "../../../src/routing/route-types.js";

const { plan } = planRoutes({
  request: { task: "3d", model: "tripo-h3.1", prompt: "a mug" },
  approved: ["fal", "wavespeed", "atlas"],
  ready: () => true,
  at: new Date("2026-12-23T00:00:00Z"),
});
const LIMITS = { max_cost_usd: 1, max_attempts: 3 };

type Receipt = NonNullable<RouteAttempt["receipt"]>;
const REFUSED: Receipt = {
  operation_id: "op",
  role: "charge",
  status: "settled",
  actual_usd: 0,
  actual_source: "refused",
};

function attempt(extra: Partial<RouteAttempt> = {}, n = 1): RouteAttempt {
  const offering = plan.order[n - 1] as string;
  return {
    attempt: n,
    offering,
    provider: offering.split(":")[0] as RouteProvider,
    model: offering.split(":")[1] as string,
    state: "failed",
    error: { code: "PROVIDER_REJECTED", http_status: 422 },
    receipt: REFUSED,
    ...extra,
  };
}

describe("fallback gate", () => {
  it("starts with the first route of the plan", () => {
    expect(nextStep(plan, [], LIMITS)).toEqual({
      run: true,
      offering: plan.order[0],
      attempt: 1,
      remaining_usd: 1,
    });
  });

  it("tries the next route after a documented refusal or when nothing was sent", () => {
    const refused = nextStep(plan, [attempt()], LIMITS);
    expect(refused).toMatchObject({ run: true, offering: plan.order[1], remaining_usd: 1 });
    const unsent = attempt({
      error: { code: "INVALID_KEY" },
      receipt: { ...REFUSED, actual_source: "no_request" },
    });
    expect(nextStep(plan, [unsent], LIMITS)).toMatchObject({ run: true, offering: plan.order[1] });
  });

  it.each<[string, Partial<RouteAttempt>]>([
    ["a timeout", { error: { code: "TIMEOUT" }, receipt: { ...REFUSED, status: "uncertain" } }],
    [
      "a poll that failed after the job was accepted",
      {
        error: { code: "PROVIDER_ERROR", http_status: 502 },
        receipt: { operation_id: "op", role: "charge", status: "uncertain" },
        provider_ids: ["req_1"],
      },
    ],
    [
      "an accepted job that ended as failed",
      {
        error: { code: "JOB_FAILED" },
        receipt: { operation_id: "op", role: "charge", status: "uncertain" },
      },
    ],
    ["no receipt", { receipt: undefined }],
    [
      "a failure of unknown cost",
      { receipt: { operation_id: "op", role: "charge", status: "unknown" } },
    ],
  ])("stops after %s and commits an unknown amount", (_name, extra) => {
    const failed = attempt(extra);
    expect(judgeAttempt(failed)).toMatchObject({ charge: "unresolved", committed_usd: null });
    expect(nextStep(plan, [failed], LIMITS).run).toBe(false);
    expect(committedUsd([failed])).toBeNull();
  });

  it("treats a failed run that only read as unsubmitted, whatever stopped it", () => {
    const read = { operation_id: "op", role: "observation", status: "unknown" } as const;
    for (const code of ["PROVIDER_UNAVAILABLE", "NETWORK_ERROR", "TIMEOUT", "INVALID_KEY"]) {
      const failed = attempt({ error: { code }, receipt: read });
      expect(judgeAttempt(failed)).toMatchObject({ charge: "none", committed_usd: 0 });
      expect(nextStep(plan, [failed], LIMITS), code).toMatchObject({
        run: true,
        offering: plan.order[1],
        remaining_usd: 1,
      });
      // The same failure with a request that can bill on record stays in doubt.
      const sent = attempt({ error: { code }, receipt: { ...read, role: "charge" } });
      expect(nextStep(plan, [sent], LIMITS).run, code).toBe(false);
    }
    // Nothing was bought, but another provider would refuse the same input.
    const input = attempt({ error: { code: "INVALID_INPUT" }, receipt: read });
    expect(judgeAttempt(input)).toMatchObject({ charge: "none", may_fall_back: false });
    // Reads of a run that is still going, or that carry a charge, prove nothing.
    expect(judgeAttempt(attempt({ state: "running", receipt: read })).charge).toBe("unresolved");
    const billed = { ...read, status: "settled" as const, actual_usd: 0.2 };
    expect(judgeAttempt(attempt({ receipt: billed }))).toMatchObject({ committed_usd: 0.2 });
  });

  it("stops after a charged failure and counts it toward the cap", () => {
    const charged = attempt({
      receipt: { ...REFUSED, actual_usd: 0.3, actual_source: "provider_reported" },
    });
    expect(judgeAttempt(charged)).toMatchObject({
      charge: "known",
      committed_usd: 0.3,
      may_fall_back: false,
    });
    expect(nextStep(plan, [charged], LIMITS).run).toBe(false);
    expect(committedUsd([charged, attempt({}, 2)])).toBe(0.3);
  });

  it("stops while a run is going, after a success and after a refusal that is not technical", () => {
    for (const extra of [
      { state: "running" as const },
      { state: "succeeded" as const },
      { error: { code: "CONTENT_BLOCKED", http_status: 422 } },
      { error: { code: "CANCELLED", http_status: 422 } },
      { error: { code: "BUDGET_EXCEEDED", http_status: 422 } },
    ]) {
      expect(nextStep(plan, [attempt(extra)], LIMITS).run).toBe(false);
    }
  });

  it("needs a status that the provider documents as final", () => {
    for (const http_status of [409, 418, undefined]) {
      const error = { code: "PROVIDER_REJECTED", ...(http_status ? { http_status } : {}) };
      const step = nextStep(plan, [attempt({ error })], LIMITS);
      expect(step).toMatchObject({ run: false, reason: expect.stringContaining("final answer") });
    }
  });

  it("bounds the attempts and never repeats a route", () => {
    const rejected = { error: { code: "NOT_FOUND", http_status: 404 } };
    const two = [attempt({}, 1), attempt(rejected, 2)];
    expect(nextStep(plan, two, { ...LIMITS, max_attempts: 2 })).toMatchObject({
      run: false,
      reason: "The limit of 2 attempts is reached.",
    });
    // The last route has only an estimated price, which a strict cap does not accept.
    expect(nextStep(plan, two, LIMITS)).toMatchObject({ run: false });
    expect(nextStep({ ...plan, cost_policy: "estimate" }, two, LIMITS)).toMatchObject({
      run: true,
      offering: plan.order[2],
    });
  });

  it("does not start a route that no longer fits the cap", () => {
    expect(nextStep(plan, [attempt()], { max_cost_usd: 0.1, max_attempts: 3 })).toMatchObject({
      run: false,
      reason: "No other approved route fits the remaining budget.",
    });
  });

  it("is off unless the switch is exactly true", () => {
    expect([undefined, "", "1", "yes", "false"].some(fallbackEnabled)).toBe(false);
    expect(fallbackEnabled(" True ")).toBe(true);
  });
});
