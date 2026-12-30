/** The prompt library: REST, MCP, saving a hosted extraction, and backup values. */

import { describe, expect, it } from "vitest";
import type { JobView } from "../src/jobs/job-protocol.js";
import type { JobToolsContext } from "../src/jobs/job-runner.js";
import { JobStore } from "../src/jobs/job-store.js";
import { checkValues } from "../src/library/snapshot-values.js";
import { PromptService } from "../src/prompts/prompt-service.js";
import { OWNER, aiSetup } from "./ai-setup.js";
import { embedded } from "./embedding-answers.js";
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
    // Only the first 32 words count: Durable Object SQLite refuses very deep expressions.
    const long = `${"neon ".repeat(32)}nowhere`;
    expect((await call(`/prompts?q=${encodeURIComponent(long)}`)).body.total).toBe(1);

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

describe("search by meaning", () => {
  const entry = (title: string, prompt: string) => ({
    ...RECIPE,
    title,
    summary: "",
    style: {},
    tags: [],
    variables: [],
    facets: { styles: [], use_cases: [], techniques: [], moods: [] },
    source: { type: "manual", fetched_at: "2026-12-30T00:00:00Z" },
    prompts: [{ target: "generic", prompt }],
  });
  const RUN = { work: "embed", prompts: true, max_usd: 0.1 };

  async function setup() {
    const w = await aiSetup();
    w.state.respond = embedded;
    const prompts = new PromptService(w.namespace.getByName(OWNER));
    const fox = (await prompts.create({ recipe: entry("Red fox", "a fox at dawn") })).entry.id;
    const beach = (await prompts.create({ recipe: entry("Calm", "a quiet beach") })).entry.id;
    const prepare = async () => {
      const job = await w.ai.start(RUN, "rest");
      await w.settle();
      return w.ai.job(job.id);
    };
    const find = (q: string, more: object = {}) => prompts.searchByMeaning({ q, ...more }, "rest");
    const vectors = () =>
      w.core.index.sql
        .exec<{ prompt_id: string }>("SELECT prompt_id FROM prompt_embeddings")
        .map((row) => row.prompt_id)
        .sort();
    const allowAll = () => w.allow({ semanticSearch: true, content: ["details", "prompt"] });
    return { ...w, prompts, fox, beach, prepare, find, vectors, allowAll };
  }

  it("sends nothing while it is off or nothing is prepared, and words answer", async () => {
    const w = await setup();
    expect(await w.find("fox")).toMatchObject({
      by: "words",
      fallback: { reason: "off" },
      results: [{ entry: { id: w.fox }, score: null, words: true }],
      cost_usd: 0,
    });
    await expect(w.ai.start(RUN, "rest")).rejects.toThrow("turned off");
    w.allowAll();
    expect(await w.find("fox")).toMatchObject({ fallback: { reason: "not_prepared" } });
    expect(w.sent).toEqual([]);
    expect(w.runs()).toEqual([]);
  });

  it("prepares within the agreed amount, finds by meaning and keeps the search", async () => {
    const w = await setup();
    w.allowAll();
    const preview = await w.ai.preview({ work: "embed", prompts: true });
    expect(preview).toMatchObject({ prompts: true, files: 2, can_start: true });
    expect(w.sent).toEqual([]);
    expect(await w.prepare()).toMatchObject({ prompts: true, counts: { done: 2 } });
    expect((await w.ai.status()).search.prompts).toEqual({ prepared: 2, total: 2 });
    expect(await w.ai.preview({ work: "embed", prompts: true })).toMatchObject({
      files: 0,
      skipped: { done: 2 },
    });

    const found = await w.find("thú hoang");
    expect(found).toMatchObject({ by: "meaning", compared: 2, not_compared: 0 });
    expect(found.results[0]).toMatchObject({ entry: { id: w.fox }, words: false });
    const requests = w.sent.length;
    expect(await w.find("thú hoang")).toMatchObject({ by: "meaning", cost_usd: 0 });
    expect(w.sent.length).toBe(requests);
    expect(w.runs().map((run) => run.command)).toContain("library-ai search");

    // A spent budget leaves words.
    w.allow({ semanticSearch: true, content: ["details", "prompt"], monthlyBudgetUsd: 1e-12 });
    expect(await w.find("winter")).toMatchObject({ fallback: { reason: "budget" } });
    expect(w.sent.length).toBe(requests);
  });

  it("sends the prompts themselves only when allowed", async () => {
    const w = await setup();
    w.allow({ semanticSearch: true, content: ["details"] });
    const { sample } = await w.ai.preview({ work: "embed", prompts: true });
    expect(sample?.text).not.toContain("quiet beach");
  });

  it("forgets numbers with edits, deletes and settings", async () => {
    const w = await setup();
    w.allowAll();
    await w.prepare();
    await w.prompts.update(w.fox, { examples: ["https://example.com/x.png"] });
    expect(w.vectors()).toEqual([w.beach, w.fox].sort());
    await w.prompts.update(w.fox, { recipe: { title: "Snow" } });
    expect(w.vectors()).toEqual([w.beach]);
    expect(await w.ai.preview({ work: "embed", prompts: true })).toMatchObject({ files: 1 });
    await w.prompts.remove(w.beach);
    expect(w.vectors()).toEqual([]);

    await w.prepare();
    w.allow({ semanticSearch: true, content: ["details"] });
    expect(w.vectors()).toEqual([]);
    await w.prepare();
    w.allow({ semanticSearch: false });
    expect(w.vectors()).toEqual([]);
  });

  it("is a POST that needs the library:ai and library:read scopes", async () => {
    const { a } = await librarySetup();
    await a.call("/prompts", post({ recipe: RECIPE }));
    const writer = await a.key([...READ, "library:write"]);
    expect((await a.call("/prompts/search", post({ q: "neon" }), writer)).status).toBe(403);
    const sender = await a.key(["library:ai"]);
    expect((await a.call("/prompts/search", post({ q: "neon" }), sender)).status).toBe(403);
    const allowed = await a.key(["library:ai", "library:read"]);
    const found = await a.call("/prompts/search", post({ q: "neon" }), allowed);
    expect(found.body).toMatchObject({ by: "words", fallback: { reason: "off" } });
    expect((await a.call("/prompts/search", post({ q: "x", offset: 1 }), allowed)).status).toBe(
      400,
    );
  });
});
