/** Deleting files of the trash for good, and everything that stops it. */

import { describe, expect, it } from "vitest";
import { API_KEY_SCOPES } from "../src/accounts/api-key-scopes.js";
import { WORKFLOW_FILE } from "../src/skills/workflow-manifest.js";
import { fakeNamespace, fakeQuotaNamespace } from "./fake-job-bindings.js";
import { DAY, OTHER_BUCKET, SETTINGS } from "./library-helpers.js";
import { send } from "./library-runs.js";
import { authorizeAndGetToken, mcpCall, registerClient } from "./oauth-harness.js";
import { fakeRegistries, skillFiles } from "./skills-helpers.js";
import { JOB, type Json, trashSetup } from "./trash-setup.js";
import { memoryUsageNamespace } from "./usage-sql.js";

const NOW = { skip_wait: true };
const codes = (answer: Json) =>
  answer.body.results.map((r: Json) => r.blockers.map((b: Json) => b.code));
const failure = (answer: Json) => [answer.status, answer.body.error?.code];

describe("deleting for good", () => {
  it("previews bytes and references, then deletes object, entry and nothing else", async () => {
    const usage = memoryUsageNamespace(() => Date.now());
    const w = await trashSetup(undefined, { MULTIX_USAGE: usage.namespace });
    const id = w.idOf("fox.png");
    const col = (await w.post("/collections", { name: "Best" })).body.id;
    await w.post("/assets/edit", { ids: [id], changes: { add_to_collections: [col] } });
    await w.trash("fox.png");
    const seen = await w.preview(["fox.png"], NOW);
    expect(seen.body).toMatchObject({
      preview: true,
      purged: 0,
      bytes: 7,
      results: [
        {
          id,
          state: "ready",
          file: { asset: { name: "fox.png" } },
          references: { collections: [col], public_links: [], used_by_runs: 0 },
        },
      ],
    });
    expect(w.objects()).toEqual(["clip.mp4", "fox.png"]);

    const body = { ids: [id], ...NOW, plan: seen.body.plan };
    const done = await w.post("/purge", body);
    expect(done.body).toMatchObject({ preview: false, purged: 1, failed: 0, bytes: 7 });
    expect(w.objects()).toEqual(["clip.mp4"]);
    expect((await w.get("/trash")).files).toEqual([]);
    expect((await w.post("/trash/restore", { ids: [id] })).body.restored).toBe(0);
    // The same request again deletes nothing more.
    const again = await w.post("/purge", body);
    expect(again.body).toMatchObject({ purged: 1, plan: null, bytes: 0 });
    expect(w.deletes()).toBe(1);

    // A copy that comes back to the bucket is not taken for a new file.
    await w.a.seed(JOB, "fox.png");
    await w.a.scan();
    expect((await w.get("/assets")).assets.map((a: Json) => a.name)).toEqual(["clip.mp4"]);
    const activities = JSON.stringify(
      (await usage.namespace.getByName(w.a.userId).activities({ kind: "library.purged" })) ?? [],
    );
    expect(activities).toContain(id);
  });

  it("only takes files that are in the trash, and leaves the bucket alone without a plan", async () => {
    const w = await trashSetup();
    await w.trash("clip.mp4");
    const seen = await w.preview(["fox.png", "clip.mp4"], NOW);
    expect(seen.body.plan).toBeNull();
    expect(codes(seen)).toEqual([["not_in_trash"], []]);
    for (const plan of ["pln_x", `pln_${Date.now().toString(36)}_${"0".repeat(64)}`]) {
      const answer = await w.post("/purge", { ids: [w.idOf("clip.mp4")], ...NOW, plan });
      expect(failure(answer)).toEqual([409, "plan_changed"]);
    }
    expect(failure(await w.post("/purge", {}))).toEqual([400, "bad_request"]);
    expect(w.deletes()).toBe(0);
  });

  it("waits out the days the rules say, unless told not to, and never deletes by itself", async () => {
    const w = await trashSetup();
    await w.trash("fox.png");
    expect(codes(await w.preview(["fox.png"]))).toEqual([["trash_window"]]);
    w.clock.advance(29 * DAY);
    expect((await w.preview(["fox.png"])).body.plan).toBeNull();
    w.clock.advance(2 * DAY);
    await w.settle(w.a.userId);
    expect(w.objects()).toContain("fox.png");
    expect((await w.get("/trash")).files).toHaveLength(1);
    expect((await w.purge(["fox.png"])).body.purged).toBe(1);
    expect(w.objects()).toEqual(["clip.mp4"]);
  });

  it("needs a scope of its own, which no other key has", async () => {
    const w = await trashSetup();
    await w.trash("fox.png");
    const all = await w.a.key(API_KEY_SCOPES.filter((scope) => scope !== "library:purge"));
    const refused = await w.post("/purge", { ids: [w.idOf("fox.png")] }, all);
    expect(failure(refused)).toEqual([403, "insufficient_scope"]);
    const only = await w.a.key(["library:purge"]);
    expect((await w.post("/purge", { ids: [w.idOf("fox.png")] }, only)).status).toBe(200);
    expect((await w.post("/trash", { ids: [w.idOf("clip.mp4")] }, only)).status).toBe(403);
  });

  it("is not offered to MCP clients, which can still move and restore", async () => {
    const w = await trashSetup();
    const { browser } = w.a;
    const token = await authorizeAndGetToken(browser, await registerClient(browser), {
      share: "true",
    });
    const rpc = async (method: string, params: object): Promise<Json> =>
      (await (await mcpCall(browser, token, method, params)).json()) as Json;
    const { tools } = (await rpc("tools/list", {})).result;
    const tool = tools.find((t: Json) => t.name === "multix_library_trash");
    expect(tool.inputSchema.properties.action.enum).not.toContain("purge");
    const run = async (args: object) =>
      (await rpc("tools/call", { name: "multix_library_trash", arguments: args })).result;
    const ids = [w.idOf("fox.png")];
    expect((await run({ action: "trash", ids })).structuredContent.trashed).toBe(1);
    expect((await run({ action: "list" })).structuredContent.files).toHaveLength(1);
    expect((await run({ action: "purge", ids })).isError).toBe(true);
    expect((await run({ action: "restore", ids })).structuredContent.restored).toBe(1);
    const set = await run({ action: "set_policy", project: "default", draft_days: 7 });
    expect(set.structuredContent).toMatchObject({ scope: "default", draft_days: 7 });
    const none = await run({ action: "set_policy", project: "default", draft_days: "none" });
    expect(none.structuredContent.draft_days).toBeNull();
    expect((await run({ action: "reset_policy", project: "default" })).structuredContent).toEqual(
      expect.objectContaining({ inherited: true }),
    );
    expect((await run({ action: "cleanup" })).structuredContent.plan).toBeNull();
    expect((await run({ action: "duplicates" })).structuredContent.unchecked).toBe(2);
    expect((await run({ action: "start_check" })).structuredContent.state).toBe("running");
    expect((await run({ action: "check" })).structuredContent.missing.total).toBe(0);
    expect((await run({ action: "policies" })).structuredContent.policies).toHaveLength(1);
    expect(w.deletes()).toBe(0);
  });
});

describe("a change after the preview", () => {
  type World = Awaited<ReturnType<typeof trashSetup>>;
  const restore = (w: World) => w.post("/trash/restore", { ids: [w.idOf("fox.png")] });

  it.each<[string, (w: World) => unknown, string]>([
    ["a file was restored", restore, "plan_changed"],
    [
      "a file was restored and trashed again",
      async (w) => {
        await restore(w);
        w.clock.advance(1);
        await w.trash("fox.png");
      },
      "plan_changed",
    ],
    [
      "another file got the same object",
      (w) => {
        const [row] = w.dump("asset_versions") as Json[];
        w.core(w.a.userId).index.record({
          bindingId: "sb_other",
          key: w.pathOf("fox.png").slice(SETTINGS.bucket.length + 1),
          name: "copy.png",
          source: "uploaded",
          bytes: row.bytes,
          storedAt: 1,
        });
      },
      "plan_changed",
    ],
    [
      "the object is another one",
      (w) => w.s3.seed(w.pathOf("fox.png"), "fox-png"),
      "purge_blocked",
    ],
    ["the object has another size", (w) => w.s3.seed(w.pathOf("fox.png"), "x"), "purge_blocked"],
    ["another bucket is connected", (w) => w.a.connect(OTHER_BUCKET), "plan_changed"],
    ["the preview is older than an hour", (w) => w.clock.advance(3_600_001), "plan_changed"],
  ])("deletes nothing when %s", async (_what, change, code) => {
    const w = await trashSetup();
    await w.trash("fox.png", "clip.mp4");
    const ids = ["fox.png", "clip.mp4"];
    const { plan } = (await w.preview(ids, NOW)).body;
    expect(plan).toMatch(/^pln_/);
    await change(w);
    const answer = await w.post("/purge", { ids: ids.map(w.idOf), ...NOW, plan });
    expect(failure(answer)).toEqual([409, code]);
    expect(w.deletes()).toBe(0);
    expect(w.objects()).toEqual(["clip.mp4", "fox.png"]);
  });

  it("is tied to the files and to skip_wait of the preview", async () => {
    const w = await trashSetup();
    await w.trash("fox.png", "clip.mp4");
    w.clock.advance(31 * DAY);
    const { plan } = (await w.preview(["fox.png"])).body;
    const more = { ids: [w.idOf("fox.png"), w.idOf("clip.mp4")], plan };
    expect(failure(await w.post("/purge", more))).toEqual([409, "plan_changed"]);
    const other = { ids: [w.idOf("fox.png")], ...NOW, plan };
    expect(failure(await w.post("/purge", other))).toEqual([409, "plan_changed"]);
    expect(w.deletes()).toBe(0);
  });

  it("notices one that arrives while the bucket is being asked", async () => {
    const w = await trashSetup();
    await w.trash("fox.png");
    const { plan } = (await w.preview(["fox.png"], NOW)).body;
    w.s3.failWith((method) => {
      if (method === "HEAD") w.core(w.a.userId).api.restoreAssets([w.idOf("fox.png")]);
      return undefined;
    });
    const answer = await w.post("/purge", { ids: [w.idOf("fox.png")], ...NOW, plan });
    expect(failure(answer)).toEqual([409, "plan_changed"]);
    expect(w.deletes()).toBe(0);
    expect((await w.get(`/assets/${w.idOf("fox.png")}`)).name).toBe("fox.png");
  });
});

describe("a file something else needs", () => {
  it("stays while a public link shows it, also through a collection", async () => {
    const w = await trashSetup();
    const id = w.idOf("fox.png");
    const { share } = (await w.post("/shares", { id })).body;
    await w.trash("fox.png");
    expect(codes(await w.preview(["fox.png"], NOW))).toEqual([["shared"]]);
    await w.send("DELETE", `/shares/${share.id}`);
    expect((await w.preview(["fox.png"], NOW)).body.plan).toBeTruthy();
    const col = (await w.post("/collections", { name: "Best" })).body.id;
    await w.post("/trash/restore", { ids: [id] });
    await w.post("/assets/edit", { ids: [id], changes: { add_to_collections: [col] } });
    await w.post("/shares", { collection_id: col, pinned: false });
    await w.trash("fox.png");
    expect(codes(await w.preview(["fox.png"], NOW))).toEqual([["shared"]]);
  });

  it("stays while its object is not surely its own", async () => {
    const w = await trashSetup();
    const outside = "multix/somebody-else/file.png";
    w.s3.seed(`${SETTINGS.bucket}/${outside}`, "file.png");
    const [{ binding_id: bindingId }] = w.dump("asset_versions") as Json;
    const { assetId } = w.core(w.a.userId).index.record({
      bindingId,
      key: outside,
      name: "file.png",
      source: "uploaded",
      bytes: 8,
      storedAt: 1,
    });
    await w.post("/trash", { ids: [assetId] });
    const seen = await w.post("/purge", { ids: [assetId], ...NOW });
    expect(codes(seen)).toEqual([["shared_object"]]);
  });

  it("stays while its bucket is not the connected one", async () => {
    const w = await trashSetup();
    await w.trash("fox.png");
    await w.a.connect(OTHER_BUCKET);
    expect(codes(await w.preview(["fox.png"], NOW))).toEqual([["storage_disconnected"]]);
  });

  it("stays while a job reads it, and afterwards the run shows that the input is gone", async () => {
    const { namespace } = fakeNamespace();
    const w = await trashSetup(undefined, {
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    });
    const id = w.idOf("fox.png");
    const key = await w.a.key(["account", "jobs", "library:read"]);
    const keys = send("PATCH", { keys: { GEMINI_API_KEY: "AIza-test-value-1" } });
    await w.a.call("/provider-keys", keys, key);
    const job = await w.a.call(
      "/jobs",
      send("POST", {
        command: "gemini image-to-image",
        options: { prompt: "make it blue" },
        inputs: { ref: `multix://media/${id}` },
        wait_seconds: 0,
      }),
      key,
    );
    expect(job.body.job_id).toBeTruthy();
    const moved = await w.trash("fox.png");
    expect(moved.body.results[0].references).toMatchObject({ used_by_runs: 1, in_use: true });
    expect(codes(await w.preview(["fox.png"], NOW))).toEqual([["in_use"]]);
    w.core(w.a.userId).api.completeJob({
      jobId: job.body.job_id,
      status: "succeeded",
      command: null,
      provider: null,
      model: null,
      files: [],
    });
    await w.settle(w.a.userId);
    // The link the job got still works for an hour.
    expect(codes(await w.preview(["fox.png"], NOW))).toEqual([["in_use"]]);
    w.clock.advance(3_600_001);
    const seen = await w.preview(["fox.png"], NOW);
    expect(seen.body.results[0].references).toMatchObject({ used_by_runs: 1, in_use: false });
    expect((await w.purge(["fox.png"], NOW)).body.purged).toBe(1);
    const run = await w.get(`/runs/${job.body.job_id}`);
    expect(run.inputs).toMatchObject([{ input: "ref", file: null }]);
  });

  it("stays while a workflow is under way, and when nobody can say whether one is", async () => {
    const registries = fakeRegistries();
    const { namespace } = fakeNamespace();
    const w = await trashSetup(undefined, {
      MULTIX_SKILLS: registries,
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    });
    const uri = "skill://private/studio/SKILL.md";
    const step = (id: string) => ({
      id,
      command: "gemini image-to-image",
      options: { prompt: id },
      inputs: { ref: "{{inputs.photo}}" },
    });
    const manifest = {
      version: 1,
      description: "Two looks",
      inputs: { photo: { type: "url", required: true } },
      steps: [step("blue"), step("red")],
    };
    await registries.getByName(w.a.userId).publish({
      ownerId: w.a.userId,
      visibility: "private",
      files: skillFiles("studio", "Studio", { [WORKFLOW_FILE]: JSON.stringify(manifest) }),
    });
    const key = await w.a.key([
      "account",
      "jobs",
      "workflows",
      "workflows:authorize",
      "library:read",
    ]);
    const call = (path: string, init?: RequestInit) => w.a.call(path, init, key);
    await call("/provider-keys", send("PATCH", { keys: { GEMINI_API_KEY: "AIza-test-value-1" } }));
    const { revision, digest } = (await call(`/workflows?uri=${encodeURIComponent(uri)}`)).body;
    await call("/workflow-authorizations", send("POST", { uri, revision, digest }));
    const inputs = { photo: `multix://media/${w.idOf("fox.png")}` };
    const run = await call("/workflow-runs", send("POST", { uri, inputs }));
    expect(run.body.status).toBe("running");
    // Long after the first step the second one may still start.
    for (const { id } of w.dump("runs") as Json[]) {
      w.core(w.a.userId).api.completeJob({
        jobId: id,
        status: "succeeded",
        command: null,
        provider: null,
        model: null,
        files: [],
      });
    }
    await w.settle(w.a.userId);
    w.clock.advance(3_600_001);
    await w.trash("fox.png", "clip.mp4");
    expect(codes(await w.preview(["fox.png", "clip.mp4"], NOW))).toEqual([["in_use"], []]);
    await call(`/workflow-runs/${run.body.run_id}/cancel`, send("POST", {}));
    expect(codes(await w.preview(["fox.png"], NOW))).toEqual([[]]);

    const store = registries.getByName(w.a.userId);
    w.env.MULTIX_SKILLS = {
      getByName: () =>
        new Proxy(store, {
          get: (target, name) =>
            name === "workflowRuns"
              ? () => Promise.reject(new Error("down"))
              : Reflect.get(target, name),
        }),
    } as never;
    expect(failure(await w.preview(["fox.png"], NOW))).toEqual([503, "unavailable"]);
    expect(failure(await w.post("/cleanup"))).toEqual([503, "unavailable"]);
    expect(w.deletes()).toBe(0);
  });
});

describe("a bucket that fails", () => {
  const down = () => "unreachable" as const;

  it("stops the request before anything is deleted, and it can be repeated", async () => {
    const w = await trashSetup();
    await w.trash("fox.png");
    const { plan } = (await w.preview(["fox.png"], NOW)).body;
    const body = { ids: [w.idOf("fox.png")], ...NOW, plan };
    for (const fault of [down, () => new Response("", { status: 503 })]) {
      w.s3.failWith(fault);
      expect(failure(await w.post("/purge", body))).toEqual([502, "storage_error"]);
    }
    expect((await w.get("/trash")).files).toMatchObject([{ purge_failed: false }]);
    w.s3.failWith(undefined);
    expect((await w.post("/purge", body)).body.purged).toBe(1);
  });

  it("stops at the first failed deletion; those files stay in the trash until asked again", async () => {
    const names = ["a.png", "b.png", "c.png"];
    const w = await trashSetup(names);
    await w.trash(...names);
    w.s3.failWith((method, path) =>
      method === "DELETE" && path.endsWith("/b.png")
        ? new Response("", { status: 503 })
        : undefined,
    );
    const half = await w.purge(names, NOW);
    expect(half.body).toMatchObject({ purged: 1, failed: 2, bytes: 5 });
    expect(half.body.results.map((r: Json) => r.state)).toEqual(["purged", "failed", "failed"]);
    expect(w.objects()).toEqual(["b.png", "c.png"]);
    expect(w.deletes()).toBe(2);
    expect((await w.get("/trash")).files).toMatchObject([
      { purge_failed: true },
      { purge_failed: true },
    ]);

    w.s3.failWith(undefined);
    w.clock.advance(DAY);
    await w.settle(w.a.userId);
    expect(w.deletes()).toBe(2);
    // One of them is wanted back after all; the other is asked for again.
    expect((await w.post("/trash/restore", { ids: [w.idOf("c.png")] })).body.restored).toBe(1);
    const retry = await w.purge(["a.png", "b.png"], NOW);
    expect(retry.body.results.map((r: Json) => r.state)).toEqual(["purged", "purged"]);
    expect(w.objects()).toEqual(["c.png"]);
    await w.a.scan();
    expect((await w.get("/assets")).assets.map((a: Json) => a.name)).toEqual(["c.png"]);
  });

  it("leaves a file alone that was restored while the deletion stood still", async () => {
    const names = ["a.png", "b.png", "c.png"];
    const w = await trashSetup(names);
    await w.trash(...names);
    const { api } = w.core(w.a.userId);
    let first = true;
    // The server is suspended during the first deletion, and people go on meanwhile.
    w.s3.failWith((method) => {
      if (method !== "DELETE" || !first) return undefined;
      first = false;
      w.clock.advance(11 * 60_000);
      expect(api.restoreAssets([w.idOf("b.png")])).toMatchObject([{ problem: null }]);
      expect(api.restoreAssets([w.idOf("c.png")])).toMatchObject([{ problem: null }]);
      api.trashAssets([w.idOf("c.png")], false);
      return undefined;
    });
    const answer = await w.purge(names, NOW);
    expect(answer.body.results.map((r: Json) => r.state)).toEqual(["purged", "failed", "failed"]);
    expect(w.deletes()).toBe(1);
    expect(w.objects()).toEqual(["b.png", "c.png"]);
    expect((await w.get(`/assets/${w.idOf("b.png")}`)).status).toBe("ready");
    expect((await w.get("/trash")).files).toMatchObject([
      { asset: { name: "c.png" }, purge_failed: false },
    ]);
  });

  it("keeps a file that was restored during the deletion of its own object", async () => {
    const w = await trashSetup();
    await w.trash("fox.png");
    const id = w.idOf("fox.png");
    w.s3.failWith((method) => {
      if (method !== "DELETE") return undefined;
      w.clock.advance(11 * 60_000);
      w.core(w.a.userId).api.restoreAssets([id]);
      return undefined;
    });
    expect((await w.purge(["fox.png"], NOW)).body).toMatchObject({ purged: 0, failed: 1 });
    expect(await w.get(`/assets/${id}`)).toMatchObject({ name: "fox.png", status: "missing" });
  });

  it("forgets a file whose object was gone already", async () => {
    const w = await trashSetup();
    await w.trash("fox.png");
    w.s3.objects.delete(w.pathOf("fox.png"));
    expect((await w.purge(["fox.png"], NOW)).body.purged).toBe(1);
    expect(w.deletes()).toBe(0);
    expect((await w.get("/trash")).files).toEqual([]);
  });
});
