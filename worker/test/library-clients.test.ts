/**
 * REST, MCP, the CLI and the dashboard answer with the same ids, pages and error codes.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { registerLibraryCommands } from "../../src/commands/library/index.js";
import { registerVideoCommands } from "../../src/commands/video/index.js";
import { classifyError } from "../../src/core/error-classify.js";
import { _resetOutputDir } from "../../src/core/output-dir.js";
import { parseAnalysis } from "../../src/video-analysis/analysis-document.js";
import { writeSidecar } from "../../src/video-analysis/analyze-file.js";
import { LIBRARY_SCHEMA_VERSION } from "../src/library/library-schema.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { analysisD1 } from "./analysis-d1.js";
import { OTHER_BUCKET, SETTINGS, world } from "./library-helpers.js";
import { BOTH, READ, librarySetup } from "./library-rest.js";
import { authorizeAndGetToken, hiddenField, mcpCall, registerClient } from "./oauth-harness.js";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const SERVER = "https://multix.example";
// biome-ignore lint/suspicious/noExplicitAny: JSON of three clients, compared as data
type Json = any;
const originalFetch = globalThis.fetch;
const env = { ...process.env };
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-library-clients-"));
  process.env.MULTIX_OUTPUT_DIR = dir;
  process.env.MULTIX_REMOTE_URL = SERVER;
  _resetOutputDir();
  cliRun.json = true;
});
afterEach(() => {
  process.env = { ...env };
  globalThis.fetch = originalFetch;
  cliRun.json = false;
  _resetOutputDir();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

type Setup = Awaited<ReturnType<typeof librarySetup>>;
type Account = Setup["a"];

async function clientsOf(w: Setup, account: Account) {
  const { browser } = account;
  const token = await authorizeAndGetToken(browser, await registerClient(browser));
  const mcp = async (tool: string, args: object): Promise<Json> => {
    const response = await mcpCall(browser, token, "tools/call", { name: tool, arguments: args });
    const { result } = (await response.json()) as Json;
    return { failed: Boolean(result.isError), data: result.structuredContent };
  };
  const useCli = (key: string) => {
    process.env.MULTIX_API_KEY = key;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      return url.startsWith(SERVER)
        ? browser.request(url.slice(SERVER.length), init as never)
        : w.s3.fetch(url, init as never);
    }) as typeof fetch;
  };
  /** A CLI command's JSON data, or the code the server answered with. */
  const command = async (...args: string[]): Promise<Json> => {
    const program = new Command();
    registerLibraryCommands(program);
    registerVideoCommands(program);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await program.parseAsync(["node", "multix", ...args]);
      return { data: JSON.parse(String(log.mock.calls.at(-1)?.[0])) };
    } catch (error) {
      const info = classifyError(error);
      return { code: info.remote_code ?? info.code };
    } finally {
      log.mockRestore();
    }
  };
  const cli = (...args: string[]) => command("library", ...args);
  const videoCli = (...args: string[]) => command("video", ...args);
  const page = async (query = "") => {
    const response = await browser.request(`/dashboard/library${query}`);
    return { status: response.status, html: await response.text() };
  };
  useCli(await account.key(BOTH));
  return { mcp, cli, videoCli, useCli, page };
}

/** One file of each source: made by a job, synced by the CLI and uploaded over MCP. */
async function fixtures() {
  const w = await librarySetup();
  const { a } = w;
  await a.connect(SETTINGS);
  const clients = await clientsOf(w, a);
  const { mcp, cli } = clients;
  await a.seed("11111111-1111-4111-8111-111111111111", "generated.png", "JOB");
  await a.scan();

  const recorded = path.join(dir, "synced.mp3");
  fs.writeFileSync(recorded, "SPEECH");
  process.env.MULTIX_HISTORY_FILE = path.join(dir, "history.jsonl");
  process.env.MULTIX_LIBRARY_SYNC_FILE = path.join(dir, "sync.json");
  process.env.MULTIX_HISTORY = "";
  expect((await cli("sync", "on")).data).toMatchObject({ enabled: true });
  const entry = {
    v: 1,
    id: "h_1",
    ts: new Date(Date.now() + 1000).toISOString(),
    cwd: dir,
    command: "elevenlabs tts",
    provider: "elevenlabs",
    outputs: [{ path: "synced.mp3", bytes: 6, sha256: sha256("SPEECH") }],
  };
  fs.writeFileSync(process.env.MULTIX_HISTORY_FILE, `${JSON.stringify(entry)}\n`);
  expect((await cli("sync", "run")).data.files).toHaveLength(1);

  const content = "UPLOADED";
  const file = {
    name: "uploaded.pdf",
    bytes: content.length,
    sha256: sha256(content),
  };
  const started = await mcp("multix_library_manage", { action: "start_upload", ...file });
  const { id, send } = started.data;
  await w.s3.fetch(send.url, { method: "PUT", headers: send.headers, body: content });
  const uploaded = await mcp("multix_library_manage", { action: "finish_upload", id });
  expect(uploaded).toMatchObject({ failed: false, data: { source: "uploaded" } });
  return { ...w, ...clients };
}

describe("one library, every client", () => {
  it("gives the same files, pages and filters", async () => {
    const { a, mcp, cli, page } = await fixtures();
    const rest = (await a.call("/library/assets")).body;
    expect(rest.assets.map((f: Json) => f.source).sort()).toEqual([
      "generated",
      "synced",
      "uploaded",
    ]);
    expect((await mcp("multix_library", { action: "list" })).data).toEqual(rest);
    expect((await cli("list")).data).toEqual(rest);
    const { html } = await page();
    for (const file of rest.assets) {
      expect(html).toContain(`data-id="${file.id}"`);
      expect((await page(`?file=${file.id}`)).html).toContain(`/dashboard/library/${file.id}/open`);
      const same = (await a.call(`/library/assets/${file.id}`)).body;
      expect((await mcp("multix_library", { action: "get", id: file.ref })).data).toEqual(same);
      expect((await cli("get", file.ref)).data).toEqual(same);
    }

    const first = (await a.call("/library/assets?limit=2")).body;
    expect(first.assets).toHaveLength(2);
    const cursor = first.next_cursor;
    expect((await mcp("multix_library", { action: "list", limit: 2 })).data).toEqual(first);
    expect((await cli("list", "--limit", "2")).data).toEqual(first);
    const second = (await a.call(`/library/assets?limit=2&cursor=${cursor}`)).body;
    expect(second).toMatchObject({ assets: [{ id: rest.assets[2].id }], next_cursor: null });
    expect((await mcp("multix_library", { action: "list", limit: 2, cursor })).data).toEqual(
      second,
    );
    expect((await cli("list", "--limit", "2", "--cursor", cursor)).data).toEqual(second);

    const synced = (await a.call("/library/assets?source=synced")).body;
    expect(synced.assets).toHaveLength(1);
    expect((await mcp("multix_library", { action: "list", source: "synced" })).data).toEqual(
      synced,
    );
    expect((await cli("list", "--source", "synced")).data).toEqual(synced);
    const filtered = (await page("?source=synced")).html;
    expect(filtered).toContain("synced.mp3");
    expect(filtered).not.toContain("uploaded.pdf");

    const status = (await a.call("/library")).body;
    expect(status.assets).toMatchObject({ total: 3 });
    expect((await mcp("multix_library", { action: "status" })).data).toEqual(status);
    expect((await cli("status")).data).toEqual(status);
  });

  it("opens each file with a fresh link after an older one expired", async () => {
    const { a, mcp, cli, browser, s3, clock } = await (async () => {
      const f = await fixtures();
      return { ...f, browser: f.a.browser };
    })();
    const [file] = (await a.call("/library/assets?q=uploaded")).body.assets;
    const old = await mcp("multix_library", {
      action: "download",
      id: file.id,
      expires_seconds: 60,
    });
    expect(await (await s3.fetch(old.data.url)).text()).toBe("UPLOADED");
    clock.set(Date.now() + 120_000);
    expect((await s3.fetch(old.data.url)).status).toBe(403);

    const links = [
      (await a.call(`/library/assets/${file.id}/download`)).body.url,
      (await mcp("multix_library", { action: "download", id: file.ref })).data.url,
      (await cli("download", file.ref, "--link")).data.url,
      (await browser.request(`/dashboard/library/${file.id}/open`)).headers.get("location"),
    ];
    for (const link of links) expect(await (await s3.fetch(link)).text()).toBe("UPLOADED");
    const saved = (await cli("download", file.id)).data;
    expect(fs.readFileSync(saved.path, "utf8")).toBe("UPLOADED");
    const again = (await cli("download", file.id)).data;
    expect(again.path).toBe(path.join(dir, `uploaded-${file.id}.pdf`));
  });

  it("names, resolves and matches files alike", async () => {
    const { a, mcp, cli } = await fixtures();
    const [file] = (await a.call("/library/assets?q=generated")).body.assets;
    const project = (await cli("projects", "create", "Summer Sale")).data;
    const named = await cli("edit", file.id, "--project", project.id, "--alias", "Hero Shot");
    expect(named.data.results[0].asset.alias_ref).toBe("@summer-sale/hero-shot");
    for (const ref of [file.ref, `${file.ref}@1`, "@summer-sale/hero-shot"]) {
      const found = (await a.call(`/library/resolve?${new URLSearchParams({ ref })}`)).body;
      expect(found).toMatchObject({ pinned_ref: `${file.ref}@1`, asset: { id: file.id } });
      expect((await mcp("multix_library", { action: "resolve", id: ref })).data).toEqual(found);
      expect((await cli("resolve", ref)).data).toEqual(found);
      expect((await cli("get", ref)).data).toEqual(found.asset);
      expect((await cli("download", ref, "--link")).data.asset.id).toBe(file.id);
    }
    const task = "image-edit";
    const actions = (await a.call(`/library/assets/${file.id}/actions?task=${task}`)).body;
    expect(actions.actions.length).toBeGreaterThan(0);
    expect((await mcp("multix_library", { action: "actions", id: file.ref, task })).data).toEqual(
      actions,
    );
    expect((await cli("actions", "@summer-sale/hero-shot", "--task", task)).data).toEqual(actions);

    expect((await a.call(`/library/assets/${file.id}?version=2`)).body.error.code).toBe(
      "not_found",
    );
    expect((await cli("get", file.id, "--file-version", "2")).code).toBe("not_found");
    expect((await cli("edit", "@summer-sale/hero-shot", "--alias", "none")).data.changed).toBe(1);
    expect((await cli("resolve", "@summer-sale/hero-shot")).code).toBe("not_found");
    expect((await mcp("multix_library", { action: "resolve", id: "hero" })).data.error.code).toBe(
      "bad_request",
    );
  });

  it("reports the same error code for the same problem", async () => {
    const { a, mcp, cli, page, account, s3 } = await fixtures();
    const files = (await a.call("/library/assets")).body.assets;
    const id = files.find((f: Json) => f.source === "uploaded").id;
    const codes = async (id: string) => ({
      rest: (await a.call(`/library/assets/${id}/download`)).body.error.code,
      mcp: (await mcp("multix_library", { action: "download", id })).data.error.code,
      cli: (await cli("download", id)).code,
      dashboard: (await a.browser.request(`/dashboard/library/${id}/open`)).status,
    });
    const all = (code: string, dashboard: number) => ({
      rest: code,
      mcp: code,
      cli: code,
      dashboard,
    });

    // Another account's file answers exactly like one that does not exist.
    const b = await account({ id: 2, login: "hubot" });
    await b.connect(OTHER_BUCKET);
    await b.seed("22222222-2222-4222-8222-222222222222", "theirs.png", "B", OTHER_BUCKET.bucket);
    await b.scan();
    const [theirs] = (await b.call("/library/assets")).body.assets;
    expect(await codes(theirs.id)).toEqual(all("not_found", 404));
    expect(await codes(`med_${"0".repeat(32)}`)).toEqual(all("not_found", 404));
    expect((await page()).html).not.toContain("theirs.png");

    expect((await a.call("/library/assets?cursor=nonsense")).body.error.code).toBe("bad_request");
    const badCursor = await mcp("multix_library", { action: "list", cursor: "nonsense" });
    expect(badCursor.data.error).toMatchObject({ code: "bad_request", retryable: false });
    expect((await cli("list", "--cursor", "nonsense")).code).toBe("bad_request");

    await a.connect(OTHER_BUCKET);
    expect(await codes(id)).toEqual(all("storage_disconnected", 409));
    expect((await cli("list")).data.assets[0].status).toBe("disconnected");
    expect((await page(`?file=${id}`)).html).not.toContain(`/dashboard/library/${id}/open`);

    await a.connect(SETTINGS);
    s3.objects.clear();
    expect(await codes(id)).toEqual(all("file_missing", 410));
  });

  it("keeps older keys out, and read-only keys from writing", async () => {
    const { a, cli, useCli, env } = await fixtures();
    const kv = env.ACCOUNTS_KV;
    const before = new Set((await kv.list()).keys.map((k) => k.name));
    const old = await a.key(["account", "jobs"]);
    // Keys made before scopes existed were stored without any.
    for (const { name } of (await kv.list()).keys) {
      const stored = before.has(name) ? null : await kv.get(name);
      if (stored) await kv.put(name, JSON.stringify({ ...JSON.parse(stored), scopes: undefined }));
    }
    useCli(old);
    expect((await a.call("/me", {}, old)).body.api_key_scopes).not.toContain("library:read");
    expect((await cli("list")).code).toBe("insufficient_scope");
    useCli(await a.key(READ));
    expect((await cli("list")).data.assets).toHaveLength(3);
    fs.writeFileSync(path.join(dir, "new.txt"), "NEW");
    expect((await cli("upload", path.join(dir, "new.txt"))).code).toBe("insufficient_scope");
    expect((await a.call("/library/assets")).body.assets).toHaveLength(3);
  });

  it("makes, lists and revokes public links alike", async () => {
    const w = await fixtures();
    const { cli, useCli, a } = w;
    const [first] = (await cli("list", "--kind", "image")).data.assets;
    expect((await cli("shares", "create", first.id)).code).toBe("insufficient_scope");

    useCli(await a.key([...BOTH, "library:share"]));
    const secret = path.join(dir, "password.txt");
    fs.writeFileSync(secret, "correct horse battery\n");
    const made = await cli(
      "shares",
      "create",
      first.ref,
      "--title",
      "Poster",
      "--password-file",
      secret,
    );
    const { share, url } = made.data;
    expect(share).toMatchObject({
      title: "Poster",
      pinned: true,
      password: true,
      asset_id: first.id,
    });
    // It ends by itself unless asked for otherwise.
    const days = (Date.parse(share.expires_at) - Date.parse(share.created_at)) / 86_400_000;
    expect(days).toBe(7);
    expect(url).toContain("/share/");
    const lists = [
      (await cli("shares")).data,
      (await a.call("/library/shares")).body,
      (await w.mcp("multix_library_share", { action: "list" })).data,
    ];
    for (const list of lists) expect(list).toEqual({ shares: [share] });

    const collection = (await cli("collections", "create", "Set")).data;
    await cli("edit", first.id, "--add-to", collection.id);
    const live = ["--collection", collection.id, "--follow", "--expires", "never"];
    const followed = (await cli("shares", "create", ...live)).data.share;
    expect(followed).toMatchObject({ kind: "collection", pinned: false, files: null });
    expect(followed.expires_at).toBeNull();
    expect((await cli("shares", "create", first.id, "--expires", "soon")).code).toBeDefined();
    expect((await cli("shares", "create")).code).toBeDefined();

    expect((await cli("shares", "revoke", share.id)).data.share.state).toBe("revoked");
    expect((await cli("shares", "revoke", `shr_${"0".repeat(32)}`)).code).toBe("share_not_found");
  });

  it("moves to the trash, restores and cleans up alike, and deletes only with a key made for it", async () => {
    const w = await fixtures();
    const { cli, useCli, a, s3 } = w;
    const [first, second] = (await cli("list")).data.assets;
    const looked = (await cli("trash", "add", first.ref, "--dry-run")).data;
    expect(looked).toMatchObject({ dry_run: true, trashed: 0, bytes: first.bytes });
    expect((await cli("trash", "add", first.id, second.id)).data.trashed).toBe(2);
    const lists = [
      (await cli("trash")).data,
      (await a.call("/library/trash")).body,
      (await w.mcp("multix_library_trash", { action: "list" })).data,
    ];
    for (const list of lists) expect(list).toEqual(lists[0]);
    expect(lists[0].total.files).toBe(2);
    expect((await cli("trash", "restore", second.id)).data.results[0]).toMatchObject({
      id: second.id,
      ok: true,
    });

    expect((await cli("trash", "purge", first.id)).code).toBe("insufficient_scope");
    useCli(await a.key([...BOTH, "library:purge"]));
    expect((await cli("trash", "purge", first.id)).data).toMatchObject({
      plan: null,
      results: [{ blockers: [{ code: "trash_window" }] }],
    });
    const stored = s3.objects.size;
    const { plan } = (await cli("trash", "purge", first.id, "--skip-wait")).data;
    expect(s3.objects.size).toBe(stored);
    const purge = ["trash", "purge", first.id, "--skip-wait", "--plan", plan];
    expect((await cli(...purge)).data).toMatchObject({ purged: 1, failed: 0 });
    expect(s3.objects.size).toBe(stored - 1);

    const rules = (await cli("policies", "set", "default", "--draft-days", "1")).data;
    expect(rules).toMatchObject({ scope: "default", trash_days: 30, draft_days: 1 });
    expect((await cli("policies", "set", "default")).code).toBeDefined();
    expect((await cli("cleanup")).data).toMatchObject({ preview: true, files: [] });
    expect((await cli("cleanup", "--plan", "pln_x")).code).toBe("plan_changed");
    expect((await cli("policies", "reset", "default")).data.inherited).toBe(true);
    expect((await cli("policies")).data.policies).toHaveLength(1);
    expect((await cli("duplicates")).data.groups).toEqual([]);
    expect((await cli("check", "--start")).data.state).toBe("running");
    expect((await cli("check")).data.missing.total).toBe(0);
  });

  it("offers no library tools and says so when the server has it turned off", async () => {
    const w = await librarySetup({ MULTIX_LIBRARY_ENABLED: "false" });
    const { cli, page } = await clientsOf(w, w.a);
    const token = await authorizeAndGetToken(w.a.browser, await registerClient(w.a.browser));
    const listed = (await (await mcpCall(w.a.browser, token, "tools/list")).json()) as Json;
    expect(JSON.stringify(listed)).not.toContain("multix_library");
    expect((await cli("status")).code).toBe("unavailable");
    const off = await page();
    expect(off.status).toBe(503);
    expect(off.html).toContain("turned off on this server");
  });
});

describe("dashboard upload", () => {
  const form = (csrf: string, name: string, content: string) => {
    const data = new FormData();
    data.set("csrf", csrf);
    data.set("file", new File([content], name, { type: "text/plain" }));
    return data;
  };
  /** Post a multipart form the way a browser does, with its length declared. */
  const post = async (account: Account, data: FormData, headers: Record<string, string> = {}) => {
    const encoded = new Response(data);
    const type = encoded.headers.get("content-type") as string;
    const body = new Uint8Array(await encoded.arrayBuffer());
    return account.browser.request("/dashboard/library/upload", {
      method: "POST",
      headers: {
        origin: "https://mcp.example.com",
        "content-type": type,
        "content-length": String(body.length),
        ...headers,
      },
      body,
    });
  };

  it("adds a small file, escapes its name and refuses what it should", async () => {
    const w = await librarySetup();
    await w.a.connect(SETTINGS);
    const page = async (query = "") =>
      (await w.a.browser.request(`/dashboard/library${query}`)).text();
    const csrf = hiddenField(await page(), "csrf");
    expect(await page()).toContain("No files yet");

    const added = await post(w.a, form(csrf, "<b>note</b>.txt", "HELLO"));
    expect(added.status).toBe(303);
    expect(added.headers.get("location")).toBe("/dashboard/library?notice=library-added");
    const html = await page("?notice=library-added&lang=vi");
    expect(html).toContain("Đã thêm file vào thư viện.");
    expect(html).not.toContain("<b>note");
    expect((await w.a.call("/library/assets")).body.assets).toMatchObject([
      { source: "uploaded", bytes: 5, kind: "document" },
    ]);

    expect((await post(w.a, form("wrong", "a.txt", "A"))).status).toBe(403);
    const foreign = await post(w.a, form(csrf, "a.txt", "A"), { origin: "https://evil.example" });
    expect(foreign.status).toBe(403);
    expect((await post(w.a, form(csrf, "a.txt", ""))).status).toBe(400);
    const huge = await post(w.a, form(csrf, "a.txt", "A"), { "content-length": "99999999" });
    expect(huge.status).toBe(413);
    expect(await huge.text()).toContain("quá lớn");
    expect(w.s3.objects.size).toBe(1);
  });
});

const analysisOf = (prompt: string) => ({
  summary: "A door",
  segments: [
    {
      start_s: 2,
      end_s: 4,
      description: "He slides down the door",
      tags: ["door"],
      verdict: "fail",
      issues: [{ type: "motion", note: "drops in two frames" }],
    },
    {
      start_s: 0,
      end_s: 2,
      description: "Cửa thép đóng sầm",
      tags: ["cửa"],
      verdict: "pass",
      issues: [],
    },
  ],
  generation: { provider: "kling", model: "kling-4.5", prompt },
  analyzer: { model: "gemini-helium", fps: 12 },
});

describe("video analyses", () => {
  async function withVideo(analysisDb?: D1Database) {
    const w = await librarySetup({}, { analysisDb });
    const { a } = w;
    await a.connect(SETTINGS);
    const clients = await clientsOf(w, a);
    await a.seed("11111111-1111-4111-8111-111111111111", "door.mp4", "MOVIE");
    await a.seed("11111111-1111-4111-8111-111111111111", "still.png", "PIXELS");
    await a.scan();
    const [video] = (await a.call("/library/assets?kind=video")).body.assets;
    const [image] = (await a.call("/library/assets?kind=image")).body.assets;
    const put = (id: string, body: unknown) =>
      a.call(`/library/assets/${id}/analysis`, { method: "PUT", body: JSON.stringify(body) });
    return { ...w, ...clients, video, image, put };
  }

  it("saves a CLI sidecar in D1 and finds the same ranges over REST, MCP and the CLI", async () => {
    const db = await analysisD1();
    const w = await librarySetup({}, { analysisDb: db });
    const { a } = w;
    await a.connect(SETTINGS);
    const { videoCli, mcp } = await clientsOf(w, a);
    const file = path.join(dir, "door.mp4");
    fs.writeFileSync(file, "MOVIE");
    const input = analysisOf("Midnight at the station");
    const analysis = parseAnalysis({
      ...input,
      generation: {
        ...input.generation,
        params: { seed: 17, resolution: "480p" },
        job_id: "job-7",
      },
    });
    const sidecar = await writeSidecar(file, analysis);
    const saved = await videoCli("save", sidecar, "--project", "film-ep4");
    expect(saved).toMatchObject({ data: { videos: [{ video: file }] } });
    const [video] = (await a.call("/library/assets?kind=video")).body.assets;
    const ref = `${video.ref}@1`;
    expect(saved.data.videos[0].ref).toBe(ref);

    // All three clients could agree even if the binding was ignored.
    const key = { account_id: a.userId, asset_id: video.id, version: 1 };
    const row = await db.prepare("SELECT * FROM video_analyses").first();
    expect(row).toMatchObject({ ...key, summary: analysis.summary });
    expect(JSON.parse(String(row?.generation_json))).toEqual(analysis.generation);
    expect(JSON.parse(String(row?.analyzer_json))).toEqual(analysis.analyzer);
    const ranges = await db.prepare("SELECT * FROM video_segments ORDER BY position").all();
    expect(ranges.results).toMatchObject([
      { ...key, start_s: 0, end_s: 2, verdict: "pass" },
      { ...key, start_s: 2, end_s: 4, verdict: "fail" },
    ]);

    const kept = (await a.call(`/library/assets/${video.id}/analysis`)).body;
    expect(kept).toEqual({ ...analysis, id: video.id, version: 1, ref, name: "door.mp4" });
    expect((await mcp("multix_library", { action: "analysis", id: ref })).data).toEqual(kept);
    expect((await videoCli("show", ref)).data).toEqual(kept);
    const filters = {
      q: "cua midnight",
      provider: "kling",
      model: "kling-4.5",
      project: "film-ep4",
    };
    const query = new URLSearchParams({ ...filters, verdict: "pass,minor", min_seconds: "2" });
    const rest = (await a.call(`/library/segments?${query}`)).body;
    expect(rest).toMatchObject({ segments: [{ ref, start_s: 0, end_s: 2 }], next_cursor: null });
    const found = await mcp("multix_library", {
      action: "segments",
      ...filters,
      verdict: ["pass", "minor"],
      min_seconds: 2,
    });
    expect(found.data).toEqual(rest);
    const cli = await videoCli(
      "search",
      "cua",
      "midnight",
      "--verdict",
      "pass,minor",
      "--min-seconds",
      "2",
      "--provider",
      "kling",
      "--gen-model",
      "kling-4.5",
      "--project",
      "film-ep4",
    );
    expect(cli.data).toEqual(rest);
    expect((await videoCli("search", "--min-seconds", "3")).data.segments).toEqual([]);
    expect((await videoCli("search", "--project", "film-ep5")).data.segments).toEqual([]);
  }, 30_000);

  it("replaces only the selected D1 version and keeps its ranges private to the account", async () => {
    const db = await analysisD1();
    const { a, account, video, put, core, mcp, videoCli, s3, clock } = await withVideo(db);
    const id = video.id;
    expect((await put(id, analysisOf("first take"))).status).toBe(200);
    const index = core(a.userId).index;
    const original = index.get(id);
    if (!original) throw new Error("Expected a scanned video");
    const key = `${original.key}.v2.mp4`;
    s3.seed(`${SETTINGS.bucket}/${key}`, "SECOND");
    index.record({ ...original, key, bytes: 6, storedAt: clock.now() }, id);
    expect((await a.call(`/library/assets/${id}/analysis`)).status).toBe(404);
    expect((await videoCli("search")).data.segments).toEqual([]);

    expect((await put(id, analysisOf("second take"))).body.version).toBe(2);
    // Replace the analysis of the older version while version 2 is current.
    const replacement = analysisOf("revised first take");
    const again = await mcp("multix_library_manage", {
      action: "save_analysis",
      id,
      version: 1,
      analysis: { ...replacement, segments: replacement.segments.slice(0, 1) },
    });
    expect(again).toMatchObject({ failed: false, data: { id, version: 1, segments: 1 } });
    expect((await videoCli("show", `${video.ref}@1`)).data).toMatchObject({
      version: 1,
      generation: { prompt: "revised first take" },
      segments: [{ verdict: "fail" }],
    });
    expect((await videoCli("show", id)).data.generation.prompt).toBe("second take");
    expect((await videoCli("search")).data.segments).toMatchObject([
      { ref: `${video.ref}@2`, verdict: "pass", position: 0 },
      { ref: `${video.ref}@2`, verdict: "fail", position: 1 },
    ]);
    const counts = await db
      .prepare(
        "SELECT version, count(*) AS n FROM video_segments GROUP BY version ORDER BY version",
      )
      .all();
    expect(counts.results).toEqual([
      { version: 1, n: 1 },
      { version: 2, n: 2 },
    ]);

    const b = await account({ id: 2, login: "hubot" });
    await b.connect(SETTINGS);
    expect((await b.call("/library/segments")).body.segments).toEqual([]);
    expect((await b.call(`/library/assets/${id}/analysis?version=1`)).status).toBe(404);
    await b.seed("11111111-1111-4111-8111-111111111111", "door.mp4", "OTHER");
    await b.scan();
    const [other] = (await b.call("/library/assets?kind=video")).body.assets;
    const own = await b.call(`/library/assets/${other.id}/analysis`, {
      method: "PUT",
      body: JSON.stringify(analysisOf("private footage")),
    });
    expect(own.status).toBe(200);
    expect((await b.call("/library/segments?verdict=pass")).body.segments).toMatchObject([
      { asset_id: other.id },
    ]);
    expect((await videoCli("search", "private")).data.segments).toEqual([]);
  }, 30_000);

  it("migrates older SQLite reports on activation and pages across batches without reanalysis", async () => {
    const old = world().core("owner");
    const report = parseAnalysis(analysisOf("archive"));
    for (let i = 0; i < 50; i++) {
      const name = `clip-${i}.mp4`;
      const { assetId } = old.index.record({
        key: name,
        name,
        source: "generated",
        bindingId: "sb_a",
        bytes: 10,
        storedAt: 1_000,
      });
      await old.api.saveAnalysis(assetId, 1, report);
    }
    const options = { q: "archive", limit: 3, offset: 97 };
    const expected = await old.api.segments(options);
    expect(expected).toHaveLength(3);
    const analysisDb = await analysisD1();
    const hosted = world({ analysisDb });
    const core = hosted.open("owner", old.index.sql);
    await hosted.settle("owner");
    expect(await analysisDb.prepare("SELECT count(*) AS n FROM video_segments").first("n")).toBe(
      100,
    );
    expect(await core.api.segments(options)).toEqual(expected);
    expect(hosted.open("owner", old.index.sql).nextDue()).toBeNull();
    const id = expected[0]?.assetId;
    if (!id) throw new Error("The last page is missing");
    const offline = world().open("owner", old.index.sql);
    const revised = parseAnalysis(analysisOf("offline revision"));
    await offline.api.saveAnalysis(id, 1, revised);
    const rebound = hosted.open("owner", old.index.sql);
    expect(await rebound.api.analysis(id, 1)).toEqual(revised);
    await Promise.all([
      rebound.api.saveAnalysis(id, 1, report),
      rebound.api.saveAnalysis(id, 1, revised),
    ]);
    expect(await rebound.api.analysis(id, 1)).toEqual(revised);
  }, 30_000);

  it("returns 503 on a D1 failure, retries after restart and removes purged reports", async () => {
    const db = await analysisD1();
    const { a, video, put, core, open, clock, settle } = await withVideo(db);
    await db.prepare("CREATE UNIQUE INDEX one_segment ON video_segments (asset_id)").run();
    const failed = await put(video.id, analysisOf("retry this"));
    expect(failed.status).toBe(503);
    expect(JSON.stringify(failed.body)).not.toContain("UNIQUE");
    await db.prepare("DROP INDEX one_segment").run();
    const restarted = open(a.userId, core(a.userId).index.sql);
    expect(restarted.nextDue()).toBeGreaterThan(clock.now());
    clock.advance(60_000);
    await settle(a.userId);
    const count = () => db.prepare("SELECT count(*) AS n FROM video_segments").first("n");
    expect(await count()).toBe(2);
    const key = await a.key([...BOTH, "library:purge"]);
    const post = (path: string, extra = {}) =>
      a.call(
        `/library/${path}`,
        { method: "POST", body: JSON.stringify({ ids: [video.id], ...extra }) },
        key,
      );
    expect((await post("trash")).body.trashed).toBe(1);
    expect((await a.call("/library/segments")).body.segments).toEqual([]);
    expect(await count()).toBe(2);
    const preview = await post("purge", { skip_wait: true });
    await db.prepare("ALTER TABLE video_analyses RENAME TO unavailable_analyses").run();
    expect((await post("purge", { skip_wait: true, plan: preview.body.plan })).status).toBe(503);
    await db.prepare("ALTER TABLE unavailable_analyses RENAME TO video_analyses").run();
    expect(await count()).toBe(2);
    expect((await post("purge", { skip_wait: true, plan: preview.body.plan })).body.purged).toBe(1);
    expect(await count()).toBe(0);
    expect(await db.prepare("SELECT count(*) AS n FROM video_analyses").first("n")).toBe(0);
  }, 30_000);

  it("restores the analysis and its ranges from the library snapshot into an empty D1", async () => {
    const analysisDb = await analysisD1();
    const { a, core, video, put, clock } = await withVideo();
    expect((await put(video.id, analysisOf("restored take"))).status).toBe(200);
    const from = core(a.userId).api;
    const snapshot = from.stageSnapshot("source", null);
    if (!snapshot) throw new Error("No library snapshot");
    const to = world({ analysisDb }).core(a.userId).api;
    for (let n = 1; n <= snapshot.parts.length; n++) {
      const part = from.snapshotPart("source", n);
      if (!part) throw new Error("Incomplete library snapshot");
      to.stageRestorePart("target", n, part);
    }
    const result = to.commitRestore("target", {
      backupId: "source",
      snapshotAt: clock.now(),
      schemaVersion: LIBRARY_SCHEMA_VERSION,
      project: null,
      counts: snapshot.counts,
      parts: snapshot.parts.length,
      startedAt: clock.now(),
      connected: await storageBindingOf(SETTINGS),
      moved: [],
    });
    expect(result).toMatchObject({ report: { tables: { asset_analyses: { added: 1 } } } });
    const query = { q: "restored", limit: 3, offset: 0 };
    expect(await to.segments(query)).toEqual(await from.segments(query));
    expect(await analysisDb.prepare("SELECT count(*) AS n FROM video_segments").first("n")).toBe(2);
  }, 30_000);

  it("keeps one analysis per video and finds its ranges the same way over REST and MCP", async () => {
    const { a, mcp, video, put } = await withVideo();
    const link = "https://example.com/ref.png?X-Amz-Signature=secret";
    expect(await put(video.id, analysisOf(`A door. ${link}`))).toMatchObject({
      status: 200,
      body: { id: video.id, version: 1, segments: 2 },
    });
    const kept = (await a.call(`/library/assets/${video.id}/analysis`)).body;
    expect(kept.segments.map((s: Json) => s.start_s)).toEqual([0, 2]);
    expect(kept.generation.prompt).not.toContain("secret");
    expect((await mcp("multix_library", { action: "analysis", id: video.ref })).data).toEqual(kept);

    // Accents do not matter, and words may come from the prompt or the file name.
    const usable = (await a.call("/library/segments?q=cua%20door&verdict=pass,minor")).body;
    expect(usable.segments).toMatchObject([
      { ref: `${video.ref}@1`, start_s: 0, end_s: 2, provider: "kling" },
    ]);
    const same = await mcp("multix_library", {
      action: "segments",
      q: "cua door",
      verdict: ["pass", "minor"],
    });
    expect(same.data).toEqual(usable);

    const first = (await a.call("/library/segments?limit=1")).body;
    const next = (await a.call(`/library/segments?limit=1&cursor=${first.next_cursor}`)).body;
    expect([first.segments[0].position, next.segments[0].position, next.next_cursor]).toEqual([
      0,
      1,
      null,
    ]);

    // Saving again replaces.
    const again = await mcp("multix_library_manage", {
      action: "save_analysis",
      id: video.id,
      analysis: { ...analysisOf("x"), segments: [analysisOf("x").segments[0]] },
    });
    expect(again).toMatchObject({ failed: false, data: { segments: 1 } });
    expect((await a.call("/library/segments")).body.segments).toHaveLength(1);
  });

  it("refuses other files, broken analyses, read-only keys and other accounts", async () => {
    const { a, account, video, image, put } = await withVideo();
    expect((await put(image.id, analysisOf("x"))).status).toBe(400);
    expect((await put(video.id, { ...analysisOf("x"), segments: [] })).status).toBe(400);
    expect((await a.call(`/library/assets/${video.id}/analysis`)).status).toBe(404);
    const reader = await a.key(READ);
    const refused = await a.call(
      `/library/assets/${video.id}/analysis`,
      { method: "PUT", body: JSON.stringify(analysisOf("x")) },
      reader,
    );
    expect(refused.status).toBe(403);
    await put(video.id, analysisOf("x"));
    const b = await account({ id: 2, login: "hubot" });
    await b.connect(SETTINGS);
    expect((await b.call("/library/segments")).body.segments).toEqual([]);
    expect((await b.call(`/library/assets/${video.id}/analysis`)).status).toBe(404);
  });

  it("drops the ranges of a file in the trash from the search", async () => {
    const { a, video, put } = await withVideo();
    await put(video.id, analysisOf("x"));
    const trashed = await a.call("/library/trash", {
      method: "POST",
      body: JSON.stringify({ ids: [video.id] }),
    });
    expect(trashed.status).toBe(200);
    expect((await a.call("/library/segments")).body.segments).toEqual([]);
  });
});
