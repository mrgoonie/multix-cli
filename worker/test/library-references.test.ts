/** Library files as inputs of runs: references, aliases, pinned versions and refusals. */

import { describe, expect, it } from "vitest";
import { mediaKindsOf, takesMediaLink } from "../../src/media-library/media-input-kinds.js";
import { limitsFrom } from "../src/config.js";
import { DEFAULT_JOB_CAPS } from "../src/jobs/account-job-quota.js";
import { CLI_CATALOG } from "../src/jobs/cli-catalog.js";
import { EXCLUDED_COMMANDS, policyFor } from "../src/jobs/cli-command-policy.js";
import { JobStore, durableJobBackend } from "../src/jobs/job-store.js";
import { prepareRun } from "../src/jobs/run-argv-builder.js";
import { withPinnedMedia, withSignedMedia } from "../src/jobs/run-media.js";
import type { AccountLibraryStub } from "../src/library/account-library.js";
import type { ObjectRecord } from "../src/library/library-types.js";
import { MediaResolver } from "../src/library/media-resolver.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { WorkflowManager } from "../src/skills/workflow-manager.js";
import { WORKFLOW_FILE } from "../src/skills/workflow-manifest.js";
import { fakeNamespace, fakeQuotaNamespace } from "./fake-job-bindings.js";
import { fakeKv } from "./fake-kv.js";
import { fullEnv } from "./helpers.js";
import { OTHER_BUCKET, SETTINGS, connect } from "./library-helpers.js";
import { librarySetup } from "./library-rest.js";
import { authorizeAndGetToken, mcpCall, registerClient } from "./oauth-harness.js";
import { fakeRegistries, skillFiles } from "./skills-helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON of several clients, compared as data
type Json = any;
const RUNS = ["account", "jobs", "library:read", "library:write"];
const send = (method: string, body: object) => ({ method, body: JSON.stringify(body) });

async function setup() {
  const { namespace, specs } = fakeNamespace();
  const w = await librarySetup({
    MULTIX_JOBS: namespace,
    MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
  });
  const { a } = w;
  await a.connect(SETTINGS);
  const key = await a.key(RUNS);
  const call = (path: string, init: RequestInit = {}, as = key) => a.call(path, init, as);
  await call("/provider-keys", send("PATCH", { keys: { GEMINI_API_KEY: "AIza-test-value-1" } }));
  const bindingId = (await storageBindingOf(SETTINGS)).id;
  /** A stored file; every one has its own object. */
  const add = (name: string, extra: Partial<ObjectRecord> = {}, account = a.userId) => {
    const key = extra.key ?? `multix/files/${specs.size}-${Math.random()}/${name}`;
    w.s3.seed(`${SETTINGS.bucket}/${key}`, name);
    return w.core(account).index.record({
      bindingId,
      key,
      name,
      source: "uploaded",
      bytes: name.length,
      storedAt: 1_700_000_000_000,
      ...extra,
    }).assetId;
  };
  const project = async (name: string): Promise<string> =>
    (await call("/library/projects", send("POST", { name }))).body.id;
  const edit = (id: string, changes: object) =>
    call(`/library/assets/${id}`, send("PATCH", changes));
  const run = (ref: unknown, extra: object = {}, as = key) =>
    call(
      "/jobs",
      send("POST", {
        command: "gemini image-to-image",
        options: { prompt: "make it blue" },
        inputs: { ref },
        ...extra,
      }),
      as,
    );
  const resolver = async (mayRead = true) =>
    new MediaResolver({
      index: w.namespace.getByName(a.userId) as AccountLibraryStub,
      storage: () => connect(w.settings.get(a.userId) ?? null, w.s3.fetch),
      mayRead,
    });
  return { ...w, specs, call, add, project, edit, run, resolver };
}

describe("aliases", () => {
  it("names a file inside its project, spelled the way references are", async () => {
    const { add, project, edit, call } = await setup();
    const id = add("hero.png");
    expect((await edit(id, { alias: "hero" })).body.error.code).toBe("alias_needs_project");

    const summer = await project("Chiến dịch Hè 2026");
    const named = await edit(id, { project_id: summer, alias: "Hero Shot" });
    expect(named.body).toMatchObject({
      alias: "hero-shot",
      alias_ref: "@chien-dich-he-2026/hero-shot",
    });
    for (const ref of [
      "@chien-dich-he-2026/hero-shot",
      `@${summer}/hero-shot`,
      `multix://media/${id}`,
      `multix://media/${id}@1`,
    ]) {
      const found = await call(`/library/resolve?ref=${encodeURIComponent(ref)}`);
      expect(found.body).toMatchObject({
        ref,
        pinned_ref: `multix://media/${id}@1`,
        asset: { id },
      });
    }
    expect((await call("/library/resolve?ref=@chien-dich-he-2026/nope")).status).toBe(404);
    expect((await call("/library/resolve?ref=hero-shot")).body.error.code).toBe("bad_request");
  });

  it("is unique in a project, moves with the file and never lands on a taken one", async () => {
    const { add, project, edit } = await setup();
    const [one, two] = [add("one.png"), add("two.png")];
    const [red, blue] = [await project("Red"), await project("Blue")];
    await edit(one, { project_id: red, alias: "hero" });
    await edit(two, { project_id: red });
    expect((await edit(two, { alias: "HERO" })).body.error.code).toBe("alias_taken");
    // The same alias is free in another project, and then the file cannot come back with it.
    expect((await edit(two, { project_id: blue, alias: "hero" })).body.alias_ref).toBe(
      "@blue/hero",
    );
    expect((await edit(two, { project_id: red })).body.error.code).toBe("alias_taken");
    expect((await edit(one, { project_id: blue })).body.error.code).toBe("alias_taken");
    expect((await edit(two, { alias: "cover" })).body.alias).toBe("cover");
    expect((await edit(two, { project_id: red })).body.alias_ref).toBe("@red/cover");
    expect((await edit(two, { project_id: null })).body).toMatchObject({
      alias: null,
      alias_ref: null,
    });
    expect((await edit(one, { alias: null })).body).toMatchObject({ alias: null, project: "Red" });
  });

  it("refuses an alias of two projects that are written alike, unless one is named by id", async () => {
    const { add, project, edit, run, specs } = await setup();
    const [one, two] = [add("one.png"), add("two.png")];
    const [first, second] = [await project("Summer Sale"), await project("summer-sale")];
    await edit(one, { project_id: first, alias: "hero" });
    await edit(two, { project_id: second, alias: "hero" });
    const refused = await run("@summer-sale/hero");
    expect(refused).toMatchObject({
      status: 409,
      body: { error: { code: "ambiguous_reference" } },
    });
    expect(specs.size).toBe(0);
    const chosen = await run(`@${second}/hero`);
    expect(chosen.body.media_inputs).toMatchObject([{ asset_id: two }]);
  });
});

describe("references in a run", () => {
  it("gives the job a short-lived link to the pinned version, and nobody else", async () => {
    const { add, project, edit, run, specs, s3, call } = await setup();
    const id = add("hero shot.png");
    await edit(id, { project_id: await project("Summer"), alias: "hero" });
    const prompt = `like @summer/hero and multix://media/${id}`;
    for (const ref of [`multix://media/${id}`, "@summer/hero"]) {
      const { status, body } = await run(ref, { options: { prompt } });
      expect(status).toBe(200);
      expect(body.media_inputs).toEqual([
        {
          input: "ref",
          ref,
          pinned_ref: `multix://media/${id}@1`,
          asset_id: id,
          version: 1,
          name: "hero shot.png",
        },
      ]);
      expect(JSON.stringify(body)).not.toContain("X-Amz");
      const spec = specs.get(body.job_id);
      // A prompt is text: what looks like a reference in it is left alone.
      expect(spec?.argv).toContain(`--prompt=${prompt}`);
      expect(spec?.argv).toContain("--ref=in/0-hero_shot.png");
      const [input] = spec?.inputs ?? [];
      expect(input?.path).toBe("in/0-hero_shot.png");
      expect(new URL(input?.url ?? "").searchParams.get("X-Amz-Expires")).toBe("3600");
      expect(await (await s3.fetch(input?.url ?? "")).text()).toBe("hero shot.png");
    }
    expect((await call(`/library/assets/${id}`)).body.last_used_at).not.toBeNull();
  });

  it("works the same over MCP", async () => {
    const { add, specs, a } = await setup();
    const id = add("hero.png");
    const token = await authorizeAndGetToken(a.browser, await registerClient(a.browser));
    const tool = async (name: string, args: object): Promise<Json> => {
      const answer = await mcpCall(a.browser, token, "tools/call", { name, arguments: args });
      return ((await answer.json()) as Json).result;
    };
    const args = { command: "gemini image-to-image", options: { prompt: "blue" } };
    const ref = `multix://media/${id}`;
    const { structuredContent } = await tool("multix_run", { ...args, inputs: { ref: [ref] } });
    expect(structuredContent).toMatchObject({
      status: "succeeded",
      media_inputs: [{ asset_id: id, version: 1 }],
    });
    expect(specs.get(structuredContent.job_id)?.inputs).toHaveLength(1);
    const refused = await tool("multix_run", {
      ...args,
      inputs: { ref: `multix://media/med_${"0".repeat(32)}` },
    });
    expect(refused.isError).toBe(true);
    expect(specs.size).toBe(1);
  });

  it("puts a link into an option that takes a media URL", async () => {
    const { add, resolver, s3 } = await setup();
    const id = add("frame.png");
    const media = await resolver();
    const pinned = await withPinnedMedia(
      { command: "fal video", args: ["waves"], options: { "image-url": `multix://media/${id}` } },
      media,
    );
    const prepared = prepareRun(pinned, limitsFrom(fullEnv()));
    // Until it runs, only the pinned reference is kept.
    expect(prepared.argv).toContain(`--image-url=multix://media/${id}@1`);
    const { argv } = await withSignedMedia(prepared, media);
    const link = argv.find((arg) => arg.startsWith("--image-url="))?.slice("--image-url=".length);
    expect(await (await s3.fetch(link ?? "")).text()).toBe("frame.png");
  });

  it("keeps the version it named at submission, whatever is renamed before it starts", async () => {
    const { add, project, edit, resolver, s3 } = await setup();
    const [before, after] = [add("before.png"), add("after.png")];
    const summer = await project("Summer");
    await edit(before, { project_id: summer, alias: "hero" });
    const media = await resolver();
    const request = { command: "gemini image-to-image", options: { prompt: "x" } };
    const waiting = prepareRun(
      await withPinnedMedia({ ...request, inputs: { ref: "@summer/hero" } }, media),
      limitsFrom(fullEnv()),
    );
    await edit(before, { alias: "old-hero" });
    await edit(after, { project_id: summer, alias: "hero" });
    const { inputs } = await withSignedMedia(waiting, media);
    expect(await (await s3.fetch(inputs[0]?.url ?? "")).text()).toBe("before.png");
    // A new run reads what the alias names now.
    const [now] = await media.resolve([{ ref: "@summer/hero", where: "ref", kinds: ["image"] }]);
    expect(now?.id).toBe(after);
  });
});

describe("references in a workflow", () => {
  const steps = [
    {
      id: "blue",
      command: "gemini image-to-image",
      options: { prompt: "blue" },
      inputs: { ref: "{{inputs.photo}}" },
    },
    {
      id: "red",
      command: "gemini image-to-image",
      options: { prompt: "red, not {{inputs.photo}}" },
      inputs: { ref: "{{inputs.photo}}" },
    },
  ];
  const URI = "skill://private/studio/SKILL.md";

  async function workflow(inputs: object = { photo: { type: "url", required: true } }) {
    const w = await setup();
    const { namespace, specs } = fakeNamespace();
    const registries = fakeRegistries();
    const manifest = { version: 1, description: "Two looks", inputs, steps };
    await registries.getByName(w.a.userId).publish({
      ownerId: w.a.userId,
      visibility: "private",
      files: skillFiles("studio", "Studio", { [WORKFLOW_FILE]: JSON.stringify(manifest) }),
    });
    const store = new JobStore(fakeKv());
    const manager = async (mayRead = true) =>
      new WorkflowManager({
        userId: w.a.userId,
        registries,
        limits: limitsFrom(fullEnv()),
        jobs: {
          userId: w.a.userId,
          keys: { GEMINI_API_KEY: "AIza-test-value-1" },
          store,
          backend: durableJobBackend(namespace),
          quota: {
            acquire: async () => "ok",
            release: async () => {},
            blockingBudget: async () => false,
          },
          caps: DEFAULT_JOB_CAPS,
          r2Settings: async () => null,
          media: await w.resolver(mayRead),
          sleep: async () => undefined,
        },
      });
    const { revision, digest } = await (await manager()).describe(URI);
    await (await manager()).authorize(URI, { revision, digest });
    return { ...w, specs, manager };
  }

  it("reads one version in every step, also after the alias moved on", async () => {
    const { add, project, edit, manager, specs, s3 } = await workflow();
    const [before, after] = [add("before.png"), add("after.png")];
    const summer = await project("Summer");
    await edit(before, { project_id: summer, alias: "hero" });
    const run = await (await manager()).start(URI, { photo: "@summer/hero" });
    expect(run).toMatchObject({
      inputs: { photo: "@summer/hero" },
      media: { "@summer/hero": `multix://media/${before}@1` },
    });
    await edit(before, { alias: null });
    await edit(after, { project_id: summer, alias: "hero" });
    let state = run;
    for (let i = 0; i < 5 && state.status === "running"; i++) {
      state = await (await manager()).status(run.run_id);
    }
    expect(state.status).toBe("succeeded");
    expect(specs.size).toBe(2);
    for (const { inputs, argv } of specs.values()) {
      expect(await (await s3.fetch(inputs[0]?.url ?? "")).text()).toBe("before.png");
      if (argv.some((arg) => arg.includes("red"))) {
        expect(argv).toContain("--prompt=red, not @summer/hero");
      }
    }
    expect(JSON.stringify(state)).not.toContain("X-Amz");
  });

  it("refuses a bad reference before the first step", async () => {
    const { add, manager, specs } = await workflow();
    const start = async (photo: string, mayRead = true) =>
      (await manager(mayRead)).start(URI, { photo });
    await expect(start(`multix://media/med_${"0".repeat(32)}`)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(start(`multix://media/${add("a.mp4")}`)).rejects.toMatchObject({
      code: "incompatible_media",
    });
    await expect(start(`multix://media/${add("a.png")}`, false)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    await expect(start("@broken")).rejects.toThrow(/@project\/alias/);
    expect(specs.size).toBe(0);
  });
});

describe("refusals", () => {
  it("starts nothing for a file that cannot be used, with the reason", async () => {
    const { add, run, specs, s3, account } = await setup();
    const image = add("a.png", { key: "multix/files/a.png" });
    const foreign = await account({ id: 2, login: "hubot" });
    const theirs = add("theirs.png", {}, foreign.userId);
    const other = (await storageBindingOf(OTHER_BUCKET)).id;
    const ref = (id: string) => `multix://media/${id}`;
    const cases: [unknown, number, string][] = [
      [ref(theirs), 404, "not_found"],
      [ref(`med_${"0".repeat(32)}`), 404, "not_found"],
      [`${ref(image)}@7`, 404, "not_found"],
      ["@nowhere/hero", 404, "not_found"],
      ["multix://media/../secrets", 400, "bad_request"],
      ["@broken", 400, "bad_request"],
      [ref(add("clip.mp4")), 422, "incompatible_media"],
      [ref(add("big.png", { bytes: 201 * 1024 * 1024 })), 413, "input_too_large"],
      [ref(add("elsewhere.png", { bindingId: other })), 409, "storage_disconnected"],
      // One bad file refuses the whole run.
      [[ref(image), ref(theirs)], 404, "not_found"],
    ];
    for (const [value, status, code] of cases) {
      const answer = await run(value);
      expect([value, answer.status, answer.body.error?.code]).toEqual([value, status, code]);
    }
    s3.objects.delete("media/multix/files/a.png");
    expect((await run(ref(image))).body.error.code).toBe("file_missing");
    expect(specs.size).toBe(0);
  });

  it("needs a key that may read the library, for runs and for lookups", async () => {
    const { add, a, run, call, specs } = await setup();
    const id = add("a.png");
    const jobsOnly = await a.key(["jobs"]);
    const refused = await run(`multix://media/${id}`, {}, jobsOnly);
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "insufficient_scope" } } });
    expect((await call(`/library/resolve?ref=multix://media/${id}`, {}, jobsOnly)).status).toBe(
      403,
    );
    expect(specs.size).toBe(0);
    expect((await run("https://media.example.com/a.png", {}, jobsOnly)).status).toBe(200);
  });

  it("does not start when the file goes away between submission and start", async () => {
    const { add, resolver, s3 } = await setup();
    const id = add("a.png", { key: "multix/files/a.png" });
    const media = await resolver();
    const request = { command: "gemini image-to-image", options: { prompt: "x" } };
    const prepared = prepareRun(
      await withPinnedMedia({ ...request, inputs: { ref: `multix://media/${id}` } }, media),
      limitsFrom(fullEnv()),
    );
    s3.objects.delete("media/multix/files/a.png");
    await expect(withSignedMedia(prepared, media)).rejects.toMatchObject({ code: "file_missing" });
  });

  it("never takes pinned media from the caller, nor a reference where no file goes", async () => {
    const { run, specs, add } = await setup();
    const id = add("a.png");
    const pinned = `multix://media/${id}@1`;
    const forged = await run("https://media.example.com/a.png", {
      media: [{ ref: "x", pinned, id, version: 1, name: "a.png", kind: "image", input: "ref" }],
    });
    expect(forged.body.media_inputs).toBeUndefined();
    const before = specs.size;
    const callback = await run(undefined, {
      command: "heygen video-agent",
      options: { prompt: "x", "callback-url": pinned },
      inputs: undefined,
    });
    expect(callback.status).toBe(400);
    expect(specs.size).toBe(before);
  });
});

describe("compatible commands", () => {
  it("knows what every media input takes", () => {
    const missing: string[] = [];
    const links: string[] = [];
    const cliLinks: string[] = [];
    for (const { command, positionals, options } of CLI_CATALOG.groups.flatMap((g) => g.commands)) {
      if (EXCLUDED_COMMANDS.has(command)) continue;
      const policy = policyFor(command);
      const known = new Set([
        ...positionals.map((p) => p.name),
        ...options.map((o) => o.long.replace(/^--/, "")),
      ]);
      const inputs = [
        ...Object.keys(policy.fileOptions ?? {}),
        ...(policy.filePositionals ?? []),
        ...(policy.urlOptions ?? []).filter((name) => name !== "callback-url"),
      ];
      for (const input of inputs) {
        if (known.has(input) && !mediaKindsOf(command, input)) missing.push(`${command} ${input}`);
        if (!known.has(input)) continue;
        // The CLI and the server agree on which inputs go to the provider as an address.
        if (policy.urlOptions?.includes(input)) links.push(`${command} ${input}`);
        if (takesMediaLink(command, input)) cliLinks.push(`${command} ${input}`);
      }
    }
    expect(missing).toEqual([]);
    expect(cliLinks).toEqual(links);
  });

  it("offers a file only the commands that take it, ready ones first", async () => {
    const { add, call, run } = await setup();
    const id = add("a.png");
    const { body } = await call(`/library/assets/${id}/actions?task=image-edit`);
    expect(body).toMatchObject({ ref: `multix://media/${id}`, alias_ref: null, kind: "image" });
    expect(body.actions[0]).toMatchObject({ field: "inputs", has_keys: true });
    expect(body.actions.map((x: Json) => x.command)).toContain("gemini image-to-image");
    const ready = body.actions.map((x: Json) => x.has_keys);
    expect(ready).toEqual([...ready].sort((x, y) => Number(y) - Number(x)));
    expect((await run(body.ref)).status).toBe(200);

    const audio = await call(`/library/assets/${add("voice.mp3")}/actions`);
    const commands = audio.body.actions.map((x: Json) => `${x.command} ${x.input}`);
    expect(commands).not.toContain("gemini image-to-image ref");
    expect(commands.length).toBeGreaterThan(0);
    expect((await call(`/library/assets/${id}/actions?task=nope`)).status).toBe(400);
  });

  it("tells agents which inputs take library files", async () => {
    const { call } = await setup();
    const { commands } = (await call("/catalog?group=gemini")).body;
    const edit = commands.find((c: Json) => c.command === "gemini image-to-image");
    expect(edit.options.find((o: Json) => o.name === "ref").accepts).toEqual(["image"]);
    expect(edit.options.find((o: Json) => o.name === "prompt").accepts).toBeUndefined();
  });
});
