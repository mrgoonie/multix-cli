/** Steps that choose among the provider routes their manifest approves. */

import { describe, expect, it } from "vitest";
import type { JobRunSummary } from "../src/jobs/job-protocol.js";
import { PRICE, URI, graphSetup, local, states } from "./workflow-setup.js";

const FAL = "fal:tripo3d/h3.1/text-to-3d";
const WAVE = "wavespeed:tripo3d/h3.1/text-to-3d";
/** High ends of the prices of the two routes. */
const PRICES = { fal: 0.2, wave: 0.24 };
const FALLBACK = { MULTIX_ROUTE_FALLBACK: "true" };

/** A 3D model from an approved provider, and a step that waits for it. */
const manifest = (route: object = {}) => ({
  version: 2,
  steps: [
    {
      id: "model",
      route: {
        task: "3d",
        model: "tripo-h3.1",
        providers: ["fal", "wavespeed"],
        policy: "price",
        ...route,
      },
      options: { prompt: "a clay mug" },
    },
    local("after", { needs: ["model"] }),
  ],
});
const refusal = (id: string) => ({
  status: "failed" as const,
  files: [],
  errorCode: "PROVIDER_REJECTED",
  httpStatus: 422,
  cost: {
    operation_id: id,
    role: "charge",
    status: "settled",
    actual_usd: 0,
    actual_source: "refused",
  } as JobRunSummary["cost"],
});
// biome-ignore lint/suspicious/noExplicitAny: a run view is untyped in tests
type View = any;

async function started(route: object, terms: object = { max_cost_usd: 1 }) {
  const w = graphSetup(FALLBACK);
  await w.ready(manifest(route), terms);
  const run: View = await w.manager().start(URI);
  return { ...w, run, read: async (): Promise<View> => w.manager().status(run.run_id) };
}

describe("steps with a route", () => {
  it("names the route a plan would take, and takes that one", async () => {
    const w = graphSetup();
    await w.ready(manifest(), { max_cost_usd: 1 });
    const plan: View = await w.manager().plan(URI);
    expect(plan).toMatchObject({ ok: true });
    expect(plan.steps[0]).toMatchObject({
      provider: "fal",
      route: { providers: ["fal", "wavespeed"], max_attempts: 1 },
      expected_outputs: ["model"],
    });
    expect(w.backend.submitted).toEqual([]);
    const run: View = await w.manager().start(URI);
    expect(run.steps[0]).toMatchObject({ provider: "fal", status: "running" });
  });

  it("tries the next approved route after a refusal that bought nothing, within the same cap", async () => {
    const w = await started({ fallback: true });
    const first = w.run.steps[0].job_id;
    w.backend.end(first, refusal(first));
    const again = await w.read();
    const second = again.steps[0].job_id;
    expect(second).not.toBe(first);
    expect(again.steps[0]).toMatchObject({ provider: "wavespeed", status: "running", attempt: 2 });
    w.backend.end(second);
    await w.read();
    w.backend.endAll();
    const done = await w.read();
    expect(done.status).toBe("succeeded");
    expect(done.steps[0].routes).toMatchObject([
      { offering: FAL, job_id: first },
      { offering: WAVE, job_id: second },
    ]);
    expect(w.backend.submitted).toHaveLength(3);
    expect(w.heldUsd()).toEqual({ planned: 0, running: 0 });
  });

  it("counts a second try at its price, and forgets what the refused one left", async () => {
    const w = await started({ fallback: true });
    const first = w.run.steps[0].job_id;
    w.backend.end(first, { ...refusal(first), error: "refused" });
    const again = await w.read();
    expect(again.steps[0]).toMatchObject({
      status: "running",
      estimate_usd: PRICES.wave,
      charge: null,
      actual_usd: null,
    });
    expect(again.steps[0]).not.toHaveProperty("error");
    expect(again.spent_usd).toBe(PRICES.wave);
  });

  it("holds the next routes of steps that start together to the cap", async () => {
    const w = graphSetup(FALLBACK);
    const [model] = manifest({ fallback: true }).steps;
    const steps = [model, { ...model, id: "other" }];
    await w.ready(
      { version: 2, steps, on_failure: "continue" },
      { max_cost_usd: PRICES.fal + PRICES.wave },
    );
    const run: View = await w.manager().start(URI);
    for (const { job_id: id } of run.steps) w.backend.end(id, refusal(id));
    const after: View = await w.manager().status(run.run_id);
    expect(w.backend.running()).toHaveLength(1);
    expect(after.spent_usd).toBe(PRICES.wave);
    const refused = after.steps.filter((s: View) => s.status === "failed");
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ charge: "none", error: /No other approved route/ });
  });

  it("leaves room for a step that becomes ready with a second try", async () => {
    const w = graphSetup(FALLBACK);
    const [model] = manifest({ fallback: true }).steps;
    const steps = [
      model,
      local("before"),
      {
        id: "music",
        command: "elevenlabs music",
        options: { prompt: "calm" },
        needs: ["before"],
      },
    ];
    await w.ready(
      { version: 2, steps, on_failure: "continue" },
      { max_cost_usd: PRICES.fal + PRICE.music },
    );
    const run: View = await w.manager().start(URI);
    const [first, before] = run.steps.map((s: View) => s.job_id);
    w.backend.end(first, refusal(first));
    w.backend.end(before);
    const after: View = await w.manager().status(run.run_id);
    expect(states(after)).toEqual({ model: "failed", before: "succeeded", music: "running" });
    expect(after.steps[0].error).toMatch(/No other approved route/);
    expect(after.spent_usd).toBe(PRICE.music);
  });

  it("never pays another provider after an unknown charge", async () => {
    const w = await started({ fallback: true });
    const first = w.run.steps[0].job_id;
    w.backend.end(first, {
      status: "timed_out",
      files: [],
      errorCode: "TIMEOUT",
      cost: { operation_id: first, role: "charge", status: "uncertain" },
    });
    const done = await w.read();
    expect(done).toMatchObject({ status: "failed", unresolved_steps: ["model"] });
    expect(states(done)).toEqual({ model: "timed_out", after: "skipped" });
    expect(w.backend.submitted).toEqual([first]);
  });

  it("stops after a refusal when the manifest approves no fallback", async () => {
    const w = await started({});
    const first = w.run.steps[0].job_id;
    w.backend.end(first, refusal(first));
    expect((await w.read()).status).toBe("failed");
    expect(w.backend.submitted).toEqual([first]);
  });

  it("starts nothing with fallback unless the operator and a cap allow it", async () => {
    const off = graphSetup();
    await off.ready(manifest({ fallback: true }), { max_cost_usd: 1 });
    await expect(off.manager().start(URI)).rejects.toThrow("MULTIX_ROUTE_FALLBACK");
    const uncapped = graphSetup(FALLBACK);
    await uncapped.ready(manifest({ fallback: true }), { max_cost_usd: undefined });
    await expect(uncapped.manager().start(URI)).rejects.toThrow("max_cost_usd");
    expect([...off.backend.submitted, ...uncapped.backend.submitted]).toEqual([]);
  });

  it("starts nothing when every approved route costs more than the cap", async () => {
    const w = graphSetup(FALLBACK);
    await w.ready(manifest({ fallback: true }), { max_cost_usd: 0.05 });
    await expect(w.manager().start(URI)).rejects.toMatchObject({ reason: "invalid" });
    expect(w.backend.submitted).toEqual([]);
  });
});
