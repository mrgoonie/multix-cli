/** `multix library upload` and `sync` against the real REST API and a mock bucket. */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectOutput } from "../../src/agent/output-file-inspect.js";
import { describeFile, uploadLocalFile } from "../../src/media-library/file-upload.js";
import { syncAfterRun, syncCandidates, syncOutputs } from "../../src/media-library/output-sync.js";
import { RemoteLibrary } from "../../src/media-library/remote-library.js";
import {
  type SyncProfile,
  readProfiles,
  updateProfile,
} from "../../src/media-library/sync-profiles.js";
import { SETTINGS } from "./library-helpers.js";
import { READ, librarySetup } from "./library-rest.js";

const SERVER = "https://multix.example";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
let dir: string;
const env = { ...process.env };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-library-cli-"));
  process.env.MULTIX_HISTORY_FILE = path.join(dir, "history.jsonl");
  process.env.MULTIX_LIBRARY_SYNC_FILE = path.join(dir, "sync.json");
});
afterEach(() => {
  process.env = { ...env };
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(name: string, content: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

let runs = 0;
/** Record a run in the ledger that produced these files, relative to `dir`. */
function recordRun(files: Record<string, string>, extra = {}): void {
  const outputs = Object.entries(files).map(([name, content]) => ({
    path: name,
    bytes: Buffer.byteLength(content),
    mime: "image/png",
    sha256: sha256(content),
  }));
  const entry = {
    v: 1,
    id: `h_${++runs}`,
    ts: new Date().toISOString(),
    cwd: dir,
    command: "fal image",
    provider: "fal",
    model: "fal-ai/flux",
    argv: ["fal", "image", "a secret prompt"],
    ok: true,
    exit_code: 0,
    outputs,
    ...extra,
  };
  fs.appendFileSync(path.join(dir, "history.jsonl"), `${JSON.stringify(entry)}\n`);
}

async function setup() {
  const w = await librarySetup();
  await w.a.connect(SETTINGS);
  const calls: string[] = [];
  let bucket: ((url: string) => Response | "drop" | undefined) | undefined;
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url.split("?")[0]}`);
    if (url.startsWith(SERVER)) return w.a.browser.request(url.slice(SERVER.length), init as never);
    const answer = bucket?.(url);
    if (answer === "drop") throw new TypeError("fetch failed");
    return answer ?? w.s3.fetch(url, init as never);
  };
  process.env.MULTIX_API_KEY = await w.a.key(["library:read", "library:write"]);
  const library = new RemoteLibrary(SERVER, process.env.MULTIX_API_KEY, fetch);
  const options = { fetch, delayMs: 0 };
  const turnOn = (over: Partial<SyncProfile> = {}) =>
    updateProfile({ server: SERVER, account: w.a.userId }, () => ({
      server: SERVER,
      account: w.a.userId,
      login: "octocat",
      enabled: true,
      since: new Date(Date.now() - 60_000).toISOString(),
      files: {},
      ...over,
    }));
  const assets = async () => (await w.a.call("/library/assets")).body.assets;
  const failBucket = (fault: typeof bucket) => {
    bucket = fault;
  };
  return { ...w, calls, fetch, library, options, turnOn, assets, failBucket };
}

describe("uploading a named file", () => {
  it("adds it once, and sends nothing the second time", async () => {
    const { library, options, assets, calls, a } = await setup();
    const file = await describeFile(write("logo.png", "PIXELS"));
    const first = await uploadLocalFile(library, file, { source: "uploaded" }, options);
    expect(first).toMatchObject({ sent: true, asset: { name: "logo.png", source: "uploaded" } });
    const again = await uploadLocalFile(library, file, { source: "uploaded" }, options);
    expect(again).toMatchObject({ sent: false, asset: { id: first.asset.id } });
    expect(calls.filter((c) => c.startsWith("PUT"))).toHaveLength(1);
    expect((await assets()).map((f: { id: string }) => f.id)).toEqual([first.asset.id]);
    expect((await library.account()).id).toBe(a.userId);
  });

  it("continues an upload that broke off, also in a later run, without a duplicate", async () => {
    const { library, options, assets, failBucket, s3 } = await setup();
    const file = await describeFile(write("clip.mp4", "FRAMES"));
    failBucket(() => "drop");
    await expect(uploadLocalFile(library, file, {}, options)).rejects.toThrow(/fetch failed/);
    expect(await assets()).toEqual([]);

    let refused = false;
    failBucket(() => {
      if (refused) return undefined;
      refused = true;
      return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    });
    const { asset } = await uploadLocalFile(library, file, {}, options);
    expect(refused).toBe(true);
    expect((await assets()).map((f: { id: string }) => f.id)).toEqual([asset.id]);
    expect(s3.objects.size).toBe(1);
  });

  it("refuses an oversized, empty or special file before any request", async () => {
    const big = write("big.mp4", "");
    fs.truncateSync(big, 500 * 1024 * 1024 + 1);
    await expect(describeFile(big)).rejects.toThrow(/larger than 500 MB; nothing was sent/);
    await expect(describeFile(write("none.png", ""))).rejects.toThrow(/empty/);
    await expect(describeFile(dir)).rejects.toThrow(/Not a regular file/);
  });

  it("keeps the server's own error code", async () => {
    const { a, fetch } = await setup();
    const file = await describeFile(write("a.png", "A"));
    const readOnly = new RemoteLibrary(SERVER, await a.key(READ), fetch);
    await expect(uploadLocalFile(readOnly, file)).rejects.toMatchObject({
      status: 403,
      remoteCode: "insufficient_scope",
    });
    const stranger = new RemoteLibrary(SERVER, `mxk_${"x".repeat(43)}`, fetch);
    await expect(uploadLocalFile(stranger, file)).rejects.toThrow(/rejected MULTIX_API_KEY/);
  });
});

describe("syncing outputs", () => {
  it("makes no request and reads nothing while sync is off", async () => {
    const { calls, options, turnOn } = await setup();
    write("a.png", "A");
    recordRun({ "a.png": "A" });
    const warn = vi.fn();
    await syncAfterRun(() => SERVER, warn, options);
    await expect(syncOutputs(SERVER, options)).rejects.toThrow(/Sync is off/);
    turnOn({ enabled: false });
    await syncAfterRun(() => SERVER, warn, options);
    // On for another server only: still nothing for this one.
    updateProfile({ server: "https://other.example", account: "gh-1" }, () => ({
      ...turnOn({ enabled: false }),
      server: "https://other.example",
      enabled: true,
    }));
    await syncAfterRun(() => SERVER, warn, options);
    expect(calls).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("sends recorded outputs only, once, without the prompt or local paths", async () => {
    const { options, turnOn, assets, calls } = await setup();
    write("a.png", "A");
    write("unrelated.png", "PRIVATE");
    write("changed.png", "EDITED LATER");
    fs.symlinkSync(path.join(dir, "unrelated.png"), path.join(dir, "link.png"));
    recordRun({ "old.png": "OLD" }, { ts: new Date(Date.now() - 3_600_000).toISOString() });
    recordRun({ "dry.png": "DRY" }, { dry_run: true });
    recordRun({
      "a.png": "A",
      "gone.png": "GONE",
      "changed.png": "FIRST VERSION",
      "link.png": "PRIVATE",
    });
    turnOn({ project: "site" });
    const plan = await syncOutputs(SERVER, { ...options, dryRun: true });
    expect(plan).toMatchObject({ dry_run: true, files: [{ path: path.join(dir, "a.png") }] });
    expect(calls).toEqual([]);

    const report = await syncOutputs(SERVER, options);
    expect(report.files).toMatchObject([{ path: path.join(dir, "a.png"), sent: true }]);
    expect(report.skipped.map((s) => [path.basename(s.path), s.reason])).toEqual([
      ["gone.png", "gone"],
      ["changed.png", "changed"],
      ["link.png", "changed"],
    ]);
    const listed = await assets();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      name: "a.png",
      source: "synced",
      origin: { command: "fal image", provider: "fal", model: "fal-ai/flux", project: "site" },
    });
    expect(JSON.stringify(listed)).not.toMatch(/secret prompt|multix-library-cli/);

    calls.length = 0;
    expect((await syncOutputs(SERVER, options)).files).toEqual([]);
    expect(calls).toEqual([`GET ${SERVER}/api/v1/me`]);
  });

  it("sends the run and the library files it read, and only the file when those are elsewhere", async () => {
    const w = await setup();
    w.turnOn();
    write("ref.png", "ref");
    const local = await describeFile(path.join(dir, "ref.png"));
    const ref = await uploadLocalFile(w.library, local, {}, w.options);
    const input = (id: string) => ({
      input: "ref",
      ref: "@summer/hero",
      pinned_ref: `multix://media/${id}@1`,
      asset_id: id,
      version: 1,
      name: "ref.png",
    });
    write("a.png", "a");
    recordRun({ "a.png": "a" }, { media_inputs: [input(ref.asset.id)] });
    write("b.png", "b");
    recordRun({ "b.png": "b" }, { media_inputs: [input(`med_${"0".repeat(32)}`)] });
    const { files } = await syncOutputs(SERVER, w.options);
    const [a, b] = await Promise.all(files.map((f) => w.library.asset(f.asset_id ?? "")));
    const { run_id: made } = a?.origin as { run_id: string };
    expect(made).toMatch(/^cli_h_/);
    const run = await w.library.lineage.run(made);
    expect(run).toMatchObject({
      command: "fal image",
      parameters_known: false,
      prompt: null,
      inputs: [{ input: "ref", file: { asset_id: ref.asset.id, version: 1 } }],
    });
    expect(JSON.stringify(run)).not.toContain("secret prompt");
    expect(b?.origin).toMatchObject({ run_id: null, command: "fal image" });
    const { runs } = await w.library.lineage.graph(`multix://media/${ref.asset.id}@1`);
    expect(runs.map((r) => [r.distance, r.id])).toEqual([[1, made]]);
  });

  it("never sends a large file that was replaced, or one recorded without a checksum", async () => {
    const { options, turnOn, assets, calls } = await setup();
    const big = write("big.wav", "RIFF");
    fs.truncateSync(big, 65 * 1024 * 1024);
    const { bytes, mime, sha256: recorded } = inspectOutput(big, []);
    expect(recorded).toMatch(/^[0-9a-f]{64}$/);
    write("old.wav", "OLD VERSION");
    recordRun(
      {},
      {
        outputs: [
          { path: "big.wav", bytes, mime, sha256: recorded },
          { path: "old.wav", bytes: 11, mime },
        ],
      },
    );
    turnOn();
    const file = fs.openSync(big, "r+");
    fs.writeSync(file, "PRIVATE", 1024);
    fs.closeSync(file);
    expect((await syncOutputs(SERVER, { ...options, dryRun: true })).skipped).toMatchObject([
      { reason: "no_checksum" },
    ]);
    const report = await syncOutputs(SERVER, options);
    expect(report.files).toEqual([]);
    expect(report.skipped.map((s) => [path.basename(s.path), s.reason])).toEqual([
      ["big.wav", "changed"],
      ["old.wav", "no_checksum"],
    ]);
    expect(calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
    expect(await assets()).toEqual([]);
  });

  it("warns and leaves the rest waiting when the server cannot take files, then catches up", async () => {
    const { options, turnOn, assets, failBucket } = await setup();
    write("a.png", "A");
    write("b.png", "B");
    recordRun({ "a.png": "A", "b.png": "B" });
    turnOn();
    failBucket(() => new Response("", { status: 503 }));
    const warn = vi.fn();
    await syncAfterRun(() => SERVER, warn, options);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/not in your media library yet/);
    expect(readProfiles()[0]).toMatchObject({ files: {}, last_error: expect.any(String) });

    failBucket(undefined);
    await syncAfterRun(() => SERVER, warn, options);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await assets()).toHaveLength(2);
    expect(readProfiles()[0]?.last_error).toBeUndefined();
  });

  it("stops when sync is turned off meanwhile, and never sends to another account", async () => {
    const { options, turnOn, assets } = await setup();
    write("a.png", "A");
    write("b.png", "B");
    recordRun({ "a.png": "A", "b.png": "B" });
    const profile = turnOn();
    const report = await syncOutputs(SERVER, {
      ...options,
      onFile: () => updateProfile(profile, (now) => ({ ...(now ?? profile), enabled: false })),
    });
    expect(report).toMatchObject({ files: [{ sent: true }], remaining: 1 });
    expect(readProfiles()[0]?.enabled).toBe(false);
    expect(await assets()).toHaveLength(1);
    expect(syncCandidates(readProfiles()[0] as SyncProfile)).toHaveLength(1);

    turnOn({ account: "gh-999", login: "someone" });
    await expect(syncOutputs(SERVER, options)).rejects.toThrow(/another account/);
    expect(await assets()).toHaveLength(1);
  });
});
