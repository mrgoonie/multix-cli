/** Runs of workflow graphs: scheduling, prices, budgets, crashes and what each leaves behind. */

import { serialize } from "node:v8";
import { describe, expect, it } from "vitest";
import { STEP_LEASE_MS } from "../src/skills/workflow-manager.js";
import { MAX_ACTIVE_RUNS, RUN_IDLE_EXPIRY_MS } from "../src/skills/workflow-store.js";
import { OWNER } from "./skills-helpers.js";
import {
  DrivenBackend,
  FILM,
  FILM_USD,
  KEYS,
  PRICE,
  URI,
  drive,
  graphSetup,
  local,
  states,
} from "./workflow-setup.js";

const INPUT = { subject: "a fox" };
const graph = (steps: object[], extra: object = {}) => ({ version: 2, steps, ...extra });
const music = (id: string, extra: object = {}) => ({
  id,
  command: "elevenlabs music",
  options: { prompt: id },
  ...extra,
});
// biome-ignore lint/suspicious/noExplicitAny: loosely typed views in tests
type View = any;
const step = (view: View, id: string) => view.steps.find((s: { id: string }) => s.id === id);

describe("workflow graph runs", () => {
  it("runs independent steps side by side, up to the limit, and passes outputs on by kind", async () => {
    const w = graphSetup();
    await w.ready();
    const first = (await w.manager().start(URI, INPUT)) as View;
    expect(states(first)).toMatchObject({
      "still.1": "running",
      "still.2": "running",
      music: "running",
      "clip.1": "pending",
    });
    expect(first).toMatchObject({ manifest_version: 2, concurrency: 3, trace_id: first.run_id });

    // One still is done: only its own clip can start.
    w.backend.end(step(first, "still.2").job_id);
    const second = (await w.manager().status(first.run_id)) as View;
    expect(states(second)).toMatchObject({ "clip.1": "pending", "clip.2": "running" });
    expect(w.backend.specs.get(step(second, "clip.2").job_id)?.inputs[0]?.url).toBe(
      step(second, "still.2").outputs[0].url,
    );

    const done = (await drive(w, first.run_id)) as View;
    expect(done).toMatchObject({
      status: "succeeded",
      result: { succeeded: 7, failed: 0, skipped: 0, partial: false },
      unresolved_steps: [],
    });
    expect(w.backend.submitted).toHaveLength(7);
    expect(new Set(w.backend.submitted).size).toBe(7);
    expect(w.backend.peak).toBe(3);
    const stills = w.backend.submitted
      .filter((id) => w.backend.commands.get(id) === "gemini generate")
      .map((id) => w.backend.specs.get(id)?.argv);
    expect(stills[0]).toContain("--aspect-ratio=16:9");
    expect(stills[1]).toContain("--aspect-ratio=9:16");
    // Every run of the graph is one trace, and nothing stays held.
    const events = w.ledger.events(
      { from: 0, to: Number.MAX_SAFE_INTEGER, q: done.run_id },
      null,
      50,
    );
    expect(events).toMatchObject({ ok: true, value: { items: { length: 7 } } });
    expect(w.heldUsd()).toEqual({ planned: 0, running: 0 });
  });

  it("starts nothing without an authorization for the digest, and none for a new one", async () => {
    const w = graphSetup();
    await w.publish();
    await expect(w.manager().start(URI, INPUT)).rejects.toMatchObject({ reason: "not_authorized" });
    await w.authorize({ max_cost_usd: 5, cost_policy: "estimate" });
    await w.publish({ ...FILM, concurrency: 1 });
    await expect(w.manager().start(URI, INPUT)).rejects.toMatchObject({ reason: "not_authorized" });
    expect(w.backend.submitted).toEqual([]);
  });

  it("stops the whole graph when its authorization is withdrawn", async () => {
    const w = graphSetup();
    await w.ready({ ...FILM, on_failure: "continue" });
    const run = await w.manager().start(URI, INPUT);
    await w.manager().revoke(URI);
    w.backend.endAll();
    const after = (await w.manager().status(run.run_id)) as View;
    expect(after).toMatchObject({ status: "failed", error: /revoked or replaced/ });
    expect(w.backend.submitted).toHaveLength(3);
  });

  it("skips only what depends on a failure with on_failure continue, and keeps partial results", async () => {
    const w = graphSetup();
    await w.ready({ ...FILM, on_failure: "continue" });
    const run = (await w.manager().start(URI, INPUT)) as View;
    w.backend.end(step(run, "still.1").job_id, {
      status: "failed",
      files: [],
      error: `refused ${KEYS.GEMINI_API_KEY}`,
      cost: { operation_id: "x", role: "none", status: "settled", actual_source: "refused" },
    });
    const done = (await drive(w, run.run_id)) as View;
    expect(states(done)).toEqual({
      "still.1": "failed",
      "clip.1": "skipped",
      "edit.1": "skipped",
      "still.2": "succeeded",
      "clip.2": "succeeded",
      "edit.2": "succeeded",
      music: "succeeded",
    });
    expect(done).toMatchObject({
      status: "failed",
      result: { succeeded: 4, failed: 1, skipped: 2, partial: true },
    });
    expect(step(done, "clip.1").note).toMatch(/"still.1" did not succeed/);
    expect(step(done, "still.1")).toMatchObject({ charge: "none", actual_usd: 0 });
    expect(JSON.stringify(done)).not.toContain(KEYS.GEMINI_API_KEY);
    expect(w.heldUsd()).toEqual({ planned: 0, running: 0 });
  });

  it("says why a step failed when only the command did", async () => {
    const w = graphSetup();
    await w.ready(graph([local("a")]));
    const run = (await w.manager().start(URI)) as View;
    const stderr = `reading\nError: ${KEYS.FAL_KEY} is not a file\n  hint: check the path`;
    w.backend.end(run.steps[0].job_id, { status: "failed", files: [], stderr });
    const { steps } = (await w.manager().status(run.run_id)) as View;
    expect(steps[0].error).toMatch(/is not a file$/);
    expect(steps[0].error).not.toContain(KEYS.FAL_KEY);
  });

  it("starts nothing more after a failure by default, and still collects what runs", async () => {
    const w = graphSetup();
    await w.ready();
    const run = (await w.manager().start(URI, INPUT)) as View;
    w.backend.end(step(run, "music").job_id, { status: "failed", files: [] });
    const after = (await w.manager().status(run.run_id)) as View;
    expect(after.status).toBe("running");
    expect(states(after)).toMatchObject({ "still.1": "running", "clip.1": "skipped" });
    w.backend.endAll();
    const done = (await w.manager().status(run.run_id)) as View;
    expect(done).toMatchObject({
      status: "failed",
      result: { succeeded: 2, failed: 1, skipped: 4 },
    });
    expect(step(done, "still.1").outputs).toHaveLength(1);
    expect(w.backend.submitted).toHaveLength(3);
  });

  it("cancels every running step and what waits, and gives back what was held", async () => {
    const w = graphSetup();
    await w.ready();
    const run = await w.manager().start(URI, INPUT);
    const canceled = (await w.manager().cancel(run.run_id)) as View;
    expect(canceled).toMatchObject({ status: "canceled", result: { canceled: 3, skipped: 4 } });
    expect(w.backend.canceled).toHaveLength(3);
    expect(w.heldUsd().planned).toBe(0);
    expect(w.backend.submitted).toHaveLength(3);
  });

  it("expires an idle graph and frees its slot, jobs and holds", async () => {
    const w = graphSetup();
    await w.ready();
    const run = await w.manager().start(URI, INPUT);
    w.advance(RUN_IDLE_EXPIRY_MS + 1);
    await w.manager().list();
    expect(await w.manager().status(run.run_id)).toMatchObject({
      status: "failed",
      error: /^expired/,
    });
    expect(w.backend.canceled).toHaveLength(3);
    expect(w.heldUsd().planned).toBe(0);
  });
});

describe("workflow graph plan", () => {
  it("quotes the whole graph without starting, recording or holding anything", async () => {
    const w = graphSetup();
    await w.publish();
    const plan = (await w
      .manager()
      .plan(URI, INPUT, { max_cost_usd: 5, cost_policy: "estimate" })) as View;
    expect(plan).toMatchObject({ plan_only: true, authorized: false, ok: true, concurrency: 3 });
    expect(plan.cost).toEqual({
      known_usd: 2 * PRICE.clip,
      estimated_usd: 2 * PRICE.still + PRICE.music,
      unknown_steps: [],
      expected_usd: expect.any(Number),
      high_usd: FILM_USD,
      max_cost_usd: 5,
      cost_policy: "estimate",
    });
    expect(step(plan, "clip.2")).toMatchObject({
      step: "clip",
      matrix: { ratio: "9:16" },
      depends_on: ["still.2"],
      command: "openrouter image-to-video",
      provider: "openrouter",
      model: "meta/muse-video-2",
      config: { options: { resolution: "720p" }, applied: { duration: "5" } },
      expected_outputs: ["video"],
      cost: { status: "proven", high_usd: PRICE.clip },
    });
    expect(step(plan, "edit.1").cost).toMatchObject({ status: "proven", high_usd: 0 });
    // Example addresses of files that do not exist yet are not shown.
    expect(JSON.stringify(plan)).not.toContain("example.com");
    expect(w.backend.submitted).toEqual([]);
    expect(w.heldUsd()).toEqual({ planned: 0, running: 0 });
    expect((await w.manager().list()).runs).toEqual([]);
  });

  it("prices the server default of five seconds of Gemini Omni video at 720p", async () => {
    const w = graphSetup();
    await w.publish(
      graph([{ id: "video", command: "gemini generate-video", options: { prompt: "x" } }]),
    );
    const plan = (await w.manager().plan(URI)) as View;
    expect(plan.cost).toMatchObject({ estimated_usd: 0.34752, unknown_steps: [] });
  });

  it("leaves the total unknown when one step has no price, and names the step", async () => {
    const w = graphSetup();
    const image = {
      id: "image",
      command: "gemini generate",
      options: { prompt: "x", model: "gemini-3-pro-image" },
    };
    await w.publish(graph([image, music("song")]));
    const plan = (await w.manager().plan(URI)) as View;
    expect(plan.cost).toMatchObject({
      estimated_usd: PRICE.music,
      unknown_steps: ["image"],
      high_usd: null,
    });
    expect(plan.ok).toBe(true);
    // Under a cap an unknown price is refused, by the plan and by the run alike.
    const capped = (await w
      .manager()
      .plan(URI, {}, { max_cost_usd: 50, cost_policy: "estimate" })) as View;
    expect(capped).toMatchObject({
      ok: false,
      refused: { step: "image", code: "BUDGET_UNPROVEN" },
    });
    await w.authorize({ max_cost_usd: 50, cost_policy: "estimate" });
    await expect(w.manager().start(URI)).rejects.toThrow(/"image": BUDGET_UNPROVEN/);
    expect(w.backend.submitted).toEqual([]);
  });

  it("refuses before the first step what is estimated under strict, or too much together", async () => {
    const w = graphSetup();
    await w.ready(FILM, { cost_policy: "strict" });
    await expect(w.manager().start(URI, INPUT)).rejects.toThrow(/BUDGET_UNPROVEN/);
    // Each step fits the cap, all of them do not.
    await w.authorize({ max_cost_usd: 1, cost_policy: "estimate" });
    expect(await w.manager().plan(URI, INPUT)).toMatchObject({
      ok: false,
      refused: { step: null, code: "BUDGET_EXCEEDED" },
    });
    await expect(w.manager().start(URI, INPUT)).rejects.toThrow(/BUDGET_EXCEEDED.*together/);
    await w.authorize({ max_cost_usd: FILM_USD, cost_policy: "estimate" });
    expect((await w.manager().start(URI, INPUT)).status).toBe("running");
  });

  it("quotes a list as the chain it is", async () => {
    const w = graphSetup();
    await w.publish({ version: 1, steps: [music("a"), music("b")] });
    const plan = (await w.manager().plan(URI)) as View;
    expect(plan).toMatchObject({
      manifest_version: 1,
      concurrency: 1,
      cost: { high_usd: 2 * PRICE.music },
    });
    expect(step(plan, "b").depends_on).toEqual(["a"]);
  });
});

describe("workflow graphs and account budgets", () => {
  it("holds the price of the whole graph before its first step", async () => {
    const w = graphSetup();
    await w.ready();
    w.blockAt(10);
    const run = await w.manager().start(URI, INPUT);
    const held = w.heldUsd();
    expect(held.running).toBeCloseTo(2 * PRICE.still + PRICE.music, 6);
    expect(held.planned).toBeCloseTo(2 * PRICE.clip, 6);
    await drive(w, run.run_id);
    expect(w.heldUsd()).toEqual({ planned: 0, running: 0 });
  });

  it("lets only one of two runs in when the budget covers one", async () => {
    const w = graphSetup();
    await w.ready();
    w.blockAt(FILM_USD * 1.5);
    const both = (await Promise.all([
      w.manager().start(URI, INPUT),
      w.manager().start(URI, INPUT),
    ])) as View[];
    expect(both.map((r) => r.status).sort()).toEqual(["failed", "running"]);
    const refused = both.find((r) => r.status === "failed");
    expect(refused.error).toMatch(/do not cover the whole workflow/);
    expect(refused.result).toMatchObject({ succeeded: 0, failed: 0, skipped: 7 });
    expect(w.backend.submitted).toHaveLength(3);
    // The plan says so too, and asking changes nothing.
    const before = w.heldUsd();
    expect(await w.manager().plan(URI, INPUT)).toMatchObject({
      ok: false,
      refused: { code: "BUDGET_BLOCKED" },
    });
    expect(w.heldUsd()).toEqual(before);
  });

  it("starts nothing while the ledger is away and a budget blocks, then goes on", async () => {
    const w = graphSetup();
    await w.ready();
    w.quota.blocking = true;
    const away = new Proxy(w.jobs.usage as object, {
      get: () => async () => {
        throw new Error("ledger away");
      },
    }) as never;
    const run = (await w.manager({ usage: away }).start(URI, INPUT)) as View;
    expect(run.status).toBe("running");
    expect(run.steps[0].note).toMatch(/ledger is unavailable/);
    expect(w.backend.submitted).toEqual([]);
    expect((await drive(w, run.run_id)).status).toBe("succeeded");
  });

  it("keeps the hold of a step that waits for a free slot", async () => {
    const w = graphSetup();
    await w.ready(graph([music("a")]));
    w.blockAt(10);
    w.quota.busy = true;
    const run = (await w.manager().start(URI)) as View;
    expect(run.steps[0]).toMatchObject({ status: "pending", note: /free job slot/, attempt: 1 });
    expect(w.heldUsd()).toEqual({ planned: PRICE.music, running: 0 });
    w.quota.busy = false;
    // The server had no container: that job id is used up, so the next try gets its own.
    w.backend.next = ["full"];
    const full = (await w.manager().status(run.run_id)) as View;
    expect(full.steps[0]).toMatchObject({ status: "pending", attempt: 2 });
    expect(w.heldUsd()).toEqual({ planned: PRICE.music, running: 0 });
    expect((await drive(w, run.run_id)).status).toBe("succeeded");
    expect(w.backend.submitted).toHaveLength(1);
    expect(w.heldUsd()).toEqual({ planned: 0, running: 0 });
  });
});

describe("workflow graphs after a crash or a repeat", () => {
  it("starts each step once when several readers move the run at the same time", async () => {
    const w = graphSetup();
    await w.ready();
    const { run_id } = await w.manager().start(URI, INPUT);
    for (let i = 0; i < 8; i++) {
      w.backend.endAll();
      await Promise.all([1, 2, 3].map(() => w.manager().status(run_id)));
    }
    expect((await w.manager().status(run_id)).status).toBe("succeeded");
    expect(w.backend.submitted).toHaveLength(7);
    expect(w.backend.canceled).toEqual([]);
  });

  it("answers a repeated start with the run it started, also at the same time", async () => {
    const w = graphSetup();
    await w.ready();
    const again = () => w.manager().start(URI, INPUT, { idempotencyKey: "film-1" });
    const [a, b] = await Promise.all([again(), again()]);
    expect(b.run_id).toBe(a.run_id);
    await drive(w, a.run_id);
    const later = (await again()) as View;
    expect(later).toMatchObject({ run_id: a.run_id, status: "succeeded", replayed: true });
    expect(w.backend.submitted).toHaveLength(7);
    // Even after the authorization is gone: a repeat starts nothing.
    await w.manager().revoke(URI);
    expect((await again()).run_id).toBe(a.run_id);
    await expect(
      w.manager().start(URI, { subject: "a cat" }, { idempotencyKey: "film-1" }),
    ).rejects.toMatchObject({ reason: "conflict" });
  });

  it("makes a new run with jobs of its own when it is started again on purpose", async () => {
    const w = graphSetup();
    await w.ready();
    const a = (await drive(w, (await w.manager().start(URI, INPUT)).run_id)) as View;
    const b = (await drive(w, (await w.manager().start(URI, INPUT)).run_id)) as View;
    expect(b.trace_id).not.toBe(a.trace_id);
    const ids = [...a.steps, ...b.steps].map((s) => s.job_id);
    expect(new Set(ids).size).toBe(14);
  });

  it.each([
    ["unanswered", 1],
    ["lost", 0],
  ] as const)("shows a start that was %s, and never submits it twice", async (how, reached) => {
    const w = graphSetup();
    await w.ready(graph([music("a"), local("b", { needs: ["a"] })]));
    w.backend.next = [how];
    const run = (await w.manager().start(URI)) as View;
    expect(run.steps[0]).toMatchObject({ status: "starting", note: /no clear answer/ });
    expect(run.unresolved_steps).toEqual(["a"]);
    const { job_id: id } = run.steps[0];
    expect(w.backend.submitted).toHaveLength(reached);
    // While the lease lasts nobody else touches the step, and nothing after it starts.
    const waiting = (await w.manager().status(run.run_id)) as View;
    expect(states(waiting)).toEqual({ a: "starting", b: "pending" });
    w.advance(STEP_LEASE_MS + 1);
    const resumed = (await w.manager().status(run.run_id)) as View;
    expect(resumed.steps[0]).toMatchObject({ status: "running", job_id: id });
    expect(w.backend.submitted).toEqual([id]);
    expect((await drive(w, run.run_id)).status).toBe("succeeded");
    expect(w.backend.submitted).toHaveLength(2);
  });

  it.each([
    [2, { steps: [music("a"), local("b", { needs: ["a"] })] }],
    [1, { steps: [music("a"), local("b")] }],
  ])("never buys a step again after its job's record is gone (version %i)", async (version, m) => {
    const w = graphSetup();
    await w.ready({ version, ...m });
    const lose = async () => {
      w.backend.next = ["unanswered"];
      // A list passes the lost answer on to the caller of its first start.
      await w
        .manager()
        .start(URI)
        .catch(() => undefined);
      const run_id = (await w.manager().list()).runs[0]?.run_id as string;
      const id = w.backend.submitted.at(-1) as string;
      w.backend.end(id);
      w.backend.forget(id);
      return { run_id, id };
    };
    // Read again within the day: the ledger knows that the job ended.
    const soon = await lose();
    w.advance(STEP_LEASE_MS + 1);
    const failed = (await w.manager().status(soon.run_id)) as View;
    expect(failed).toMatchObject({ status: "failed", error: /may have been paid for/ });
    expect(failed.steps[0]).toMatchObject({ status: "failed", job_id: soon.id });
    // Read again after the time jobs are kept: the run has expired.
    const late = await lose();
    w.advance(8 * 86_400_000);
    const expired = (await w.manager().status(late.run_id)) as View;
    expect(expired).toMatchObject({ status: "failed", error: /^expired.*check your usage/ });
    expect(expired.steps[0]).toMatchObject({ status: "canceled", job_id: late.id });
    expect(w.backend.submitted).toEqual([soon.id, late.id]);
    // Graphs learn from the ledger what the job cost.
    if (version === 2) {
      for (const { run_id } of [soon, late]) {
        const { steps } = (await w.manager().status(run_id)) as View;
        expect(steps[0]).toMatchObject({ charge: "charged", actual_usd: 0.1 });
      }
    }
    expect((await w.manager().record(late.run_id)).cost.unresolved_steps).toEqual([]);
  });

  it("waits with an unanswered start while the ledger cannot say what became of it", async () => {
    const w = graphSetup();
    const away = new Proxy(w.jobs.usage as object, {
      get: () => async () => {
        throw new Error("ledger away");
      },
    }) as never;
    for (const version of [1, 2]) {
      await w.ready({ version, steps: [music("a"), local("b")] });
      w.backend.next = ["unanswered"];
      await w
        .manager()
        .start(URI)
        .catch(() => undefined);
      const run_id = (await w.manager().list()).runs[0]?.run_id as string;
      const id = w.backend.submitted.find((j) => w.backend.running().includes(j)) as string;
      const before = w.backend.submitted.length;
      w.backend.end(id);
      w.backend.forget(id);
      w.advance(STEP_LEASE_MS + 1);
      const view = (await w.manager({ usage: away }).status(run_id)) as View;
      expect(view.steps[0].status).toBe("starting");
      expect(w.backend.submitted).toHaveLength(before);
    }
  });

  it("refuses to repeat a key whose run is no longer kept, once it bought something", async () => {
    const w = graphSetup();
    for (const version of [1, 2]) {
      await w.ready({ version, steps: [music("a")] });
      const again = () => w.manager().start(URI, {}, { idempotencyKey: `k${version}` });
      const first = await again();
      await drive(w, first.run_id);
      w.registries.data(OWNER).delete(`wfrun:${first.run_id}`);
      w.advance(8 * 86_400_000);
      for (const id of w.backend.submitted) w.backend.forget(id);
      await expect(again()).rejects.toMatchObject({ reason: "conflict", message: /new key/ });
      expect(w.backend.submitted).toHaveLength(version);
    }
  });

  it.each(["stop", "continue"])(
    "after a failure tries a lost start again only when the run goes on (%s)",
    async (onFailure) => {
      const w = graphSetup();
      await w.ready(graph([music("a"), music("b")], { on_failure: onFailure }));
      w.backend.next = ["lost"];
      const run = (await w.manager().start(URI)) as View;
      const [b] = w.backend.submitted;
      const failed = run.steps.find((s: View) => s.job_id === b).id;
      const lost = failed === "a" ? "b" : "a";
      w.backend.end(b as string, { status: "failed", files: [] });
      w.advance(STEP_LEASE_MS + 1);
      const after = (await w.manager().status(run.run_id)) as View;
      if (onFailure === "continue") {
        expect(states(after)).toMatchObject({ [failed]: "failed", [lost]: "running" });
        return;
      }
      expect(after.status).toBe("failed");
      expect(step(after, lost)).toMatchObject({ status: "skipped", charge: "none" });
      expect(after.unresolved_steps).not.toContain(lost);
      expect(w.backend.submitted).toEqual([b]);
      expect(w.heldUsd()).toEqual({ planned: 0, running: 0 });
    },
  );

  it.each([1, 2])("stops a job whose unanswered start outlived its run (v%i)", async (version) => {
    const w = graphSetup();
    await w.ready({ version, steps: [music("a")] });
    const start = w.backend.start.bind(w.backend);
    w.backend.start = async (...args) => {
      await start(...args);
      const [run] = (await w.manager().list()).runs;
      // The cancel arrives before the job is visible.
      w.backend.cancel = async () => null;
      await w.manager().cancel(run?.run_id as string);
      w.backend.cancel = DrivenBackend.prototype.cancel;
      throw new Error("answer lost");
    };
    await w
      .manager()
      .start(URI)
      .catch(() => undefined);
    expect((await w.manager().list()).runs[0]?.status).toBe("canceled");
    expect(w.backend.submitted).toHaveLength(1);
    expect(w.backend.running()).toEqual([]);
  });

  it.each([1, 2])(
    "knows that a canceled step whose job never was is free (v%i)",
    async (version) => {
      const w = graphSetup();
      await w.ready({ version, steps: [music("a")] });
      const r2Settings = async () => {
        throw new Error("storage settings away");
      };
      await w
        .manager({ r2Settings })
        .start(URI)
        .catch(() => undefined);
      const run_id = (await w.manager().list()).runs[0]?.run_id as string;
      await w.manager().cancel(run_id);
      w.advance(STEP_LEASE_MS + 1);
      await w.manager().status(run_id);
      const { cost, steps } = (await w.manager().record(run_id)) as View;
      expect(cost.unresolved_steps).toEqual([]);
      expect(steps[0]).toMatchObject({ status: "canceled", charge: "none", job_id: null });
      expect(w.backend.submitted).toEqual([]);
    },
  );

  it("stores a large matrix without a copy of its texts per step", async () => {
    const w = graphSetup();
    const prompt = "ư".repeat(15_000);
    const axis = [1, 2, 3, 4, 5].map((n) => `${n}`);
    const steps = ["a", "b"].map((id) => ({
      ...music(id, { matrix: ["x", "y"] }),
      options: { prompt: `${prompt} {{matrix.x}} {{matrix.y}}` },
    }));
    await w.ready(graph(steps, { matrix: { x: axis, y: axis.slice(0, 3) } }), {
      max_cost_usd: 500,
    });
    const run = (await w.manager().start(URI)) as View;
    expect(run.steps).toHaveLength(30);
    const kept = w.registries.data(OWNER).get(`wfrun:${run.run_id}`);
    expect(serialize(kept).byteLength).toBeLessThan(200_000);
    expect((await drive(w, run.run_id)).status).toBe("succeeded");
  });

  it("starts a list's step again under the same id when its start was lost", async () => {
    const w = graphSetup();
    await w.ready({ version: 1, steps: [music("a")] });
    w.backend.next = ["lost"];
    await expect(w.manager().start(URI)).rejects.toThrow("connection lost");
    const run_id = (await w.manager().list()).runs[0]?.run_id as string;
    const [begun] = w.ledger.exportEvents(
      { from: 0, to: Number.MAX_SAFE_INTEGER },
      "t",
      "json",
    ).items;
    w.advance(STEP_LEASE_MS + 1);
    expect(await w.manager().status(run_id)).toMatchObject({ status: "running" });
    expect(w.backend.submitted).toEqual([begun?.id]);
  });

  it("reports a failure the provider may have charged, never retries it, and learns the charge", async () => {
    const w = graphSetup();
    await w.ready(graph([music("a"), local("b", { needs: ["a"] })]));
    const run = (await w.manager().start(URI)) as View;
    const { job_id: id } = run.steps[0];
    w.backend.end(id, {
      status: "timed_out",
      files: [],
      cost: { operation_id: id, role: "charge", status: "uncertain" },
    });
    const done = (await w.manager().status(run.run_id)) as View;
    expect(done).toMatchObject({ status: "failed", unresolved_steps: ["a"] });
    expect(done.steps[0]).toMatchObject({ charge: "unknown", actual_usd: null });
    expect(states(done)).toEqual({ a: "timed_out", b: "skipped" });
    // Someone looked at the bill and recorded it.
    w.ledger.adjust(id, { kind: "billed", amountUsd: 0.42, reason: "invoice" } as never, "t");
    const settled = (await w.manager().status(run.run_id)) as View;
    expect(settled.steps[0]).toMatchObject({ charge: "charged", actual_usd: 0.42 });
    expect(settled.unresolved_steps).toEqual([]);
    expect(w.backend.submitted).toEqual([id]);
  });

  it("counts graphs against the active run limit like lists", async () => {
    const w = graphSetup();
    await w.ready(graph([local("a")]));
    for (let i = 0; i < MAX_ACTIVE_RUNS; i++) await w.manager().start(URI);
    await expect(w.manager().start(URI)).rejects.toMatchObject({ reason: "busy" });
  });
});

describe("workflow run record", () => {
  it("ties manifest, jobs, hashes, receipts and edges together without anything secret", async () => {
    const w = graphSetup();
    await w.ready();
    const subject = `a fox ${KEYS.FAL_KEY} https://e.com/a.png?token=abc`;
    const run = await w.manager().start(URI, { subject });
    await drive(w, run.run_id);
    const record = (await w.manager().record(run.run_id)) as View;
    expect(record).toMatchObject({
      schema: "multix.workflow-run/v1",
      run_id: run.run_id,
      status: "succeeded",
      library: "not_available",
      workflow: { digest: run.digest, revision: 1, manifest_version: 2 },
      cost: { estimate_usd: FILM_USD, actual_usd: 0.5, unresolved_steps: [] },
    });
    expect(record.edges).toContainEqual({ from: "still.1", to: "clip.1" });
    expect(step(record, "clip.1")).toMatchObject({
      provider: "openrouter",
      model: "meta/muse-video-2",
      request_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      reads: [
        { input: "ref-image", from_step: "still.1", name: "out.png", sha256: "e".repeat(64) },
      ],
      // Without a library there is no file id to name, and none is made up.
      outputs: [{ name: "out.mp4", sha256: "e".repeat(64), asset_id: null, version: null }],
      receipt_ids: [expect.stringMatching(/^task-/)],
      actual_usd: 0.1,
    });
    const text = JSON.stringify(record);
    for (const secret of [...Object.values(KEYS), "token=abc", "X-Amz-Signature"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("records a list from its jobs", async () => {
    const w = graphSetup();
    await w.ready({ version: 1, steps: [music("a"), music("b")] });
    const run = await w.manager().start(URI);
    await drive(w, run.run_id);
    const record = (await w.manager().record(run.run_id)) as View;
    expect(record.workflow.manifest_version).toBe(1);
    expect(step(record, "b")).toMatchObject({ depends_on: ["a"], charge: "charged" });
    expect(step(record, "a").outputs[0].sha256).toBe("e".repeat(64));
  });
});
