/** Workflow graphs over REST: plan, start, repeat, lineage in the library, record and reuse. */

import { describe, expect, it } from "vitest";
import type { JobOutput, JobSpec, JobView } from "../src/jobs/job-protocol.js";
import type { JobNamespace } from "../src/jobs/job-store.js";
import type { ReportedFile } from "../src/library/library-types.js";
import { WORKFLOW_FILE } from "../src/skills/workflow-manifest.js";
import { send } from "./library-runs.js";
import { lineageSetup } from "./lineage-setup.js";
import { fakeRegistries, skillFiles } from "./skills-helpers.js";

const URI = "skill://private/studio/SKILL.md";
/** Only a step that names its model can be answered with an earlier result. */
const MODEL = "gemini-2.5-flash-image";
const MANIFEST = {
  version: 2,
  inputs: { subject: { type: "string", required: true } },
  matrix: { ratio: ["16:9", "9:16"] },
  steps: [
    {
      id: "still",
      command: "gemini generate",
      matrix: ["ratio"],
      options: { model: MODEL, prompt: "{{inputs.subject}}", "aspect-ratio": "{{matrix.ratio}}" },
    },
    {
      id: "snow",
      command: "gemini image-to-image",
      matrix: ["ratio"],
      options: { model: MODEL, prompt: "add snow" },
      inputs: { ref: "{{steps.still.image[0]}}" },
    },
  ],
};
/** Every job makes another image. */
const hashOf = (jobId: string) => jobId.replaceAll("-", "").repeat(2);
const ALL = ["account", "jobs", "workflows", "workflows:authorize", "library:read", "usage"];

/** The API over jobs that run until `finishAll` ends them with one stored image each. */
async function setup() {
  const registries = fakeRegistries();
  const views = new Map<string, JobView>();
  const specs = new Map<string, JobSpec>();
  const jobs: JobNamespace = {
    getByName: (name) => ({
      startJob: async (spec) => {
        const known = views.get(name);
        if (known) return known;
        specs.set(name, spec);
        w.specs.set(name, spec);
        const view: JobView = { status: "running", createdAt: Date.now() };
        views.set(name, view);
        return view;
      },
      jobStatus: async () => views.get(name) ?? null,
      cancelJob: async () => views.get(name) ?? null,
    }),
  };
  const w = await lineageSetup({ MULTIX_JOBS: jobs, MULTIX_SKILLS: registries });
  await registries.getByName(w.a.userId).publish({
    ownerId: w.a.userId,
    visibility: "private",
    files: skillFiles("studio", "Studio", { [WORKFLOW_FILE]: JSON.stringify(MANIFEST) }),
  });
  const key = await w.a.key(ALL);
  const get = (path: string, as = key) => w.call(path, {}, as);
  const post = (path: string, body: object, as = key, headers: Record<string, string> = {}) =>
    w.call(path, { ...send("POST", body), headers }, as);
  const authorize = async (max = 2) => {
    const { revision, digest } = (await get(`/workflows?uri=${encodeURIComponent(URI)}`)).body;
    return post("/workflow-authorizations", {
      uri: URI,
      revision,
      digest,
      max_cost_usd: max,
      cost_policy: "estimate",
    });
  };
  const finishAll = async () => {
    for (const [id, view] of views) {
      if (view.status !== "running") continue;
      const file = { name: "out.png", bytes: id.length + 7, sha256: hashOf(id) };
      const files: ReportedFile[] = [{ ...file, state: "stored" }];
      await w.finish(id, ["out.png"], { files });
      const outputs: JobOutput[] = [
        { name: file.name, bytes: file.bytes, url: `https://files.example.com/${id}/out.png` },
      ];
      views.set(id, {
        status: "succeeded",
        createdAt: view.createdAt,
        finishedAt: Date.now(),
        result: {
          status: "succeeded",
          exitCode: 0,
          stdout: "",
          stderrTail: "",
          outputs,
          files,
        },
      });
    }
  };
  const drive = async (runId: string) => {
    for (let i = 0; i < 20; i++) {
      const { body } = await get(`/workflow-runs/${runId}`);
      if (body.status !== "running") return body;
      await finishAll();
    }
    throw new Error("the run did not finish");
  };
  return { ...w, jobIds: () => [...specs.keys()], get, post, authorize, drive, key };
}
type View = { id: string; job_id: string };
const jobOf = (run: { steps: View[] }, id: string) =>
  run.steps.find((s) => s.id === id)?.job_id as string;

describe("planning over REST", () => {
  it("prices the graph before anyone authorized it, under the terms that are considered", async () => {
    const w = await setup();
    const inputs = { subject: "a red fox" };
    const { status, body } = await w.post("/workflows/plan", {
      uri: URI,
      inputs,
      max_cost_usd: 2,
      cost_policy: "estimate",
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({ plan_only: true, authorized: false, ok: true });
    expect(body.steps.map((s: View) => s.id)).toEqual(["still.1", "still.2", "snow.1", "snow.2"]);
    expect(body.cost.high_usd).toBeGreaterThan(0);

    const tight = await w.post("/workflows/plan", {
      uri: URI,
      inputs,
      max_cost_usd: 0.05,
      cost_policy: "estimate",
    });
    expect(tight.body).toMatchObject({ ok: false, refused: { code: "BUDGET_EXCEEDED" } });
    expect(w.jobIds()).toEqual([]);
    expect((await w.get("/workflow-runs")).body.runs).toEqual([]);
  });

  it("checks the method, the body and the scope", async () => {
    const w = await setup();
    expect((await w.get("/workflows/plan")).status).toBe(405);
    expect((await w.post("/workflows/other", {})).status).toBe(404);
    for (const body of [
      { uri: URI, inputs: [] },
      { uri: URI, inputs: { subject: "x" }, max_cost_usd: "2" },
      { uri: URI, inputs: { subject: "x" }, cost_policy: "free" },
      { uri: URI, inputs: { other: "x" } },
    ]) {
      expect((await w.post("/workflows/plan", body)).status).toBe(400);
    }
    const jobsOnly = await w.a.key(["jobs"]);
    const plan = await w.post("/workflows/plan", { uri: URI }, jobsOnly);
    expect(plan).toMatchObject({ status: 403, body: { error: { code: "insufficient_scope" } } });
    expect((await w.get("/workflow-runs/wfr_x/record", jobsOnly)).status).toBe(403);
  });
});

describe("running over REST", () => {
  it("answers a repeated start with its run and refuses the key for another request", async () => {
    const w = await setup();
    await w.authorize();
    const body = { uri: URI, inputs: { subject: "a red fox" } };
    const header = { "idempotency-key": "film-1" };
    const first = await w.post("/workflow-runs", body, w.key, header);
    expect(first.status).toBe(201);
    const again = await w.post("/workflow-runs", { ...body, idempotency_key: "film-1" });
    expect(again).toMatchObject({
      status: 200,
      body: { run_id: first.body.run_id, replayed: true },
    });
    expect(w.jobIds()).toHaveLength(2);
    const other = { uri: URI, inputs: { subject: "an owl" } };
    expect((await w.post("/workflow-runs", other, w.key, header)).status).toBe(409);
    for (const bad of [{ idempotency_key: 5 }, { idempotency_key: "a b" }, { reuse: "yes" }]) {
      expect((await w.post("/workflow-runs", { ...body, ...bad })).status).toBe(400);
    }
    expect(w.jobIds()).toHaveLength(2);
  });

  it("links the files of a run in the library and names them in its record", async () => {
    const w = await setup();
    await w.authorize();
    const inputs = { subject: "a red fox" };
    const started = await w.post("/workflow-runs", { uri: URI, inputs });
    const run = await w.drive(started.body.run_id);
    expect(run).toMatchObject({ status: "succeeded", result: { succeeded: 4, partial: false } });

    const { status, body: record } = await w.get(`/workflow-runs/${run.run_id}/record`);
    expect(status).toBe(200);
    expect(record).toMatchObject({ library: "read", trace_id: run.run_id });
    const step = (id: string) => record.steps.find((s: View) => s.id === id);
    const still = step("still.2").outputs[0].asset_id;
    const snow = step("snow.2").outputs[0].asset_id;
    expect(still).toMatch(/^med_/);
    expect(step("snow.2").reads).toEqual([
      {
        input: "ref",
        from_step: "still.2",
        job_id: jobOf(run, "still.2"),
        name: "out.png",
        sha256: hashOf(jobOf(run, "still.2")),
      },
    ]);
    const text = JSON.stringify(record);
    expect(text).not.toContain("https://files.example.com");
    expect(text).not.toContain("AIza-test-value-1");

    const { body: lineage } = await w.get(`/library/assets/${snow}/lineage`);
    expect(JSON.stringify(lineage)).toContain(still);

    // A key without the library scope gets the record without library ids, not made-up ones.
    const plain = await w.a.key(["workflows"]);
    const { body: bare } = await w.get(`/workflow-runs/${run.run_id}/record`, plain);
    expect(bare.library).toBe("not_available");
    expect(bare.steps[0].outputs[0]).toMatchObject({
      sha256: hashOf(jobOf(run, "still.1")),
      asset_id: null,
    });
    expect((await w.get("/workflow-runs/wfr_missing/record")).status).toBe(404);
  });

  it("reuses equal results only when asked, step by step, and makes new ones otherwise", async () => {
    const w = await setup();
    await w.authorize();
    const inputs = { subject: "a red fox" };
    const first = await w.drive((await w.post("/workflow-runs", { uri: URI, inputs })).body.run_id);
    expect(w.jobIds()).toHaveLength(4);

    const reused = await w.drive(
      (await w.post("/workflow-runs", { uri: URI, inputs, reuse: true })).body.run_id,
    );
    expect(w.jobIds()).toHaveLength(4);
    expect(reused).toMatchObject({ status: "succeeded", reuse: true, spent_usd: 0 });
    expect(jobOf(reused, "snow.1")).toBe(jobOf(first, "snow.1"));
    const { body: record } = await w.get(`/workflow-runs/${reused.run_id}/record`);
    for (const step of record.steps) {
      expect(step).toMatchObject({ charge: "none", actual_usd: 0, reused_from: step.job_id });
      expect(step.outputs[0]).toMatchObject({
        sha256: hashOf(step.job_id),
        asset_id: expect.stringMatching(/^med_/),
      });
    }

    const fresh = await w.drive((await w.post("/workflow-runs", { uri: URI, inputs })).body.run_id);
    expect(w.jobIds()).toHaveLength(8);
    expect(jobOf(fresh, "snow.1")).not.toBe(jobOf(first, "snow.1"));

    const plain = await w.a.key(["workflows"]);
    const refused = await w.post("/workflow-runs", { uri: URI, inputs, reuse: true }, plain);
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toContain("library:read");
  });
});
