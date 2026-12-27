/** Price-only requests exercise the actual job preflight without sending a provider request. */

import { expect, it } from "vitest";
import { DECISION_MAX_COST_USD } from "../../src/providers/gemini/decisions.js";
import { runsSetup, send } from "./library-runs.js";
import { authorizeAndGetToken, mcpCall, registerClient } from "./oauth-harness.js";

const questions = { action: { type: "noul", instructions: "Does the child open a door?" } };
const text = "The child opens a door.";
const controls = { estimate: true, max_cost_usd: DECISION_MAX_COST_USD };

async function setup() {
  const w = await runsSetup();
  const { browser } = w.a;
  const token = await authorizeAndGetToken(browser, await registerClient(browser));
  const tool = async (name: string, args: object) => {
    const response = await mcpCall(browser, token, "tools/call", { name, arguments: args });
    const { result } = (await response.json()) as {
      result: { isError?: boolean; structuredContent: unknown };
    };
    expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
    return result.structuredContent;
  };
  const post = (path: string, body: object, as?: string) => w.call(path, send("POST", body), as);
  return { ...w, post, tool };
}

function quote(command: string, passes: number) {
  return {
    estimate_only: true,
    command,
    estimate: {
      provider: "gemini",
      model: "gemini-decision-2",
      upper_bound: "proven",
      high_usd: passes * DECISION_MAX_COST_USD,
      units: { requests: { high: passes } },
    },
    budget: { ok: passes === 1 },
  };
}

it("prices text-only Decisions identically over REST and MCP without dispatching a job", async () => {
  const { post, tool, specs } = await setup();
  const body = { ...controls, options: { text, questions: JSON.stringify(questions) } };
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
    const request = {
      ...controls,
      inputs: { video, reference, storyboard },
      options: { preset, adaptive, action },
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
        options: { adaptive },
      }),
    ).toMatchObject(expected);
  }
  expect(specs.size).toBe(0);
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
