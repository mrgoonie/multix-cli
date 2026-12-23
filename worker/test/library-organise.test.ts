/** Naming, labelling and sorting files, through every client and at scale. */

import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { registerLibraryCommands } from "../../src/commands/library/index.js";
import { classifyError } from "../../src/core/error-classify.js";
import { LibraryIndex } from "../src/library/library-index.js";
import { migrateLibrary } from "../src/library/library-schema.js";
import type { ObjectRecord } from "../src/library/library-types.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { SETTINGS } from "./library-helpers.js";
import { READ, librarySetup } from "./library-rest.js";
import { authorizeAndGetToken, hiddenField, mcpCall, registerClient } from "./oauth-harness.js";
import { memorySql } from "./usage-sql.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON of several clients, compared as data
type Json = any;
const NOWHERE = `med_${"0".repeat(32)}`;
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
  const { index } = w.core(a.userId);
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
  const send = (method: string, body: object) => ({ method, body: JSON.stringify(body) });
  const names = async (query: string) =>
    (await a.call(`/library/assets?${query}`)).body.assets.map((f: Json) => f.name);
  return { ...w, index, add, send, names, bindingId };
}

describe("labels", () => {
  it("renames a file without touching the stored object, its id or its reference", async () => {
    const { a, s3, index, add, send, bindingId } = await setup();
    const id = add("IMG_0001.png", { sha256: "ab" });
    const before = index.get(id);
    const renamed = await a.call(`/library/assets/${id}`, send("PATCH", { name: "Hero shot" }));
    expect(renamed.body).toMatchObject({
      id,
      ref: `multix://media/${id}`,
      name: "Hero shot.png",
      original_name: "IMG_0001.png",
      version: 1,
    });
    expect(index.get(id)).toMatchObject({ key: before?.key, bindingId });
    expect(s3.requests).toEqual([]);
    // Found under both names, and the same content under the first name is still the same file.
    for (const q of ["hero", "img_0001"]) {
      expect((await a.call(`/library/assets?q=${q}`)).body.assets).toHaveLength(1);
    }
    expect(index.findSame(bindingId, "IMG_0001.png", 3, "ab")).toBe(id);
    // A later sighting of the object fills in details and keeps the chosen name.
    index.record({
      ...(before as never as ObjectRecord),
      key: before?.key ?? "",
      name: "IMG_0001.png",
      storedAt: 1,
      model: "nano",
    });
    expect(index.get(id)).toMatchObject({ name: "Hero shot.png", model: "nano" });
    expect((await a.call("/library/assets?q=hero+nano")).body.assets).toHaveLength(1);
  });

  it("filters by every label, and by the lack of one", async () => {
    const { a, add, send, names } = await setup();
    const [one, two] = [add("one.png", { model: "nano" }), add("two.png"), add("three.mp4")];
    const changed = await a.call(
      `/library/assets/${one}`,
      send("PATCH", {
        favorite: true,
        rating: 4,
        color: "blue",
        review: "approved",
        tags: ["#Summer  Sale", "summer sale", "Đà Lạt"],
      }),
    );
    expect(changed.body).toMatchObject({ rating: 4, tags: ["summer sale", "đà lạt"] });
    await a.call(`/library/assets/${two}`, send("PATCH", { rating: 2, review: "needs_review" }));
    for (const [query, expected] of [
      ["favorite=true", ["one.png"]],
      ["favorite=false", ["three.mp4", "two.png"]],
      ["min_rating=3", ["one.png"]],
      // Nobody rated three.mp4; that is not a low rating.
      ["min_rating=1", ["two.png", "one.png"]],
      ["color=blue", ["one.png"]],
      ["review=none", ["three.mp4"]],
      ["review=needs_review", ["two.png"]],
      ["tags=summer%20sale", ["one.png"]],
      ["tags=summer%20sale,other", []],
      ["q=da%20lat", ["one.png"]],
      ["model=nano", ["one.png"]],
      ["from=2023-11-14&to=2023-11-14", ["three.mp4", "two.png", "one.png"]],
      ["to=2023-11-13", []],
      ["from=2023-11-14T22:13:22Z", ["three.mp4", "two.png"]],
    ] as const) {
      expect(await names(query), query).toEqual(expected);
    }
    for (const query of [
      "favorite=maybe",
      "min_rating=9",
      "color=pink",
      "folder_id=x",
      "from=2023-02-31",
      "from=2023-02-02&to=2023-02-01",
    ]) {
      expect((await a.call(`/library/assets?${query}`)).body.error.code, query).toBe("bad_request");
    }
    const cleared = await a.call(
      `/library/assets/${one}`,
      send("PATCH", { favorite: false, rating: 0, color: null, review: "none", tags: [] }),
    );
    expect(cleared.body).toMatchObject({
      favorite: false,
      rating: null,
      color: null,
      review: null,
      tags: [],
    });
  });

  it("changes several files and reports each one that could not be changed", async () => {
    const { a, add, send } = await setup();
    const full = add("full.png");
    const ok = add("ok.png");
    const tags = Array.from({ length: 30 }, (_, i) => `t${i}`);
    await a.call(`/library/assets/${full}`, send("PATCH", { tags }));
    const body = {
      ids: [full, `multix://media/${ok}`, NOWHERE, "junk"],
      changes: { add_tags: ["new"], rating: 5 },
    };
    const { status, body: answer } = await a.call("/library/assets/edit", send("POST", body));
    expect(status).toBe(200);
    expect(answer).toMatchObject({ changed: 1, failed: 3 });
    expect(answer.results.map((r: Json) => [r.id, r.ok, r.error?.code ?? null])).toEqual([
      [full, false, "too_many_tags"],
      [ok, true, null],
      [NOWHERE, false, "not_found"],
      ["junk", false, "not_found"],
    ]);
    // A file that failed is unchanged as a whole.
    expect((await a.call(`/library/assets/${full}`)).body).toMatchObject({
      rating: null,
      tags: tags.sort(),
    });
    for (const bad of [
      { ids: [ok], changes: {} },
      { ids: [ok], changes: { object_key: "x" } },
      { ids: [ok, full], changes: { name: "same.png" } },
      { ids: [], changes: { rating: 1 } },
      { ids: Array(101).fill(ok), changes: { rating: 1 } },
      { ids: [ok], changes: { tags: ["a,b"] } },
    ]) {
      expect((await a.call("/library/assets/edit", send("POST", bad))).body.error.code).toBe(
        "bad_request",
      );
    }
  });

  it("keeps labels to their account and to keys that may write", async () => {
    const { a, account, add, send } = await setup();
    const id = add("mine.png");
    const { folders } = (await a.call("/library/folders")).body;
    expect(folders).toEqual([]);
    const folder = (await a.call("/library/folders", send("POST", { name: "Mine" }))).body;
    const b = await account({ id: 2, login: "hubot" });
    const foreign = await b.call(`/library/assets/${id}`, send("PATCH", { rating: 1 }));
    expect(foreign.body.error.code).toBe("not_found");
    expect((await b.call(`/library/folders/${folder.id}`, { method: "DELETE" })).status).toBe(404);
    const reader = await a.key(READ);
    expect(
      (await a.call(`/library/assets/${id}`, send("PATCH", { rating: 1 }), reader)).status,
    ).toBe(403);
    expect((await a.call("/library/tags", {}, reader)).status).toBe(200);
  });
});

describe("folders", () => {
  it("holds files and folders, and gives them back when it is removed", async () => {
    const { a, s3, add, send, names } = await setup();
    const id = add("a.png");
    const make = async (name: string, parent_id?: string) =>
      a.call("/library/folders", send("POST", { name, parent_id }));
    const top = (await make("  Campaigns ")).body;
    expect(top).toMatchObject({ name: "Campaigns", parent_id: null, files: 0 });
    expect((await make("campaigns")).body.error.code).toBe("name_taken");
    const inner = (await make("Summer", top.id)).body;
    expect((await make("Campaigns", top.id)).status).toBe(201);
    expect((await make("x", `fld_${"0".repeat(32)}`)).body.error.code).toBe("folder_not_found");
    expect((await make("a/b")).body.error.code).toBe("bad_request");

    await a.call(`/library/assets/${id}`, send("PATCH", { folder_id: inner.id }));
    expect(await names(`folder_id=${inner.id}`)).toEqual(["a.png"]);
    expect(await names(`folder_id=${top.id}`)).toEqual([]);
    expect(await names("folder_id=none")).toEqual([]);
    const missing = { ids: [id], changes: { folder_id: `fld_${"0".repeat(32)}` } };
    expect((await a.call("/library/assets/edit", send("POST", missing))).body.error.code).toBe(
      "folder_not_found",
    );

    const renamed = await a.call(
      `/library/folders/${inner.id}`,
      send("PATCH", { name: "Summer 26" }),
    );
    expect(renamed.body).toMatchObject({ id: inner.id, name: "Summer 26", files: 1 });
    // "Campaigns" inside "Campaigns" may move up into the place its parent leaves.
    expect((await a.call(`/library/folders/${top.id}`, { method: "DELETE" })).status).toBe(200);
    const { folders } = (await a.call("/library/folders")).body;
    expect(folders.map((f: Json) => [f.name, f.parent_id])).toEqual([
      ["Campaigns", null],
      ["Summer 26", null],
    ]);
    expect(await names(`folder_id=${inner.id}`)).toEqual(["a.png"]);
    await a.call(`/library/folders/${inner.id}`, { method: "DELETE" });
    expect(await names("folder_id=none")).toEqual(["a.png"]);
    expect(s3.requests).toEqual([]);
  });
});

describe("every client", () => {
  it("edits, lists tags and manages folders alike", async () => {
    const { a, add } = await setup();
    const id = add("a.png");
    const token = await authorizeAndGetToken(a.browser, await registerClient(a.browser));
    const mcp = async (tool: string, args: object): Promise<Json> => {
      const response = await mcpCall(a.browser, token, "tools/call", {
        name: tool,
        arguments: args,
      });
      return ((await response.json()) as Json).result.structuredContent;
    };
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
        return classifyError(error).remote_code;
      } finally {
        log.mockRestore();
      }
    };

    const folder = await cli("folders", "create", "Drafts");
    const inner = await mcp("multix_library_organize", {
      action: "create_folder",
      name: "Old",
      parent_id: folder.id,
    });
    expect(await cli("folders", "create", "drafts")).toBe("name_taken");
    const byCli = await cli(
      "edit",
      id,
      "--favorite",
      "--rating",
      "3",
      "--add-tags",
      "a,b",
      "--folder",
      inner.id,
    );
    expect(byCli.results[0].asset).toMatchObject({
      favorite: true,
      rating: 3,
      tags: ["a", "b"],
      folder_id: inner.id,
    });
    const byMcp = await mcp("multix_library_organize", {
      action: "edit",
      ids: [`multix://media/${id}`, NOWHERE],
      changes: { favorite: false, rating: 0, remove_tags: ["a"], review: "approved" },
    });
    expect(byMcp).toMatchObject({ changed: 1, failed: 1 });
    expect(await cli("edit", id, NOWHERE, "--no-favorite", "--color", "red")).toMatchObject({
      failed: 1,
    });
    expect(process.exitCode).toBe(1);

    const asset = (await a.call(`/library/assets/${id}`)).body;
    expect(asset).toMatchObject({
      favorite: false,
      rating: null,
      tags: ["b"],
      review: "approved",
      color: "red",
    });
    expect(
      await cli("list", "--review", "approved", "--tags", "b", "--folder", inner.id),
    ).toMatchObject({ assets: [asset] });
    expect(
      await mcp("multix_library", { action: "list", tags: ["b"], color: "red" }),
    ).toMatchObject({ assets: [asset] });
    const tags = { tags: [{ tag: "b", files: 1 }] };
    expect([
      await cli("tags"),
      await mcp("multix_library", { action: "tags" }),
      (await a.call("/library/tags")).body,
    ]).toEqual([tags, tags, tags]);
    expect(await cli("folders", "rename", inner.id, "Older")).toMatchObject({
      name: "Older",
      files: 1,
    });
    expect(
      await mcp("multix_library_organize", { action: "delete_folder", folder_id: folder.id }),
    ).toMatchObject({ deleted: true });
    const folders = (await a.call("/library/folders")).body;
    expect(folders.folders).toMatchObject([{ name: "Older", parent_id: null }]);
    expect([await cli("folders"), await mcp("multix_library", { action: "folders" })]).toEqual([
      folders,
      folders,
    ]);
  });
});

describe("dashboard browser", () => {
  const open = async (w: Awaited<ReturnType<typeof setup>>, query = "") => {
    const response = await w.a.browser.request(`/dashboard/library${query}`);
    return { status: response.status, headers: response.headers, html: await response.text() };
  };
  const post = (
    w: Awaited<ReturnType<typeof setup>>,
    path: string,
    fields: [string, string][],
    json = false,
  ) =>
    w.a.browser.request(`/dashboard/library/${path}`, {
      method: "POST",
      headers: {
        origin: "https://mcp.example.com",
        "content-type": "application/x-www-form-urlencoded",
        ...(json ? { accept: "application/json" } : {}),
      },
      body: new URLSearchParams(fields).toString(),
    });

  it("shows the first page of 10,000 files without asking the bucket for anything", async () => {
    const w = await setup();
    w.index.sql.transaction(() => {
      for (let i = 0; i < 10_000; i++) w.add(`f${i}.png`);
    });
    for (const view of ["grid", "list", "masonry", "timeline"]) {
      const page = await open(w, `?view=${view}`);
      expect(page.html.split("data-id=").length - 1, view).toBe(50);
      expect(page.html).toContain("data-more");
      expect(page.html.length).toBeLessThan(200_000);
    }
    expect(w.s3.requests).toEqual([]);
    const next =
      /data-more href="([^"]+)"/.exec((await open(w)).html)?.[1]?.replace(/&#38;/g, "&") ?? "";
    const part = JSON.parse(
      (await open(w, `${next.slice("/dashboard/library".length)}&part=items`)).html,
    );
    expect(part).toMatchObject({ count: 50, next: expect.stringContaining("cursor=") });
    expect(w.s3.requests).toEqual([]);
  });

  it("allows its own script and pictures on this page only", async () => {
    const w = await setup();
    const { headers, html } = await open(w);
    const csp = headers.get("content-security-policy") ?? "";
    expect(csp).toContain("https://mcp.example.com/dashboard/library/app/;");
    expect(csp).not.toMatch(/script-src[^;]*('self'|'unsafe)/);
    const other = await w.a.browser.request("/dashboard");
    expect(other.headers.get("content-security-policy")).not.toContain("/dashboard/library/app/");
    const src = /<script type="module" src="([^"]+)"/.exec(html)?.[1] ?? "";
    const script = await w.a.browser.request(src);
    expect(script.headers.get("content-type")).toContain("text/javascript");
    expect(script.headers.get("cache-control")).toContain("immutable");
    expect((await w.a.browser.request("/dashboard/library/app/constructor")).status).toBe(404);
  });

  it("changes files with a plain form, and says which ones failed", async () => {
    const w = await setup();
    const [one, two] = [w.add("<i>one</i>.png"), w.add("two.png")];
    const { html } = await open(w, "?q=png&view=list");
    expect(html).not.toContain("<i>one");
    const csrf = hiddenField(html, "csrf");
    const base: [string, string][] = [
      ["csrf", csrf],
      ["back", "q=png&view=list&evil=1"],
      ["id", one],
    ];
    const saved = await post(w, "edit", [...base, ["rating", "5"], ["color", ""]]);
    expect(saved.headers.get("location")).toBe(
      "/dashboard/library?q=png&view=list&notice=library-saved",
    );
    expect(w.index.get(one)).toMatchObject({ rating: 5, color: null });
    const partly = await post(w, "edit", [...base, ["id", NOWHERE], ["quick", "review:approved"]]);
    expect(await partly.text()).toContain("1 file(s) changed, 1 not changed");
    const json = await (
      await post(
        w,
        "edit",
        [
          ["csrf", csrf],
          ["back", ""],
          ["id", two],
          ["id", NOWHERE],
          ["add_tags", "x"],
        ],
        true,
      )
    ).json();
    expect(json).toMatchObject({
      changed: 1,
      failed: 1,
      problems: { [NOWHERE]: "This file is not in your library." },
    });
    expect((json as Json).items[two]).toContain(`data-id="${two}"`);
    const refused = await post(w, "edit", [
      ["csrf", "wrong"],
      ["id", two],
      ["rating", "1"],
    ]);
    expect(refused.status).toBe(403);

    // The details form sends every field; an unchecked box and empty tags count.
    const detail = await open(w, `?file=${two}`);
    expect(detail.html).toContain(`multix://media/${two}`);
    await post(w, "edit", [
      ["csrf", csrf],
      ["id", two],
      ["name", "deux.png"],
      ["favorite", "false"],
      ["rating", "none"],
      ["tags", ""],
    ]);
    expect(w.index.get(two)).toMatchObject({ name: "deux.png", tags: [], favorite: false });
    expect((await open(w, `?file=${NOWHERE}`)).html).toContain("This file is not in your library.");
  });

  it("manages folders with plain forms", async () => {
    const w = await setup();
    const csrf = hiddenField((await open(w)).html, "csrf");
    const send = (...fields: [string, string][]) => post(w, "folders", [["csrf", csrf], ...fields]);
    await send(["intent", "create"], ["name", "Sách & ảnh"]);
    const [folder] = w.core(w.a.userId).api.folders();
    const id = folder?.id as string;
    expect((await open(w)).html).toContain("Sách &#38; ảnh");
    const again = await send(["intent", "create"], ["name", "sách & ảnh"]);
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("already a folder with this name");
    await send(["intent", "rename"], ["folder_id", id], ["name", "Mới"]);
    expect((await open(w, `?folder_id=${id}`)).html).toContain("Change Mới");
    const gone = await send(["intent", "delete"], ["folder_id", id], ["back", `folder_id=${id}`]);
    expect(gone.headers.get("location")).toBe("/dashboard/library?notice=folder-deleted");
    expect(w.core(w.a.userId).api.folders()).toEqual([]);
  });

  it("sends pictures from its own origin, and nothing that could run", async () => {
    const w = await setup();
    const put = (name: string, mime: string, bytes?: number) => {
      const key = `multix/p/${name}`;
      w.s3.objects.set(`media/${key}`, { body: new Uint8Array([1, 2, 3]), mime, storedAt: 1 });
      return w.index.record({
        bindingId: w.bindingId,
        key,
        name,
        mime,
        bytes: bytes ?? 3,
        source: "uploaded",
        storedAt: 1,
      }).assetId;
    };
    const preview = (id: string) => w.a.browser.request(`/dashboard/library/${id}/preview`);
    const shown = await preview(put("a.png", "image/png"));
    expect(new Uint8Array(await shown.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(Object.fromEntries(shown.headers)).toMatchObject({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, max-age=86400",
    });
    for (const id of [
      put("a.svg", "image/svg+xml"),
      put("a.html", "text/html"),
      put("big.png", "image/png", 16 * 1024 * 1024),
      NOWHERE,
    ]) {
      expect((await preview(id)).status).toBe(404);
    }
    const gone = put("gone.png", "image/png");
    w.s3.objects.delete("media/multix/p/gone.png");
    expect((await preview(gone)).status).toBe(410);
    expect((await open(w)).html).toContain("deleted from the bucket");
    const visitor = await w.a.browser.request("/dashboard/library", {});
    expect(visitor.status).toBe(200);
  });
});

describe("upgrade", () => {
  it("adds labels and folders to an older library without losing anything", () => {
    const sql = memorySql();
    migrateLibrary(sql, 2);
    sql.exec(
      `INSERT INTO assets (id, name, kind, source, project, current_version, search_text, created_at,
         indexed_at, updated_at) VALUES (?, 'a.png', 'image', 'synced', 'web', 1, 'a.png web', 5, 5, 5)`,
      NOWHERE,
    );
    sql.exec(
      `INSERT INTO asset_versions (asset_id, version, binding_id, object_key, bytes, stored_at)
       VALUES (?, 1, 'sb', 'k/a.png', 9, 5)`,
      NOWHERE,
    );
    const index = new LibraryIndex(sql);
    expect(index.list({ query: "web" }).assets).toMatchObject([
      { id: NOWHERE, key: "k/a.png", favorite: false, rating: null, review: null, tags: [] },
    ]);
  });
});
