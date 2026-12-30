/** Making a file again: a new version after the normal checks, and nothing filled in by guess. */

import { describe, expect, it } from "vitest";
import { RemoteLibrary } from "../../src/media-library/remote-library.js";
import { COMMAND_POLICIES } from "../src/jobs/cli-command-policy.js";
import { SETTINGS } from "./library-helpers.js";
import { READ } from "./library-rest.js";
import { BUDGETS, RUNS, send } from "./library-runs.js";
import { lineageSetup, sha } from "./lineage-setup.js";
import { authorizeAndGetToken, mcpCall, registerClient } from "./oauth-harness.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;
const OMNI = "gemini-omni-1.2-flash";
const media = (id: string, version?: number) =>
  `multix://media/${id}${version ? `@${version}` : ""}`;
const codes = (body: Json) => body.problems.map((p: Json) => [p.code, p.field, p.blocking]);

async function setup() {
  const w = await lineageSetup();
  const ref = w.add("ref.png", { sha256: sha("a") });
  const first = await w.start({ ...w.image, inputs: { ref: media(ref) } });
  const [fox = ""] = await w.finish(first, ["fox.png"], { costUsd: 0.04 });
  const preview = async (id: string, body: object = {}) =>
    (await w.post(`/library/assets/${id}/rerun-preview`, body)).body;
  const rerun = (id: string, body: object = {}, as?: string) =>
    w.post(`/library/assets/${id}/rerun`, { wait_seconds: 0, ...body }, as);
  /** What a provider lists now, as the last read kept it. */
  const listing = (...items: object[]) => {
    const at = new Date().toISOString();
    return w.env.ACCOUNTS_KV.put(
      "discovery:v1:snapshot-atlas",
      JSON.stringify({
        schema: "multix.snapshot/v1",
        source: "atlas",
        source_url: "https://api.atlascloud.ai/api/v1/models",
        source_kind: "provider_api",
        fetched_at: at,
        revision: "r1",
        items,
        requests: 1,
        duration_ms: 1,
        changes: [],
      }),
    );
  };
  return { ...w, ref, first, fox, preview, rerun, listing };
}

describe("rerun", () => {
  it("shows the same request first, then makes a new version and keeps the old one", async () => {
    const w = await setup();
    const started = w.specs.size;
    const shown = await w.preview(w.fox, { options: { seed: 8 } });
    expect(shown).toMatchObject({
      file: { id: w.fox, version: 1, ref: media(w.fox, 1) },
      ready: true,
      problems: [],
      request: {
        command: "atlas image-to-image",
        options: { ...w.image.options, seed: 8 },
        inputs: { ref: media(w.ref, 1) },
      },
      estimate: { status: "unknown" },
    });
    expect(w.specs.size).toBe(started);

    const { status, body } = await w.rerun(w.fox, { options: { seed: 8 } });
    expect(status).toBe(200);
    const spec = w.specs.get(body.job_id);
    expect(spec?.argv).toEqual(expect.arrayContaining(["--seed=8"]));
    const made = await w.finish(body.job_id, ["fox.png", "mask.png"], { costUsd: 0.05 });
    expect(made[0]).toBe(w.fox);
    expect(made[1]).not.toBe(w.fox);

    const { current_version, versions } = (await w.call(`/library/assets/${w.fox}/versions`)).body;
    expect(current_version).toBe(2);
    expect(versions.map((v: Json) => [v.version, v.origin.run_id, v.origin.run_cost_usd])).toEqual([
      [2, body.job_id, 0.05],
      [1, w.first, 0.04],
    ]);
    expect((await w.call(`/library/runs/${body.job_id}`)).body).toMatchObject({
      rerun_of: w.first,
      seed: 8,
    });
    // A reference that was pinned before still names the first version.
    const pinned = `/library/resolve?ref=${encodeURIComponent(media(w.fox, 1))}`;
    expect((await w.call(pinned)).body.asset.origin.run_id).toBe(w.first);
    // Going back only changes what is current.
    const back = await w.call(`/library/assets/${w.fox}`, send("PATCH", { version: 1 }));
    expect(back.body).toMatchObject({ version: 1, origin: { run_id: w.first } });
    expect(
      (await w.call(`/library/assets/${w.fox}`, send("PATCH", { version: 9 }))).body,
    ).toMatchObject({ error: { code: "version_not_found" } });
    expect((await w.call(`/library/assets/${w.fox}/versions`)).body.versions).toHaveLength(2);
  });

  it("does not put another type of file into the versions", async () => {
    const w = await setup();
    const { body } = await w.rerun(w.fox);
    const [made] = await w.finish(body.job_id, ["fox.webp"]);
    expect(made).not.toBe(w.fox);
    expect((await w.call(`/library/assets/${w.fox}/versions`)).body.versions).toHaveLength(1);
  });

  it("passes the price checks and budgets of any run before anything starts", async () => {
    const w = await setup();
    const id = await w.start({
      command: "gemini image-to-image",
      options: { prompt: "blue", model: "gemini-2.5-flash-image" },
      inputs: { ref: media(w.ref) },
    });
    const [blue = ""] = await w.finish(id, ["blue.png"], { costUsd: 0.04 });
    const before = w.specs.size;
    const shown = await w.preview(blue, { max_cost_usd: 0.001 });
    expect(shown.estimate).toMatchObject({ status: "estimated" });
    const over = await w.rerun(blue, { max_cost_usd: 0.001, cost_policy: "estimate" });
    expect(over).toMatchObject({ status: 400, body: { error: { reason: "BUDGET_EXCEEDED" } } });
    // A budget of the account counts too.
    const day = {
      name: "Day",
      scope: "account",
      period: "day",
      limitUsd: 0.01,
      mode: "block",
    };
    expect((await w.post("/budgets", day, await w.a.key(BUDGETS))).status).toBe(201);
    expect((await w.rerun(blue)).status).toBeGreaterThanOrEqual(400);
    expect(w.specs.size).toBe(before);
    expect((await w.call(`/library/assets/${blue}/versions`)).body.versions).toHaveLength(1);
    // The spend guard of an uncapped option, as for a run.
    expect(codes(await w.preview(w.fox, { options: { "num-images": null } }))).toEqual([
      ["budget_required", undefined, true],
    ]);
  });

  it("needs the scope to run commands; a preview only reads", async () => {
    const w = await setup();
    const reader = await w.a.key(READ);
    const shown = await w.post(`/library/assets/${w.fox}/rerun-preview`, {}, reader);
    expect(shown.body.ready).toBe(true);
    expect((await w.rerun(w.fox, {}, reader)).body.error.code).toBe("insufficient_scope");
    const editor = await w.a.key(["library:read", "library:write"]);
    expect((await w.rerun(w.fox, {}, editor)).body.error.code).toBe("insufficient_scope");
    expect(w.specs.size).toBe(1);
  });
});

describe("other clients", () => {
  it("get the same answers over MCP and through the CLI's client", async () => {
    const w = await setup();
    const { browser } = w.a;
    const token = await authorizeAndGetToken(browser, await registerClient(browser));
    const tool = async (name: string, args: object): Promise<Json> => {
      const answer = await mcpCall(browser, token, "tools/call", { name, arguments: args });
      const { structuredContent, isError, content } = ((await answer.json()) as Json).result;
      return isError ? content[0].text : structuredContent;
    };
    const cli = new RemoteLibrary("https://multix.example", await w.a.key(RUNS), ((
      input: string,
      init: RequestInit,
    ) => browser.request(input.slice("https://multix.example".length), init as never)) as never);

    const ref = media(w.fox);
    const library = (action: string, args: object = {}) =>
      tool("multix_library", { action, id: ref, ...args });
    expect(await library("lineage")).toEqual(await cli.lineage.graph(ref));
    expect(await library("uses")).toEqual(await cli.lineage.uses(ref));
    expect(await library("versions")).toEqual(await cli.lineage.versions(ref));
    expect(await library("run", { id: w.first })).toEqual(await cli.lineage.run(w.first));
    expect(await library("compare", { other: media(w.ref) })).toEqual(
      await cli.lineage.compare(ref, media(w.ref)),
    );
    const change = { options: { seed: 8 } };
    const { estimate: _at, ...shown } = await tool("multix_rerun", {
      id: ref,
      preview: true,
      ...change,
    });
    expect(await cli.lineage.rerunPreview(ref, change)).toMatchObject(shown);
    expect(shown.ready).toBe(true);
    expect(w.specs.size).toBe(1);

    const one = await tool("multix_rerun", { id: ref, preview: false, ...change });
    expect(one.job_id).toBeDefined();
    await w.finish(one.job_id, ["fox.png"]);
    const two = await cli.lineage.rerun(ref, change);
    await w.finish(two.job_id, ["fox.png"]);
    expect((await cli.lineage.versions(ref)).current_version).toBe(3);
    const back = await tool("multix_library_organize", {
      action: "edit",
      ids: [w.fox],
      changes: { version: 1 },
    });
    expect(back.changed).toBe(1);
    // The same result over MCP, on request only.
    const again = { ...w.image, inputs: { ref: media(w.ref) }, reuse: true };
    expect((await tool("multix_run", again)).reuse).toMatchObject({
      hit: true,
      from_run_id: w.first,
    });
    expect(await tool("multix_rerun", { id: media(w.ref), preview: false })).toContain("uploaded");
  });
});

describe("what cannot be repeated as it was", () => {
  it("is asked for when nobody recorded it", async () => {
    const w = await setup();
    const uploaded = await w.preview(w.ref);
    expect(uploaded).toMatchObject({ run: null, request: null, ready: false });
    expect(codes(uploaded)).toEqual([["origin_unknown", undefined, true]]);

    const old = w.add("old.png", {
      source: "generated",
      jobId: crypto.randomUUID(),
      command: "gemini generate",
      model: "gemini-2.5-flash-image",
    });
    const shown = await w.preview(old);
    expect(codes(shown)).toEqual([["parameters_unknown", undefined, true]]);
    expect(shown.run).toMatchObject({ parameters_known: false, prompt: null, options: null });
    const refused = await w.rerun(old);
    expect(refused).toMatchObject({ status: 409, body: { error: { code: "rerun_blocked" } } });
    expect(refused.body.error.message).toContain("not recorded");
    // The model of the file is no parameter either: the command would pick today's.
    expect(codes(await w.preview(old, { options: { prompt: "a cat" } }))).toEqual([
      ["settings_unknown", undefined, false],
      ["model_unknown", "options.model", true],
    ]);
    const given = { options: { prompt: "a cat", model: "gemini-2.5-flash-image" } };
    expect((await w.preview(old, given)).ready).toBe(true);
    expect((await w.rerun(old, given)).status).toBe(200);
  });

  it("is an unrecorded model that the command would now replace with its default", async () => {
    const w = await setup();
    await w.call(
      "/provider-keys",
      send("PATCH", { keys: { OPENAI_API_KEY: "openai-test-value" } }),
    );
    const old = w.add("old.png", {
      source: "generated",
      jobId: crypto.randomUUID(),
      command: "openai generate",
      model: "gpt-image-1",
    });
    const prompt = { options: { prompt: "a cat" } };
    const shown = await w.preview(old, prompt);
    expect(shown).toMatchObject({ ready: false });
    expect(codes(shown)).toEqual([
      ["settings_unknown", undefined, false],
      ["model_unknown", "options.model", true],
    ]);
    expect(shown.problems[1].message).toContain("gpt-image-1");
    const before = w.specs.size;
    expect((await w.rerun(old, prompt)).body.error.code).toBe("rerun_blocked");
    expect(w.specs.size).toBe(before);

    const named = { options: { prompt: "a cat", model: "gpt-image-1" } };
    expect(codes(await w.preview(old, named)).filter(([, , blocking]: Json) => blocking)).toEqual(
      [],
    );
    const { body } = await w.rerun(old, named);
    expect(w.specs.get(body.job_id)?.argv).toContain("--model=gpt-image-1");
  });

  it("is a model this server picks itself, once it is not the one that ran", async () => {
    const w = await setup();
    const prompt = { options: { prompt: "a cat" } };
    const refused = async (id: string, was: string) => {
      const before = w.specs.size;
      const shown = await w.preview(id, prompt);
      const blocking = shown.problems.filter((p: Json) => p.blocking);
      expect(shown.ready).toBe(false);
      expect(blocking).toMatchObject([{ code: "model_unknown", field: "options.model" }]);
      expect(blocking[0].message).toContain(was);
      expect(blocking[0].message).toContain(OMNI);
      expect((await w.rerun(id, prompt)).body.error.code).toBe("rerun_blocked");
      expect(w.specs.size).toBe(before);
      expect((await w.preview(id, { options: { ...prompt.options, model: OMNI } })).ready).toBe(
        true,
      );
    };
    const veo = w.add("veo.mp4", {
      source: "generated",
      jobId: crypto.randomUUID(),
      command: "gemini generate-video",
      model: "veo-3.1-generate-preview",
    });
    await refused(veo, "veo-3.1-generate-preview");

    // A recorded run repeats while the server's model is the same, and stops once it changed.
    const policy = COMMAND_POLICIES["gemini generate-video"] as { forced: { model: string } };
    const { forced } = policy;
    try {
      policy.forced = { model: "gemini-omni-1.1-flash" };
      const id = await w.start({ command: "gemini generate-video", ...prompt });
      const [clip = ""] = await w.finish(id, ["clip.mp4"]);
      expect(await w.preview(clip)).toMatchObject({ ready: true, problems: [] });
      policy.forced = forced;
      const shown = await w.preview(clip);
      expect(codes(shown)).toEqual([["model_unknown", "options.model", true]]);
      expect(shown.problems[0].message).toMatch(/gemini-omni-1\.1-flash.*gemini-omni-1\.2-flash/);
    } finally {
      policy.forced = forced;
    }
  });

  it("is a model the provider retired or will retire, never another one instead", async () => {
    const w = await setup();
    const model = {
      id: "atlas:bytedance/seedream-v4.5/edit",
      provider: "atlas",
      model_id: "bytedance/seedream-v4.5/edit",
      name: "Seedream",
      status: "active",
      tasks: [],
    };
    await w.listing({ ...model, id: "atlas:other", model_id: "other" });
    const gone = await w.preview(w.fox);
    expect(codes(gone)).toEqual([["model_retired", "options.model", true]]);
    expect(gone.request.options.model).toBe("bytedance/seedream-v4.5/edit");
    expect((await w.rerun(w.fox)).body.error.code).toBe("rerun_blocked");

    await w.listing({ ...model, retires_at: "2020-01-02T00:00:00Z", replacement: "seedream-v5" });
    const retired = await w.preview(w.fox);
    expect(codes(retired)).toEqual([["model_retired", "options.model", true]]);
    expect(retired.problems[0].message).toContain("seedream-v5");

    await w.listing({ ...model, retires_at: "2999-01-02T00:00:00Z" });
    expect(await w.preview(w.fox)).toMatchObject({
      ready: true,
      problems: [{ code: "model_deprecated", blocking: false }],
    });
    expect(w.specs.size).toBe(1);
  });

  it("is a value that was cut out, a missing key or an input that is gone", async () => {
    const w = await setup();
    const link = "https://cdn.example.com/in.png?sig=1";
    const id = await w.start({
      ...w.image,
      options: { ...w.image.options, prompt: "atlas-test-value-1" },
      inputs: { ref: link },
    });
    const [file = ""] = await w.finish(id, ["x.png"]);
    expect(codes(await w.preview(file)).sort()).toEqual([
      ["parameter_redacted", "inputs.ref", true],
      ["parameter_redacted", "options.prompt", true],
    ]);
    const fixed = { options: { prompt: "again" }, inputs: { ref: media(w.ref) } };
    expect((await w.preview(file, fixed)).ready).toBe(true);

    w.s3.objects.delete(`${SETTINGS.bucket}/${w.core(w.a.userId).api.get(w.ref)?.key}`);
    expect(codes(await w.preview(w.fox))).toEqual([["input_unavailable", undefined, true]]);
    await w.call("/provider-keys", send("PATCH", { keys: { ATLASCLOUD_API_KEY: null } }));
    expect(codes(await w.preview(file, fixed))[0]?.[0]).toBe("key_missing");
  });
});
