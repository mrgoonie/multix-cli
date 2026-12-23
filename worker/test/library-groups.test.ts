/** Moving folders, projects, collections, smart filters, and what is unknown staying unknown. */

import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { registerLibraryCommands } from "../../src/commands/library/index.js";
import { classifyError } from "../../src/core/error-classify.js";
import type { JobView } from "../src/jobs/job-protocol.js";
import { assetConditions } from "../src/library/asset-filter.js";
import { completionReport } from "../src/library/library-completion.js";
import { LibraryIndex } from "../src/library/library-index.js";
import { migrateLibrary } from "../src/library/library-schema.js";
import type { ObjectRecord } from "../src/library/library-types.js";
import { parseFilter } from "../src/library/organise-input.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { SETTINGS } from "./library-helpers.js";
import { librarySetup } from "./library-rest.js";
import { authorizeAndGetToken, hiddenField, mcpCall, registerClient } from "./oauth-harness.js";
import { memorySql } from "./usage-sql.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON of several clients, compared as data
type Json = any;
const none = (prefix: string) => `${prefix}_${"0".repeat(32)}`;
const originalFetch = globalThis.fetch;
const env = { ...process.env };

afterEach(() => {
  process.env = { ...env };
  process.exitCode = undefined;
  globalThis.fetch = originalFetch;
  cliRun.json = false;
});

async function setup() {
  const w = await librarySetup();
  const { a } = w;
  await a.connect(SETTINGS);
  const bindingId = (await storageBindingOf(SETTINGS)).id;
  const { index, api } = w.core(a.userId);
  let n = 0;
  const add = (name: string, extra: Partial<ObjectRecord> = {}) =>
    index.record({
      bindingId,
      key: `multix/x/${n++}/${name}`,
      name,
      source: "generated",
      bytes: 3,
      storedAt: 1_700_000_000_000 + n * 1000,
      ...extra,
    }).assetId;
  const send = async (method: string, path: string, body?: object) =>
    a.call(`/library${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  const names = async (query: string) =>
    (await a.call(`/library/assets?${query}`)).body.assets.map((f: Json) => f.name);
  return { ...w, index, api, add, send, names, bindingId };
}

describe("moving a folder", () => {
  it("takes its content along, keeps every link and refuses to put a folder in itself", async () => {
    const { add, send, names, s3, a } = await setup();
    const make = async (name: string, parent_id?: string) =>
      (await send("POST", "/folders", { name, parent_id })).body.id as string;
    const top = await make("Top");
    const middle = await make("Middle", top);
    const deep = await make("Deep", middle);
    const id = add("a.png");
    await send("PATCH", `/assets/${id}`, { folder_id: deep });

    for (const parent_id of [top, middle, deep]) {
      const refused = await send("PATCH", `/folders/${top}`, { parent_id });
      expect([refused.status, refused.body.error.code]).toEqual([409, "folder_cycle"]);
    }
    const moved = await send("PATCH", `/folders/${middle}`, { parent_id: null, name: "Second" });
    expect(moved.body).toMatchObject({ id: middle, name: "Second", parent_id: null });
    // The same address still lists the same files, and the file keeps its own.
    expect(await names(`folder_id=${deep}`)).toEqual(["a.png"]);
    expect((await a.call(`/library/assets/${id}`)).body).toMatchObject({
      ref: `multix://media/${id}`,
      folder_id: deep,
    });
    // Now the other way round is fine.
    expect((await send("PATCH", `/folders/${top}`, { parent_id: deep })).status).toBe(200);
    await make("deep");
    expect((await send("PATCH", `/folders/${deep}`, { parent_id: null })).body.error.code).toBe(
      "name_taken",
    );
    expect(
      (await send("PATCH", `/folders/${deep}`, { parent_id: none("fld") })).body.error.code,
    ).toBe("folder_not_found");
    expect((await send("PATCH", `/folders/${deep}`, {})).body.error.code).toBe("bad_request");
    expect(s3.requests).toEqual([]);
  });
});

describe("projects", () => {
  it("come from labels, survive a rename and keep what a person chose", async () => {
    const { add, index, send, names, bindingId } = await setup();
    const one = add("one.png", { project: "Đà Lạt" });
    add("two.png", { project: "đà lạt" });
    const other = add("other.png", { key: "k/other.png" });
    const [project] = (await send("GET", "/projects")).body.projects;
    expect(project).toMatchObject({ name: "Đà Lạt", files: 2 });

    expect((await send("PATCH", `/projects/${project.id}`, { name: "Tour" })).body).toMatchObject({
      id: project.id,
      name: "Tour",
    });
    add("three.png", { project: "Đà Lạt" });
    const all = ["three.png", "two.png", "one.png"];
    for (const wanted of [project.id, "tour", "Đà Lạt"]) {
      expect(await names(`project=${encodeURIComponent(wanted)}`)).toEqual(all);
    }
    expect(await names("q=tour")).toEqual(all);
    expect(await names("project=none")).toEqual(["other.png"]);
    const file = (await send("GET", `/assets/${one}`)).body;
    expect(file).toMatchObject({ project_id: project.id, project: "Tour" });
    expect(file.origin.project).toBe("Đà Lạt");

    // Somebody files it by hand; the job's own label arrives later and does not undo that.
    const web = (await send("POST", "/projects", { name: "Web" })).body;
    await send("PATCH", `/assets/${other}`, { project_id: web.id });
    index.record({
      bindingId,
      key: "k/other.png",
      name: "other.png",
      source: "generated",
      bytes: 3,
      storedAt: 1,
      project: "tour",
    });
    expect(index.get(other)).toMatchObject({ projectName: "Web", project: "tour" });

    expect((await send("POST", "/projects", { name: "web" })).body.error.code).toBe("name_taken");
    expect((await send("DELETE", `/projects/${project.id}`)).status).toBe(200);
    expect(await names("project=none")).toEqual(all);
    const lost = await send("PATCH", `/assets/${one}`, { project_id: project.id });
    expect(lost.body.error.code).toBe("project_not_found");
  });
});

describe("collections", () => {
  it("share one stored file and give up only the entry when it leaves", async () => {
    const { add, a, s3, send, names, index } = await setup();
    const id = add("hero.png");
    const make = async (name: string) => (await send("POST", "/collections", { name })).body;
    const [press, web] = [await make("Press"), await make("Web")];
    expect(press).toMatchObject({ kind: "manual", filter: null, files: 0 });
    const change = (ids: string[], changes: object) =>
      send("POST", "/assets/edit", { ids, changes });
    const both = { add_to_collections: [press.id, web.id] };
    expect((await change([id, none("med")], both)).body).toMatchObject({ changed: 1, failed: 1 });
    await change([id], both);
    expect(index.get(id)?.collectionIds).toEqual([press.id, web.id].sort());
    expect(await names(`collection_id=${press.id}`)).toEqual(["hero.png"]);
    expect(await names(`collection_id=${web.id}&kind=image`)).toEqual(["hero.png"]);
    expect(await names(`collection_id=${web.id}&kind=video`)).toEqual([]);
    expect(index.sql.exec("SELECT object_key FROM asset_versions")).toHaveLength(1);

    await change([id], { remove_from_collections: [press.id] });
    expect((await send("GET", `/collections/${press.id}`)).body.files).toBe(0);
    await send("DELETE", `/collections/${web.id}`);
    expect(await names("q=hero")).toEqual(["hero.png"]);
    const gone = await a.call(`/library/assets?collection_id=${web.id}`);
    expect([gone.status, gone.body.error.code]).toEqual([404, "collection_not_found"]);
    expect(s3.requests).toEqual([]);
  });

  it("fill themselves from a filter that keeps its versions", async () => {
    const { add, a, index, send, names } = await setup();
    const id = add("a.png");
    const filter = { kind: "image", review: "approved", tags: ["Hero"], from: "2023-01-01" };
    const made = (await send("POST", "/collections", { name: "Heroes", filter })).body;
    expect(made).toMatchObject({ kind: "smart", files: 0, filter_version: 1 });
    expect(made.filter).toEqual({ ...filter, tags: ["hero"] });
    await send("PATCH", `/assets/${id}`, { review: "approved", tags: ["hero", "x"] });
    add("later.png");
    expect(await names(`collection_id=${made.id}`)).toEqual(["a.png"]);
    expect(await names(`collection_id=${made.id}&q=zzz`)).toEqual([]);

    const wider = (await send("PATCH", `/collections/${made.id}`, { filter: { kind: "image" } }))
      .body;
    expect(wider).toMatchObject({ files: 2, filter_version: 2 });
    expect(wider.filter_versions.map((v: Json) => [v.version, v.filter])).toEqual([
      [2, { kind: "image" }],
      [1, made.filter],
    ]);
    add("newest.png");
    expect(await names(`collection_id=${made.id}`)).toEqual(["newest.png", "later.png", "a.png"]);
    // The same filter again is no new version; the list does not pretend to have counted.
    await send("PATCH", `/collections/${made.id}`, { filter: { kind: "image" }, name: "All" });
    const [listed] = (await send("GET", "/collections")).body.collections;
    expect(listed).toMatchObject({ name: "All", filter_version: 2, files: null });

    const byHand = await send("PATCH", `/assets/${id}`, { add_to_collections: [made.id] });
    expect(byHand.body.error.code).toBe("wrong_collection_kind");
    for (const wrong of [
      {},
      [],
      "kind=image",
      { nope: 1 },
      { kind: "nope" },
      { collection_id: made.id },
      { cursor: "x" },
    ]) {
      const answer = await send("POST", "/collections", { name: "x", filter: wrong });
      expect([JSON.stringify(wrong), answer.body.error?.code]).toEqual([
        JSON.stringify(wrong),
        "bad_request",
      ]);
    }
    expect(index.get(id)?.collectionIds).toEqual([]);
    expect(a).toBeTruthy();
  });

  it("say when the folder in their filter is gone", async () => {
    const { send } = await setup();
    const folder = (await send("POST", "/folders", { name: "F" })).body.id;
    const made = (await send("POST", "/collections", { name: "C", filter: { folder_id: folder } }))
      .body;
    expect(made.filter_problem).toBeNull();
    await send("DELETE", `/folders/${folder}`);
    expect((await send("GET", `/collections/${made.id}`)).body).toMatchObject({
      filter_problem: "folder_not_found",
      files: 0,
    });
  });

  it("belong to one account", async () => {
    const { account, send } = await setup();
    const { id } = (await send("POST", "/collections", { name: "Mine" })).body;
    const project = (await send("POST", "/projects", { name: "Mine" })).body.id;
    const b = await account({ id: 2, login: "hubot" });
    expect((await b.call(`/library/collections/${id}`)).status).toBe(404);
    expect((await b.call(`/library/projects/${project}`, { method: "DELETE" })).status).toBe(404);
    expect((await b.call("/library/collections")).body.collections).toEqual([]);
  });

  it("never turns a stored filter into SQL, and stays under the limit of bound values", async () => {
    const { index, api, add } = await setup();
    add("a.png");
    const nasty = "x') OR 1=1 --";
    const words = Array.from({ length: 40 }, (_, i) => `w${i}`);
    const filter = {
      q: words.join(" "),
      kind: "image",
      source: "generated",
      provider: nasty,
      model: nasty,
      project: nasty,
      job_id: nasty,
      favorite: "false",
      min_rating: 1,
      color: "red",
      review: "approved",
      tags: words.slice(0, 30),
      cost: "known",
      min_cost_usd: 0,
      max_cost_usd: 1,
      used: "unknown",
      from: "2020-01-01",
      to: "2030-01-01",
    };
    const made = api.createCollection("Everything", filter);
    if (!("collection" in made)) throw new Error("not created");
    const all = { collectionId: made.collection.id, tags: words.slice(0, 30), query: filter.q };
    expect(api.list(all, `1.${none("med")}`)?.assets).toEqual([]);
    const { where, params } = assetConditions({ provider: nasty, tags: [nasty, nasty] });
    expect(where.join(" ")).not.toContain("1=1");
    expect(params).toContain(nasty);
    // Durable Object SQLite binds at most 100 values: both filters, a position and a limit.
    const most = assetConditions(parseFilter(filter)).params.length;
    expect(2 * most + 4).toBeLessThanOrEqual(100);
    expect(index.count({})).toBe(1);
  });
});

describe("cost and use", () => {
  const view = (run: object): JobView =>
    ({ status: "succeeded", result: { exitCode: 0, files: [], run } }) as never;
  const receipt = (cost: object) => ({
    ok: true,
    cost: { operation_id: "op-1", role: "charge", ...cost },
  });

  it("reads the cost of a run, and leaves it out when nobody knows it", () => {
    const cost = (run: object) => {
      const report = completionReport("j", "gemini generate", view(run));
      return [report?.costUsd, report?.costEstimated];
    };
    expect(cost(receipt({ status: "settled", actual_usd: 0.25 }))).toEqual([0.25, false]);
    expect(cost(receipt({ status: "computed", actual_usd: 0.04 }))).toEqual([0.04, true]);
    expect(cost({ ok: true, usage: { cost_usd: 0.5 } })).toEqual([0.5, false]);
    const local = { status: "settled", role: "none", actual_usd: 0, actual_source: "no_request" };
    expect(cost(receipt(local))).toEqual([0, false]);
    for (const unknown of [
      { ok: true },
      receipt({ status: "unknown" }),
      receipt({ status: "uncertain" }),
      // Fetching the result of an earlier paid run: that run's cost is not 0.
      receipt({ status: "unknown", role: "observation" }),
      receipt({ status: "unknown", role: "none" }),
    ]) {
      expect(cost(unknown)).toEqual([undefined, undefined]);
    }
  });

  it("never counts unknown as zero or as unused", async () => {
    const { a, w, api, add, send, names } = await setup().then((w) => ({ ...w, w }));
    for (const [jobId, costUsd] of [
      ["free", 0],
      ["paid", 0.3],
      ["dark", undefined],
    ] as const) {
      await a.seed(jobId, `${jobId}.png`);
      api.completeJob({
        jobId,
        status: "succeeded",
        command: "x",
        provider: null,
        model: null,
        files: [],
        ...(costUsd === undefined ? {} : { costUsd, costEstimated: false }),
      });
    }
    await w.settle(a.userId);
    const sorted = async (query: string) => (await names(query)).sort();
    expect(await sorted("max_cost_usd=0.1")).toEqual(["free.png"]);
    expect(await sorted("min_cost_usd=0")).toEqual(["free.png", "paid.png"]);
    expect(await sorted("cost=known")).toEqual(["free.png", "paid.png"]);
    expect(await sorted("cost=unknown")).toEqual(["dark.png"]);
    const dark = (await a.call("/library/assets?q=dark")).body.assets[0];
    expect(dark.origin.run_cost_usd).toBeNull();
    expect(dark.last_used_at).toBeNull();

    expect(await names("used=known")).toEqual([]);
    expect(await sorted("used=unknown")).toEqual(["dark.png", "free.png", "paid.png"]);
    await a.call(`/library/assets/${dark.id}/download`);
    expect(await names("used=known")).toEqual(["dark.png"]);
    expect((await a.call(`/library/assets/${dark.id}`)).body.last_used_at).toMatch(/^20/);
    add("late.png");
    const bad = await send("GET", "/assets?min_cost_usd=2&max_cost_usd=1");
    expect(bad.body.error.code).toBe("bad_request");
    expect((await send("GET", "/assets?max_cost_usd=cheap")).body.error.code).toBe("bad_request");
  });
});

describe("every client", () => {
  it("manages projects and collections alike", async () => {
    const { a, add } = await setup();
    const id = add("a.png");
    const token = await authorizeAndGetToken(a.browser, await registerClient(a.browser));
    const mcp = async (tool: string, args: object): Promise<Json> => {
      const answer = await mcpCall(a.browser, token, "tools/call", { name: tool, arguments: args });
      return ((await answer.json()) as Json).result.structuredContent;
    };
    const read = (args: object) => mcp("multix_library", args);
    const organize = (args: object) => mcp("multix_library_organize", args);
    process.env.MULTIX_REMOTE_URL = "https://multix.example";
    process.env.MULTIX_API_KEY = await a.key(["library:read", "library:write"]);
    globalThis.fetch = ((input: string, init?: RequestInit) =>
      a.browser.request(
        String(input).slice("https://multix.example".length),
        init as never,
      )) as never;
    cliRun.json = true;
    const cli = async (...args: string[]): Promise<Json> => {
      const program = new Command();
      registerLibraryCommands(program);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        await program.parseAsync(["node", "multix", "library", ...args]);
        return JSON.parse(String(log.mock.calls.at(-1)?.[0]));
      } catch (error) {
        const known = classifyError(error);
        return known.remote_code ?? known.code;
      } finally {
        log.mockRestore();
      }
    };

    const project = await cli("projects", "create", "Web");
    const manual = await organize({ action: "create_collection", name: "Press" });
    const smart = await cli("collections", "create", "Good", "--smart", "--min-rating", "4");
    expect(smart).toMatchObject({ kind: "smart", filter: { min_rating: 4 } });
    expect(await cli("collections", "create", "x", "--kind", "image")).toBe("INVALID_INPUT");
    expect(await cli("collections", "create", "x", "--smart")).toBe("INVALID_INPUT");
    await cli("edit", id, "--project", project.id, "--add-to", manual.id, "--rating", "5");
    const asset = (await a.call(`/library/assets/${id}`)).body;
    expect(asset).toMatchObject({ project: "Web", collection_ids: [manual.id] });
    for (const collection of [manual, smart]) {
      expect((await cli("list", "--collection", collection.id)).assets).toEqual([asset]);
      const listed = await read({ action: "list", collection_id: collection.id });
      expect(listed.assets).toEqual([asset]);
    }
    expect((await cli("list", "--project", "web", "--cost", "unknown")).assets).toEqual([asset]);

    const changed = await organize({
      action: "update_collection",
      collection_id: smart.id,
      filter: { min_rating: 5, tags: ["x"] },
    });
    expect(changed).toMatchObject({ filter_version: 2, files: 0 });
    const shown = await cli("collections", "show", smart.id);
    expect(shown).toEqual(await read({ action: "collection", id: smart.id }));
    expect(shown).toEqual((await a.call(`/library/collections/${smart.id}`)).body);
    expect(await cli("projects")).toEqual(await read({ action: "projects" }));
    expect(await cli("collections")).toEqual(await read({ action: "collections" }));

    await organize({ action: "rename_project", project_id: project.id, name: "Site" });
    expect(await cli("projects", "rename", project.id, "Site 2")).toMatchObject({ name: "Site 2" });
    const outer = await cli("folders", "create", "Outer");
    const inner = await cli("folders", "create", "Inner");
    expect(
      await organize({ action: "move_folder", folder_id: inner.id, parent_id: outer.id }),
    ).toMatchObject({ parent_id: outer.id });
    expect(await cli("folders", "move", outer.id, "--in", inner.id)).toBe("folder_cycle");
    expect(await cli("folders", "move", inner.id)).toMatchObject({ parent_id: null });

    expect(await cli("collections", "delete", manual.id)).toMatchObject({ deleted: true });
    await organize({ action: "delete_collection", collection_id: smart.id });
    await organize({ action: "delete_project", project_id: project.id });
    expect((await a.call(`/library/assets/${id}`)).body).toMatchObject({
      project_id: null,
      collection_ids: [],
    });
  });
});

describe("dashboard", () => {
  it("sorts files and keeps filters as a collection without script", async () => {
    const { a, add, api, index } = await setup();
    const id = add("a.png");
    const page = async (query = "") =>
      (await a.browser.request(`/dashboard/library${query}`)).text();
    const csrf = hiddenField(await page(), "csrf");
    const post = (path: string, ...fields: [string, string][]) =>
      a.browser.post(`/dashboard/library/${path}`, [["csrf", csrf], ...fields]);

    await post("projects", ["intent", "create"], ["name", "Web & app"]);
    const [project] = api.projects();
    await post("collections", ["intent", "create"], ["name", "Press"]);
    const [press] = api.collections();
    await post(
      "edit",
      ["id", id],
      ["project_id", project?.id as string],
      ["add_to_collections", press?.id as string],
    );
    expect(index.get(id)).toMatchObject({
      projectName: "Web & app",
      collectionIds: [press?.id],
    });
    const detail = await page(`?file=${id}`);
    expect(detail).toContain("Take out of Press");
    expect(detail).toContain("<dt>Cost</dt><dd>Not known</dd>");
    expect(detail).toContain("<dt>Last opened</dt><dd>Not known</dd>");
    const inPress = await page(`?collection_id=${press?.id}`);
    expect(inPress).toContain("Take out of this collection");
    // "All files" leaves the collection, and is not the place that is open while in it.
    expect(inPress).toContain('<a href="/dashboard/library"><span>All files</span>');
    expect(await page()).toContain('<a href="/dashboard/library" aria-current="page"><span>All');
    await post("edit", ["id", id], ["quick", `remove_from_collections:${press?.id}`]);
    expect(index.get(id)?.collectionIds).toEqual([]);

    const back: [string, string] = ["back", "kind=image&view=list"];
    expect(await page("?kind=image")).toContain("Keep these filters as a collection");
    const kept = await post("collections", back, ["intent", "create-smart"], ["name", "Pictures"]);
    const smart = api.collections().find(({ name }) => name === "Pictures");
    expect(smart?.filter?.filter).toEqual({ kind: "image" });
    expect(kept.headers.get("location")).toBe(
      `/dashboard/library?collection_id=${smart?.id}&view=list&notice=collection-saved`,
    );
    const open = await page(`?collection_id=${smart?.id}`);
    expect(open).toContain("Type: Images");
    expect(open).toContain(`kind=image&#38;editing=${smart?.id}`);
    expect(await page(`?kind=image&editing=${smart?.id}`)).toContain("Save the filters");
    await post(
      "collections",
      ["back", `kind=video&editing=${smart?.id}`],
      ["intent", "filter"],
      ["collection_id", smart?.id as string],
    );
    expect(api.collection(smart?.id as string)).toMatchObject({ files: 0, filter: { version: 2 } });
    expect(await page(`?collection_id=${none("col")}`)).toContain("no longer exists");
    const gone = await post(
      "collections",
      ["intent", "delete"],
      ["collection_id", smart?.id as string],
      ["back", `collection_id=${smart?.id}`],
    );
    expect(gone.headers.get("location")).toBe("/dashboard/library?notice=collection-deleted");
  });
});

describe("upgrade", () => {
  it("makes projects of the labels files carry", () => {
    const sql = memorySql();
    migrateLibrary(sql, 3);
    for (const [i, project] of ["Đà Lạt", "đà lạt", "web", null].entries()) {
      const id = `med_${String(i).padStart(32, "0")}`;
      sql.exec(
        `INSERT INTO assets (id, name, kind, source, project, current_version, search_text, created_at,
           indexed_at, updated_at) VALUES (?, 'a.png', 'image', 'synced', ?, 1, 'a.png', ?, 5, 5)`,
        id,
        project,
        i,
      );
      sql.exec(
        `INSERT INTO asset_versions (asset_id, version, binding_id, object_key, bytes, project, stored_at)
         VALUES (?, 1, 'sb', ?, 9, ?, 5)`,
        id,
        `k/${i}`,
        project,
      );
    }
    const index = new LibraryIndex(sql);
    expect(index.projects.list().map((p) => [p.name, p.files])).toEqual([
      ["web", 1],
      ["Đà Lạt", 2],
    ]);
    expect(index.list({ project: "ĐÀ LẠT" }).assets).toHaveLength(2);
    expect(index.list({ cost: "known" }).assets).toEqual([]);
    expect(index.list({}).assets.at(-1)).toMatchObject({ costUsd: null, project: "Đà Lạt" });
  });
});
