/** Trash, restore, rules, cleanups, duplicates and missing files over REST. */

import { describe, expect, it } from "vitest";
import { DEFAULT_TRASH_DAYS } from "../src/library/trash-types.js";
import { DAY, OTHER_BUCKET } from "./library-helpers.js";
import { READ } from "./library-rest.js";
import { ORIGIN, newBrowser } from "./oauth-harness.js";
import { JOB, type Json, trashSetup } from "./trash-setup.js";

const unreachable = () => "unreachable" as const;

describe("trash and restore", () => {
  it("restores the same file: id, details, collection, link and stored object", async () => {
    const w = await trashSetup();
    const id = w.idOf("fox.png");
    const project = (await w.post("/projects", { name: "Summer" })).body.id;
    const folder = (await w.post("/folders", { name: "Hero" })).body.id;
    const col = (await w.post("/collections", { name: "Best" })).body.id;
    const changes = { project_id: project, folder_id: folder, alias: "hero", rating: 4 };
    await w.send("PATCH", `/assets/${id}`, { ...changes, tags: ["Red"] });
    await w.post("/assets/edit", { ids: [id], changes: { add_to_collections: [col] } });
    const link = (await w.post("/shares", { id })).body.url.slice(ORIGIN.length);
    const visit = async () => (await newBrowser(w.env, w.s3.fetch as never).request(link)).text();
    const before = await w.get(`/assets/${id}`);
    const stored = w.objects();

    const gone = await w.trash("fox.png");
    expect(gone.body).toMatchObject({
      dry_run: false,
      trashed: 1,
      failed: 0,
      results: [{ id, ok: true, references: { collections: [col], versions: 1, in_use: false } }],
    });
    expect((await w.a.call(`/library/assets/${id}`)).status).toBe(404);
    expect((await w.get("/assets")).assets.map((a: Json) => a.name)).toEqual(["clip.mp4"]);
    expect((await w.a.call("/library/resolve?ref=@summer/hero")).status).toBe(404);
    expect(await visit()).toContain("There are no files here");
    expect(w.objects()).toEqual(stored);
    const { files, total } = await w.get("/trash");
    expect(total).toEqual({ files: 1, bytes: 7 });
    expect(files).toMatchObject([{ asset: { id }, reason: "user", purge_failed: false }]);
    const kept = Date.parse(files[0].kept_until) - Date.parse(files[0].trashed_at);
    expect(kept).toBe(DEFAULT_TRASH_DAYS * DAY);

    const back = await w.post("/trash/restore", { ids: [id] });
    expect(back.body).toMatchObject({
      restored: 1,
      results: [{ id, ok: true, alias_dropped: false, error: null }],
    });
    const { updated_at: _then, ...details } = before;
    expect(await w.get(`/assets/${id}`)).toMatchObject(details);
    expect((await w.get(`/collections/${col}`)).files).toBe(1);
    expect(await visit()).not.toContain("There are no files here");
    expect((await w.get("/trash")).files).toEqual([]);
    expect(w.deletes()).toBe(0);
  });

  it("says what refers to a file without moving it, and answers for each file", async () => {
    const w = await trashSetup();
    const id = w.idOf("fox.png");
    const { share } = (await w.post("/shares", { id })).body;
    const nobody = `med_${"0".repeat(32)}`;
    const { body } = await w.post("/trash", { ids: [id, nobody, id], dry_run: true });
    expect(body).toMatchObject({ dry_run: true, trashed: 0, failed: 1, bytes: 7 });
    expect(body.results).toMatchObject([
      { id, ok: true, references: { public_links: [share.id], used_by_runs: 0, bytes: 7 } },
      { id: nobody, ok: false, asset: null, error: { code: "not_found" } },
    ]);
    expect((await w.get("/trash")).files).toEqual([]);
    const twice = [await w.trash("fox.png"), await w.trash("fox.png")];
    expect(twice.map(({ body }) => body.trashed)).toEqual([1, 0]);
    const restored = await w.post("/trash/restore", { ids: [w.idOf("clip.mp4")] });
    expect(restored.body).toMatchObject({ restored: 0, results: [{ ok: false }] });
    expect(restored.body.results[0].error.code).toBe("not_in_trash");
    expect((await w.post("/trash", { ids: [] })).status).toBe(400);
  });

  it("gives up an alias that another file took meanwhile, and says so", async () => {
    const w = await trashSetup();
    const [fox, clip] = [w.idOf("fox.png"), w.idOf("clip.mp4")];
    const project_id = (await w.post("/projects", { name: "Summer" })).body.id;
    await w.send("PATCH", `/assets/${fox}`, { project_id, alias: "hero" });
    await w.trash("fox.png");
    await w.send("PATCH", `/assets/${clip}`, { project_id, alias: "hero" });
    const { body } = await w.post("/trash/restore", { ids: [fox] });
    expect(body.results).toMatchObject([{ ok: true, alias_dropped: true, asset: { alias: null } }]);
    expect((await w.get("/resolve?ref=@summer/hero")).asset.id).toBe(clip);
  });

  it("pages the trash, newest first, and never adds a trashed file again by a scan", async () => {
    const w = await trashSetup(["1.png", "2.png", "3.png"]);
    for (const name of ["1.png", "2.png", "3.png"]) {
      w.clock.advance(1_000);
      await w.trash(name);
    }
    await w.a.scan();
    expect((await w.get("/assets")).assets).toEqual([]);
    const first = await w.get("/trash?limit=2");
    const second = await w.get(`/trash?limit=2&cursor=${first.next_cursor}`);
    expect([...first.files, ...second.files].map((f: Json) => f.asset.name)).toEqual([
      "3.png",
      "2.png",
      "1.png",
    ]);
    expect(second.next_cursor).toBeNull();
    expect((await w.a.call("/library/trash?cursor=nope")).status).toBe(400);
  });

  it("keeps the trash of one account from every other", async () => {
    const w = await trashSetup();
    const id = w.idOf("fox.png");
    const other = await w.account({ id: 2, login: "hubot" });
    const post = (path: string) =>
      other.call(`/library${path}`, { method: "POST", body: JSON.stringify({ ids: [id] }) });
    expect((await post("/trash")).body).toMatchObject({ trashed: 0, failed: 1 });
    await w.trash("fox.png");
    expect((await post("/trash/restore")).body).toMatchObject({ restored: 0, failed: 1 });
    expect((await other.call("/library/trash")).body.files).toEqual([]);
  });

  it("lets a key that may only read see the trash, not change it", async () => {
    const w = await trashSetup();
    const reader = await w.a.key(READ);
    const tried = [
      await w.post("/trash", { ids: [w.idOf("fox.png")] }, reader),
      await w.post("/cleanup", {}, reader),
      await w.send("PUT", "/policies/default", { trash_days: 1 }, reader),
    ];
    expect(tried.map(({ status }) => status)).toEqual([403, 403, 403]);
    expect((await w.a.call("/library/trash", {}, reader)).status).toBe(200);
  });
});

describe("rules", () => {
  it("falls back to the default, which falls back to 30 days and no drafts", async () => {
    const w = await trashSetup();
    const project = (await w.post("/projects", { name: "Summer" })).body.id;
    const builtIn = { trash_days: 30, draft_days: null, inherited: true };
    expect((await w.get("/policies")).policies).toEqual([
      { scope: "default", project: null, ...builtIn },
    ]);
    await w.send("PUT", "/policies/default", { trash_days: 60 });
    const own = await w.send("PUT", `/policies/${project}`, { draft_days: 7 });
    expect(own.body).toEqual({
      scope: project,
      project: "Summer",
      trash_days: 60,
      draft_days: 7,
      inherited: false,
    });
    expect((await w.send("PUT", `/policies/${project}`, { draft_days: null })).body).toMatchObject({
      trash_days: 60,
      draft_days: null,
    });
    await w.send("PATCH", `/assets/${w.idOf("fox.png")}`, { project_id: project });
    await w.send("PUT", `/policies/${project}`, { trash_days: 2 });
    await w.trash("fox.png", "clip.mp4");
    const kept = Object.fromEntries(
      (await w.get("/trash")).files.map((f: Json) => [
        f.asset.name,
        (Date.parse(f.kept_until) - Date.parse(f.trashed_at)) / DAY,
      ]),
    );
    expect(kept).toEqual({ "fox.png": 2, "clip.mp4": 60 });
    const reset = await w.send("DELETE", `/policies/${project}`);
    expect(reset.body).toMatchObject({ trash_days: 60, inherited: true });
    await w.send("PUT", `/policies/${project}`, { trash_days: 3 });
    await w.send("DELETE", `/projects/${project}`);
    expect((await w.get("/policies")).policies).toHaveLength(1);
  });

  it("refuses rules that say nothing or name no project", async () => {
    const w = await trashSetup();
    const put = async (scope: string, body: object) => {
      const { status, body: answer } = await w.send("PUT", `/policies/${scope}`, body);
      return [status, answer.error?.code];
    };
    expect(await put("default", {})).toEqual([400, "bad_request"]);
    expect(await put("default", { trash_days: 0 })).toEqual([400, "bad_request"]);
    expect(await put("default", { draft_days: 1.5 })).toEqual([400, "bad_request"]);
    expect(await put("nope", { trash_days: 5 })).toEqual([404, "project_not_found"]);
    expect(await put(`prj_${"0".repeat(32)}`, { trash_days: 5 })).toEqual([
      404,
      "project_not_found",
    ]);
    expect((await w.send("POST", "/policies/default", {})).status).toBe(405);
  });
});

describe("cleanup", () => {
  const drafts = async (names = ["a.png", "b.png", "c.png"]) => {
    const w = await trashSetup(names);
    await w.send("PUT", "/policies/default", { draft_days: 7 });
    w.clock.advance(8 * DAY);
    const run = (body: object = {}) => w.post("/cleanup", body);
    const names_ = (answer: Json) => answer.body.files.map((f: Json) => f.asset.name).sort();
    return { ...w, run, names: names_ };
  };

  it("suggests nothing until a rule says what a draft is", async () => {
    const w = await trashSetup();
    w.clock.advance(400 * DAY);
    const { body } = await w.post("/cleanup");
    expect(body).toMatchObject({ preview: true, plan: null, files: [], bytes: 0, more: false });
  });

  it("previews files and bytes, then moves exactly those to the trash and nothing further", async () => {
    const w = await drafts();
    await w.send("PATCH", `/assets/${w.idOf("b.png")}`, { favorite: true });
    const seen = await w.run();
    expect(seen.body).toMatchObject({ preview: true, trashed: 0, bytes: 10 });
    expect(w.names(seen)).toEqual(["a.png", "c.png"]);
    expect((await w.get("/trash")).files).toEqual([]);

    const done = await w.run({ plan: seen.body.plan });
    expect(done.body).toMatchObject({ preview: false, plan: null, trashed: 2, bytes: 10 });
    const { files } = await w.get("/trash");
    expect(files.map((f: Json) => f.reason)).toEqual(["cleanup", "cleanup"]);
    expect(w.objects()).toEqual(["a.png", "b.png", "c.png"]);
    expect(w.deletes()).toBe(0);
    // The same plan again finds other facts.
    expect((await w.run({ plan: seen.body.plan })).body.error.code).toBe("plan_changed");
  });

  it("leaves every file that somebody marked or used, and takes rejected ones", async () => {
    const names = ["tag", "rate", "color", "folder", "alias", "col", "ok", "no", "old", "used"];
    const w = await drafts(names.map((name) => `${name}.png`));
    const id = (name: string) => w.idOf(`${name}.png`);
    const edit = (name: string, body: object) => w.send("PATCH", `/assets/${id(name)}`, body);
    const project_id = (await w.post("/projects", { name: "Summer" })).body.id;
    const col = (await w.post("/collections", { name: "Best" })).body.id;
    await edit("tag", { tags: ["x"] });
    await edit("rate", { rating: 1 });
    await edit("color", { color: "red" });
    await edit("folder", { folder_id: (await w.post("/folders", { name: "F" })).body.id });
    await edit("alias", { project_id, alias: "hero" });
    await w.post("/assets/edit", { ids: [id("col")], changes: { add_to_collections: [col] } });
    await edit("ok", { review: "approved" });
    await edit("no", { review: "rejected", rating: 1 });
    w.clock.advance(8 * DAY);
    await w.a.call(`/library/assets/${id("used")}/download`);
    const { body } = await w.run();
    expect(Object.fromEntries(body.files.map((f: Json) => [f.asset.name, f.reason]))).toEqual({
      "no.png": "rejected",
      "old.png": "draft",
    });
  });

  it("keeps shared files, and says why files stay", async () => {
    const w = await drafts();
    await w.post("/shares", { id: w.idOf("a.png") });
    const seen = await w.run();
    expect(w.names(seen)).toEqual(["b.png", "c.png"]);
    expect(seen.body.kept).toMatchObject({ shared: 1, in_use: 0 });
  });

  it.each<[string, (w: Awaited<ReturnType<typeof drafts>>) => unknown]>([
    ["a file was marked", (w) => w.send("PATCH", `/assets/${w.idOf("a.png")}`, { favorite: true })],
    ["a file was shared", (w) => w.post("/shares", { id: w.idOf("a.png") })],
    ["a file was opened", (w) => w.a.call(`/library/assets/${w.idOf("a.png")}/download`)],
    ["a file went to the trash", (w) => w.trash("a.png")],
    ["the rule changed", (w) => w.send("PUT", "/policies/default", { draft_days: 100 })],
    ["it is older than an hour", (w) => w.clock.advance(3_600_001)],
  ])("does nothing when after the preview %s", async (_what, change) => {
    const w = await drafts();
    const { plan } = (await w.run()).body;
    await change(w);
    const trashed = (await w.get("/trash")).total.files;
    const { status, body } = await w.run({ plan });
    expect([status, body.error.code]).toEqual([409, "plan_changed"]);
    expect((await w.get("/trash")).total.files).toBe(trashed);
  });

  it("does nothing while the bucket does not answer or is not connected", async () => {
    const w = await drafts();
    const { plan } = (await w.run()).body;
    w.s3.failWith(unreachable);
    const down = [await w.run(), await w.run({ plan })];
    expect(down.map(({ status, body }) => [status, body.error.code])).toEqual([
      [502, "storage_error"],
      [502, "storage_error"],
    ]);
    w.s3.failWith(undefined);
    await w.a.connect(OTHER_BUCKET);
    const elsewhere = await w.run();
    expect(elsewhere.body).toMatchObject({ files: [], kept: { storage_disconnected: 3 } });
    expect((await w.run({ plan })).body.error.code).toBe("plan_changed");
    expect((await w.get("/trash")).files).toEqual([]);
  });

  it("covers one project, or only what the default rules count for", async () => {
    const w = await drafts();
    const project = (await w.post("/projects", { name: "Summer" })).body.id;
    await w.send("PATCH", `/assets/${w.idOf("a.png")}`, { project_id: project });
    await w.send("PATCH", `/assets/${w.idOf("b.png")}`, { project_id: project });
    w.clock.advance(8 * DAY);
    expect(w.names(await w.run({ project }))).toEqual(["a.png", "b.png"]);
    expect(w.names(await w.run({ project: "default" }))).toEqual(["a.png", "b.png", "c.png"]);
    await w.send("PUT", `/policies/${project}`, { draft_days: 30 });
    expect(w.names(await w.run({ project }))).toEqual([]);
    expect(w.names(await w.run({ project: "default" }))).toEqual(["c.png"]);
    const { plan } = (await w.run({ project: "default" })).body;
    expect((await w.run({ plan })).body.error.code).toBe("plan_changed");
    expect((await w.run({ project: "nope" })).status).toBe(404);
  });
});

describe("duplicates", () => {
  it("groups files with the same checksum and size, largest waste first", async () => {
    const w = await trashSetup(["a.png"]);
    const { index } = w.core(w.a.userId);
    const [{ binding_id: bindingId }] = w.dump("asset_versions") as unknown as [
      { binding_id: string },
    ];
    let storedAt = 1_700_000_000_000;
    const add = (name: string, letter: string, bytes: number) =>
      index.record({
        bindingId,
        key: `multix/x/${name}`,
        name,
        source: "uploaded",
        bytes,
        sha256: letter.repeat(64),
        storedAt: storedAt++,
      }).assetId;
    const small = ["s1.png", "s2.png", "s3.png"].map((name) => add(name, "a", 10));
    const large = ["l1.png", "l2.png"].map((name) => add(name, "b", 100));
    add("other-size.png", "b", 99);
    const found = await w.get("/duplicates");
    expect(found).toMatchObject({ next_page: null, unchecked: 1 });
    expect(
      found.groups.map((g: Json) => [g.copies, g.extra_bytes, g.files.map((f: Json) => f.id)]),
    ).toEqual([
      [2, 100, large],
      [3, 20, small],
    ]);
    await w.post("/trash", { ids: [large[0]] });
    expect((await w.get("/duplicates")).groups).toHaveLength(1);
  });
});

describe("missing files", () => {
  it("marks files the bucket lost and unmarks them when they are back, changing nothing in it", async () => {
    const w = await trashSetup(["a.png", "b.png", "c.png"]);
    expect(await w.get("/check")).toEqual({ check: null, missing: { total: 0, files: [] } });
    const path = w.pathOf("b.png");
    w.s3.objects.delete(path);
    w.s3.seed(`${path.slice(0, path.lastIndexOf("/"))}/notes/x.txt`);
    w.clock.advance(1_000);
    const started = await w.post("/check");
    expect(started).toMatchObject({ status: 202, body: { state: "running" } });
    await w.settle(w.a.userId);
    const lost = await w.get("/check");
    expect(lost.check).toMatchObject({
      state: "done",
      objects: 3,
      present: 2,
      missing: 1,
      unknown_objects: 1,
      changed: 0,
    });
    expect(lost.missing).toMatchObject({ total: 1, files: [{ name: "b.png" }] });
    expect(lost.missing.files[0].status).toBe("missing");

    w.s3.seed(path, "b.png");
    w.clock.advance(1_000);
    await w.post("/check");
    await w.settle(w.a.userId);
    expect(await w.get("/check")).toMatchObject({
      check: { found_again: 1, missing: 0 },
      missing: { total: 0 },
    });
    expect(w.deletes()).toBe(0);
  });

  it("marks nothing when the bucket cannot be listed, and continues later", async () => {
    const w = await trashSetup();
    w.s3.failWith(unreachable);
    await w.post("/check");
    await w.core(w.a.userId).reconcile();
    const { check, missing } = await w.get("/check");
    expect(check.error).toBeTruthy();
    expect(missing.total).toBe(0);
    w.s3.failWith(undefined);
    expect((await w.post("/check")).body.id).toBe(check.id);
    await w.settle(w.a.userId);
    expect((await w.get("/check")).check).toMatchObject({ state: "done", present: 2 });
  });

  it("asks for a bucket first", async () => {
    const w = await trashSetup();
    w.settings.set(w.a.userId, null);
    await w.a.call("/storage", { method: "DELETE" }, await w.a.key(["account"]));
    expect((await w.post("/check")).body.error.code).toBe("storage_not_configured");
  });
});

describe("without the library", () => {
  it("answers like every other library route, and the rest of the server works", async () => {
    const w = await trashSetup();
    w.env.MULTIX_LIBRARY_ENABLED = "false";
    for (const path of ["/trash", "/cleanup", "/purge"]) {
      expect((await w.post(path, { ids: [`${JOB}`] })).body.error.code).toBe("unavailable");
    }
    expect((await w.a.call("/me")).status).toBe(200);
  });
});
