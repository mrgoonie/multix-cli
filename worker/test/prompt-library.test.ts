/** The prompt library: REST, MCP, saving a hosted extraction, and backup values. */

import { describe, expect, it } from "vitest";
import type { JobView } from "../src/jobs/job-protocol.js";
import type { JobToolsContext } from "../src/jobs/job-runner.js";
import { JobStore } from "../src/jobs/job-store.js";
import { checkValues } from "../src/library/snapshot-values.js";
import { PromptService } from "../src/prompts/prompt-service.js";
import { fakeKv } from "./fake-kv.js";
import { callTool, fullEnv } from "./helpers.js";
import { world } from "./library-helpers.js";
import { READ, librarySetup } from "./library-rest.js";

const RECIPE = {
  format: 1,
  title: "Neon street portrait",
  summary: "Rainy night, neon light",
  kind: "prompt",
  modality: "image",
  style: { lighting: "neon rim light" },
  variables: [{ name: "subject", description: "who", default: "a courier" }],
  prompts: [{ target: "generic", prompt: "{subject} in a rainy neon street" }],
  facets: { styles: ["Cyberpunk"], use_cases: ["poster"], techniques: [], moods: ["moody"] },
  models: ["gemini-2.5-flash-image"],
  language: "en",
  tags: ["night"],
  source: {
    type: "url",
    platform: "X",
    url: "https://media.example.com/a.png?X-Amz-Signature=abc&X-Amz-Date=1",
    fetched_at: "2026-12-30T00:00:00Z",
  },
};

const post = (body: unknown, method = "POST") => ({ method, body: JSON.stringify(body) });

describe("prompt REST API", () => {
  it("saves, searches, changes and deletes without a storage bucket", async () => {
    const w = await librarySetup();
    const { call, key } = w.a;
    const created = await call("/prompts", post({ recipe: RECIPE }));
    expect(created.status).toBe(201);
    const { id, recipe } = created.body;
    expect(id).toMatch(/^prm_[0-9a-f]{32}$/);
    expect(recipe.facets.styles).toEqual(["cyberpunk"]);
    expect(recipe.source.url).toBe("https://media.example.com/a.png");

    const query =
      "q=neon%20courier&style=Cyberpunk&modality=image&mood=moody&tag=night&platform=x&model=gemini-2.5-flash-image";
    expect((await call(`/prompts?q=rainy&${query.slice(query.indexOf("&") + 1)}`)).body.total).toBe(
      1,
    );
    expect((await call("/prompts?style=noir")).body).toMatchObject({ total: 0, prompts: [] });
    expect((await call("/prompts?bogus=1")).status).toBe(400);

    const changed = await call(
      `/prompts/${id}`,
      post({ recipe: { title: "Renamed" }, examples: ["https://example.com/x.png"] }, "PATCH"),
    );
    expect(changed.body.recipe).toMatchObject({ title: "Renamed", summary: RECIPE.summary });
    expect(changed.body.examples).toEqual(["https://example.com/x.png"]);
    expect((await call("/prompts?q=renamed")).body.total).toBe(1);

    const reader = await key(READ);
    expect((await call(`/prompts/${id}`, {}, reader)).status).toBe(200);
    expect((await call(`/prompts/${id}`, { method: "DELETE" }, reader)).status).toBe(403);
    expect((await call("/prompts", post({ recipe: RECIPE }), reader)).status).toBe(403);

    const other = await w.account({ id: 2, login: "hubot" });
    expect((await other.call(`/prompts/${id}`)).status).toBe(404);
    expect((await other.call("/prompts")).body.total).toBe(0);

    expect((await call(`/prompts/${id}`, { method: "DELETE" })).body).toEqual({
      deleted: true,
      id,
    });
    expect((await call(`/prompts/${id}`)).status).toBe(404);
  });

  it("refuses what is not a recipe or is too large", async () => {
    const { a } = await librarySetup();
    const bad = async (recipe: unknown) => (await a.call("/prompts", post({ recipe }))).status;
    expect(await bad({ ...RECIPE, prompts: [] })).toBe(400);
    expect(await bad({ ...RECIPE, kind: "other" })).toBe(400);
    const long = Array.from({ length: 12 }, (_, i) => ({
      target: i ? `m${i}` : "generic",
      prompt: "x".repeat(7000),
    }));
    expect(await bad({ ...RECIPE, prompts: long })).toBe(400);
    expect((await a.call("/prompts", post({ recipe: RECIPE, job_id: "x" }))).status).toBe(400);
  });
});

function jobs(userId: string, view: JobView): JobToolsContext {
  return {
    userId,
    keys: { GEMINI_API_KEY: "AIza-gemini-secret-value-1234" },
    store: new JobStore(fakeKv()),
    backend: { start: async () => view, status: async () => view, cancel: async () => view },
    r2Settings: async () => null,
  } as unknown as JobToolsContext;
}

const done = (stdout: string, promptResult?: string): JobView => ({
  status: "succeeded",
  createdAt: 0,
  result: { status: "succeeded", exitCode: 0, stdout, stderrTail: "", outputs: [], promptResult },
});

describe("saving a hosted extraction", () => {
  const JOB = "11111111-2222-4333-8444-555555555555";
  const envelope = JSON.stringify({ schema: "multix.result/v1", ok: true, data: RECIPE });
  const save = async (view: JobView, command = "prompt extract", owner = "u1") => {
    const prompts = new PromptService(world().namespace.getByName("u1"));
    const context = jobs("u1", view);
    await context.store.create(JOB, { userId: owner, command, createdAt: 0 });
    return { prompts, context, saved: prompts.saveJob(context, JOB) };
  };

  it("stores the printed recipe once, from the whole output or from stdout", async () => {
    for (const view of [done("cut…[truncated]", envelope), done(JSON.stringify(RECIPE))]) {
      const { prompts, context, saved } = await save(view);
      const first = await saved;
      expect(first).toMatchObject({ created: true, entry: { recipe: { title: RECIPE.title } } });
      const again = await prompts.saveJob(context, JOB);
      expect(again).toMatchObject({ created: false, entry: { id: first.entry.id } });
    }
  });

  it("refuses another account's job, another command, a failed job and cut output", async () => {
    await expect((await save(done(envelope), "prompt extract", "u2")).saved).rejects.toThrow(
      "Job not found",
    );
    await expect((await save(done(envelope), "gemini generate")).saved).rejects.toThrow(
      "prompt extract",
    );
    await expect((await save({ status: "failed", createdAt: 0 })).saved).rejects.toThrow("failed");
    await expect((await save(done('{"format":1'))).saved).rejects.toThrow("complete prompt recipe");
  });
});

describe("multix_prompts", () => {
  it("saves, searches and renders", async () => {
    const env = fullEnv();
    const deps = { prompts: new PromptService(world().namespace.getByName("u1")) };
    const call = async (args: Record<string, unknown>) =>
      (await callTool(env, "multix_prompts", args, deps)).structuredContent;
    const { entry } = await call({ action: "save", recipe: RECIPE });
    const found = await call({ action: "search", q: "neon" });
    expect(found.prompts).toEqual([expect.objectContaining({ id: entry.id, title: RECIPE.title })]);
    expect(found.prompts[0].prompts).toBeUndefined();
    expect(
      await call({ action: "render", id: entry.id, variables: { subject: "a fox" } }),
    ).toMatchObject({ target: "generic", prompt: "a fox in a rainy neon street" });
    expect((await call({ action: "get", id: "prm_00" })).error.code).toBe("not_found");
  });
});

it("a backup row that is not a recipe is refused", () => {
  const part = (json: string) => ({ table: "prompts", columns: ["recipe_json"], rows: [[json]] });
  expect(() => checkValues(part(JSON.stringify(RECIPE)))).not.toThrow();
  expect(() => checkValues(part('{"title":"x"}'))).toThrow();
});
