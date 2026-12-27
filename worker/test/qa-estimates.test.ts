/** Job preflight and isolated local submission without sending a provider request. */

import { expect, it } from "vitest";
import { DECISION_MAX_COST_USD } from "../../src/providers/gemini/decisions.js";
import { HELIUM_MAX_COST_USD } from "../../src/video-qa/helium-price.js";
import { runsSetup, send } from "./library-runs.js";
import { authorizeAndGetToken, mcpCall, registerClient } from "./oauth-harness.js";

const questions = { action: { type: "noul", instructions: "Does the child open a door?" } };
const text = "The child opens a door.";
const controls = { estimate: true, max_cost_usd: DECISION_MAX_COST_USD };
const frameOptions = {
  hybrid: true,
  "frame-questions": "door",
  "rubric-json": JSON.stringify({
    door: {
      type: "choice",
      instructions: "Is the door open?",
      criteria: { open: "Open", shut: "Closed" },
    },
  }),
};

async function setup() {
  const w = await runsSetup();
  const { browser } = w.a;
  const token = await authorizeAndGetToken(browser, await registerClient(browser));
  const tool = async (name: string, args: object, expectedError?: string) => {
    const response = await mcpCall(browser, token, "tools/call", { name, arguments: args });
    const { result } = (await response.json()) as {
      result: { isError?: boolean; structuredContent: unknown };
    };
    if (expectedError) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: { code: expectedError } });
    } else expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
    return result.structuredContent;
  };
  const post = (path: string, body: object, as?: string) => w.call(path, send("POST", body), as);
  return { ...w, post, tool };
}

function quote(command: string, passes: number, hybrid = false) {
  const ceiling = passes * DECISION_MAX_COST_USD + (hybrid ? HELIUM_MAX_COST_USD : 0);
  return {
    estimate_only: true,
    command,
    estimate: {
      provider: "gemini",
      model: "gemini-decision-2",
      upper_bound: "proven",
      high_usd: ceiling,
      units: { requests: { high: passes + Number(hybrid) } },
    },
    budget: { ok: ceiling <= controls.max_cost_usd },
  };
}

it("prices text-only Decisions identically over REST and MCP without dispatching a job", async () => {
  const { post, tool, specs } = await setup();
  const body = {
    ...controls,
    options: { text, resolution: "high", questions: JSON.stringify(questions) },
  };
  const rest = await post("/decisions", body);
  expect(rest).toMatchObject({ status: 200, body: quote("gemini decide", 1) });
  expect(await tool("multix_decide", { ...controls, text, questions })).toMatchObject(
    quote("gemini decide", 1),
  );
  expect(
    (await post("/decisions", { ...controls, options: { text, questions: "{}" } })).status,
  ).toBe(400);
  for (const name of ["questions", "--questions"]) {
    const local = await post("/decisions", {
      ...controls,
      options: { text, [name]: "local.json" },
    });
    expect(local.status).toBe(400);
  }
  expect(specs.size).toBe(0);
});

it("prices video QA on pinned media and budgets a second pass for adaptive inspection", async () => {
  const { post, tool, specs, add } = await setup();
  const video = `multix://media/${add("take.mp4")}@1`;
  const reference = [`multix://media/${add("hero.jpg")}@1`];
  const storyboard = `multix://media/${add("board.pdf")}@1`;
  const action = "open door";
  const preset = "cinematic";
  for (const [op, adaptive, passes] of [
    ["judge", false, 1],
    ["judge", true, 2],
    ["defects", false, 2],
  ] as const) {
    const detail = { resolution: "high", "window-seconds": passes === 1 ? 0.25 : 30 };
    const request = {
      ...controls,
      inputs: { video, reference, storyboard },
      options: { preset, adaptive, action, ...detail },
    };
    const rest = await post(`/video/${op}`, request);
    const expected = quote(`video ${op}`, passes);
    expect(rest).toMatchObject({ status: 200, body: expected });
    expect(
      await tool("multix_video_qa", {
        ...controls,
        op,
        video,
        reference,
        storyboard,
        query: action,
        preset,
        options: { adaptive, ...detail },
      }),
    ).toMatchObject(expected);
  }
  expect(specs.size).toBe(0);
});

it("quotes one Helium batch plus every possible Decision pass over REST and MCP", async () => {
  const { post, tool, specs, add } = await setup();
  const video = `multix://media/${add("door.mp4")}@1`;
  for (const [op, options, passes] of [
    ["judge", { hybrid: true }, 1],
    ["judge", frameOptions, 33],
    ["judge", { ...frameOptions, adaptive: true }, 58],
    ["defects", frameOptions, 58],
  ] as const) {
    const expected = quote(`video ${op}`, passes, true);
    const rest = await post(`/video/${op}`, { ...controls, inputs: { video }, options });
    expect(rest).toMatchObject({ status: 200, body: expected });
    expect(await tool("multix_video_qa", { ...controls, op, video, options })).toMatchObject(
      expected,
    );
  }
  expect(specs.size).toBe(0);
});

it("rejects malformed frame questions and local rubrics before REST or MCP dispatch", async () => {
  const { post, tool, specs, add } = await setup();
  const video = `multix://media/${add("door.mp4")}@1`;
  for (const options of [
    { ...frameOptions, hybrid: false },
    { ...frameOptions, "frame-questions": "door,door" },
    { ...frameOptions, "frame-questions": "missing" },
    { ...frameOptions, "rubric-json": JSON.stringify({ door: questions.action }) },
    { ...frameOptions, "rubric-json": "invalid" },
    { hybrid: true, rubric: "local.json" },
  ]) {
    const rest = await post("/video/judge", { inputs: { video }, options });
    expect(rest).toMatchObject({ status: 400, body: { error: { code: "bad_request" } } });
    await tool("multix_video_qa", { op: "judge", video, options }, "INVALID_INPUT");
  }
  expect(specs.size).toBe(0);
});

it("refuses a Decision-only cap and forwards hybrid options at the combined ceiling", async () => {
  const { post, tool, specs, add } = await setup();
  const video = `multix://media/${add("door.mp4")}@1`;
  const decisions = 33 * DECISION_MAX_COST_USD;
  const options = frameOptions;
  const rest = (max_cost_usd: number) =>
    post("/video/judge", { inputs: { video }, options, max_cost_usd });
  const mcp = (max_cost_usd: number, error?: string) =>
    tool("multix_video_qa", { op: "judge", video, options, max_cost_usd }, error);
  expect(await rest(decisions)).toMatchObject({
    status: 400,
    body: { error: { reason: "BUDGET_EXCEEDED" } },
  });
  await mcp(decisions, "BUDGET_EXCEEDED");
  expect(specs.size).toBe(0);

  const ceiling = decisions + HELIUM_MAX_COST_USD;
  expect((await rest(ceiling)).status).toBe(200);
  expect(await mcp(ceiling)).toMatchObject({ job_id: expect.any(String) });
  expect(specs.size).toBe(2);
  for (const { argv } of specs.values()) {
    expect(argv).toEqual(
      expect.arrayContaining([
        "--hybrid",
        "--frame-questions=door",
        `--rubric-json=${frameOptions["rubric-json"]}`,
      ]),
    );
  }
});

it("submits one pinned job across retries and records the source before dispatch", async () => {
  const { post, specs, add, core, a } = await setup();
  const assetId = add("candidate.mp4");
  const video = `multix://media/${assetId}@1`;
  const body = {
    inputs: { video },
    options: { action: "open door" },
    max_cost_usd: DECISION_MAX_COST_USD,
    idempotency_key: "qa-shot-101",
  };
  const result = await post("/video/judge", body);
  expect(result.status).toBe(200);
  expect((await post("/video/judge", body)).body).toMatchObject({
    job_id: result.body.job_id,
    replayed: true,
  });
  expect(specs.size).toBe(1);
  const job = specs.get(result.body.job_id);
  expect(job?.argv.slice(0, 2)).toEqual(["video", "judge"]);
  expect(job?.argv).toContain("--action=open door");
  expect(job?.inputs).toHaveLength(1);
  expect(job?.env.GEMINI_API_KEY).toBeTruthy();
  expect(core(a.userId).api.run(result.body.job_id)?.inputs).toMatchObject([
    { input: "video", file: { assetId, version: 1 } },
  ]);
});

it("checks job, library and media permissions before film QA can start", async () => {
  const { post, a, specs, add } = await setup();
  const video = `multix://media/${add("take.mp4")}@1`;
  const body = { inputs: { video } };
  const noWrite = await a.key(["jobs", "library:read"]);
  const noRead = await a.key(["jobs"]);
  const noJobs = await a.key(["library:read", "library:write"]);
  for (const key of [noWrite, noRead, noJobs]) {
    expect(await post("/video/judge", body, key)).toMatchObject({
      status: 403,
      body: { error: { code: "insufficient_scope" } },
    });
  }
  const image = `multix://media/${add("still.png")}@1`;
  expect(await post("/video/defects", { ...controls, inputs: { video: image } })).toMatchObject({
    status: 422,
    body: { error: { code: "incompatible_media" } },
  });
  expect(specs.size).toBe(0);
});
