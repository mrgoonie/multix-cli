/**
 * Losing a server and coming back, as a person does it with the CLI: a backup
 * of one self-hosted server is saved to a folder, the server and its bucket
 * are gone, and a second, empty server with another S3 service gets
 * everything back. Real HTTP, SQLite files and job runner; the two buckets
 * are in memory.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { run as cliRun } from "../../../src/agent/run-state.js";
import { registerLibraryCommands } from "../../../src/commands/library/index.js";
import { describeFile, uploadLocalFile } from "../../../src/media-library/file-upload.js";
import { RemoteLibrary } from "../../../src/media-library/remote-library.js";
import { type LibraryServer, routeBuckets, startLibraryServer } from "./library-server.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON of the CLI and REST, compared as data
type Json = any;

const KEYS = { accessKeyId: "TESTACCESSKEY00001", secretAccessKey: "test-secret-0123456789abcdef" };
const env = { ...process.env };
let dir = "";
let old: LibraryServer;
let fresh: LibraryServer;
let restoreFetch = () => {};

/** `multix library …` against one server; its JSON, exit code and error. */
async function cli(server: LibraryServer, ...args: string[]): Promise<{ out: Json; code: number }> {
  process.env.MULTIX_REMOTE_URL = server.base;
  process.env.MULTIX_API_KEY = server.key;
  process.exitCode = undefined;
  const program = new Command();
  registerLibraryCommands(program);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    cliRun.json = true;
    await program.parseAsync(["node", "multix", "library", ...args]);
    const lines = log.mock.calls.map(([line]) => String(line)).filter((l) => l.startsWith("{"));
    const out = JSON.parse(lines.filter((l) => !l.includes('"level"')).at(-1) ?? "null");
    return { out, code: Number(process.exitCode ?? 0) };
  } finally {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  }
}

/** Everything a person would miss. Reading it counts as use, so the time of the last use is left out. */
async function inventory(server: LibraryServer): Promise<Json> {
  const { assets } = await server.api("GET", "/library/assets?limit=100");
  const byId = [...assets].sort((a: Json, b: Json) => (a.id < b.id ? -1 : 1));
  const files = [];
  for (const asset of byId) {
    const { versions } = await server.api("GET", `/library/assets/${asset.id}/versions`);
    const content = [];
    for (const { version } of versions) {
      const link = await server.api(
        "GET",
        `/library/assets/${asset.id}/download?version=${version}`,
      );
      const body = Buffer.from(await (await fetch(link.url)).arrayBuffer());
      content.push([version, createHash("sha256").update(body).digest("hex")]);
    }
    const lineage = await server.api("GET", `/library/assets/${asset.id}/lineage`);
    files.push({ asset, versions, content, lineage });
  }
  const { projects } = await server.api("GET", "/library/projects");
  const { folders } = await server.api("GET", "/library/folders");
  const { collections } = await server.api("GET", "/library/collections");
  const { tags } = await server.api("GET", "/library/tags");
  const all = { files, projects, folders, collections, tags };
  return JSON.parse(JSON.stringify(all, (name, value) => (name === "last_used_at" ? 0 : value)));
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "multix-restore-"));
  restoreFetch = routeBuckets();
  old = await startLibraryServer({
    ...KEYS,
    endpoint: "https://s3.first.example",
    region: "us-east-1",
    bucket: "media",
  });
  fresh = await startLibraryServer({
    ...KEYS,
    endpoint: "https://s3.second.example",
    region: "eu-west-3",
    bucket: "recovered",
  });
}, 60_000);

afterAll(async () => {
  await old?.stop().catch(() => {});
  await fresh?.stop();
  restoreFetch();
  setGlobalDispatcher(new Agent());
  process.env = { ...env };
  cliRun.json = false;
  rmSync(dir, { recursive: true, force: true });
}, 30_000);

/** A project with an alias, a file made by a job and made again, tags, a folder and collections. */
async function fill(): Promise<string> {
  for (const name of ["hero.png", "notes.txt"])
    writeFileSync(join(dir, name), `content of ${name}`);
  const { out } = await cli(old, "upload", join(dir, "hero.png"));
  const hero = out.files[0].asset.id;
  const project = await old.api("POST", "/library/projects", { name: "Summer" });
  const folder = await old.api("POST", "/library/folders", { name: "Final" });
  const picks = await old.api("POST", "/library/collections", { name: "Picks" });
  await old.api("POST", "/library/collections", { name: "All images", filter: { kind: "image" } });
  await old.api("PATCH", `/library/assets/${hero}`, {
    project_id: project.id,
    alias: "hero",
    folder_id: folder.id,
    tags: ["keep", "poster"],
    rating: 5,
    add_to_collections: [picks.id],
  });
  await old.api("PUT", "/provider-keys/GEMINI_API_KEY", { value: "AIza-restore-not-a-real-key" });
  const made = async (path: string, body: object) => {
    const { job_id: id } = await old.api("POST", path, { wait_seconds: 0, ...body });
    await vi.waitFor(
      async () => {
        const { assets } = await old.api("GET", `/library/assets?job_id=${id}`);
        expect(assets).toHaveLength(1);
      },
      { timeout: 15_000, interval: 100 },
    );
    return (await old.api("GET", `/library/assets?job_id=${id}`)).assets[0].id as string;
  };
  const image = await made("/jobs", {
    command: "gemini generate",
    options: { prompt: "a blue sky", model: "gemini-2.5-flash-image" },
  });
  const again = await made(`/library/assets/${image}/rerun`, { options: { prompt: "bluer" } });
  expect(again).toBe(image);
  // Made on another machine from two files of the library.
  await uploadLocalFile(
    new RemoteLibrary(old.base, old.key),
    await describeFile(join(dir, "notes.txt")),
    {
      source: "synced",
      command: "gemini analyze",
      run_id: "20260101T000000Z-restore",
      inputs: [
        { input: "ref", ref: `multix://media/${hero}@1` },
        { input: "ref", ref: `multix://media/${image}@1` },
      ],
    },
  );
  return image;
}

it("moves a library to a clean server with another S3 service", { timeout: 90_000 }, async () => {
  const image = await fill();
  const before = await inventory(old);
  expect(before.files).toHaveLength(3);
  expect(JSON.stringify(before.files)).toContain("20260101T000000Z-restore");
  const made = before.files.find(({ asset }: Json) => asset.id === image);
  expect(made.versions).toHaveLength(2);

  const keyFile = join(dir, "recovery.key");
  const key = await cli(old, "backups", "key", "--save-to", keyFile);
  expect(key.out).toMatchObject({ recovery_key: null, saved_to: keyFile });
  expect(statSync(keyFile).mode & 0o777).toBe(0o600);
  const { out: backup } = await cli(old, "backups", "create");
  const folder = join(dir, "copy");
  const saved = await cli(old, "backups", "download", backup.id, "--output", folder, "--files");
  expect(saved).toMatchObject({
    code: 0,
    out: { complete: true, media: { files: 4, copied: 4, gone: [], elsewhere: 0 } },
  });
  const repeated = await cli(old, "backups", "download", backup.id, "--output", folder, "--files");
  expect(repeated.out.media).toMatchObject({ copied: 0, already_there: 4 });
  // The script of the guide reads it without multix.
  const guide = join(import.meta.dirname, "../../../docs-site/src/content/docs/guides");
  const page = readFileSync(join(guide, "library-backups.md"), "utf8");
  const script = join(dir, "read-backup.mjs");
  writeFileSync(script, /```js title="read-backup\.mjs"\n(.*?)```/s.exec(page)?.[1] ?? "");
  const text = execFileSync(process.execPath, [script, folder, keyFile], { encoding: "utf8" });
  const parts: Json[] = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(parts.find(({ table }) => table === "assets").rows).toHaveLength(before.files.length);
  // The first server and its bucket are lost.
  await old.stop();
  old.bucket.objects.clear();

  const part = join(folder, "part-00001.bin");
  const good = join(dir, "good.bin");
  copyFileSync(part, good);
  const restore = (...more: string[]) =>
    cli(fresh, "backups", "restore", folder, "--recovery-key-file", keyFile, ...more);
  const damaged = readFileSync(good);
  damaged[damaged.length - 1] = (damaged.at(-1) ?? 0) ^ 1;
  writeFileSync(part, damaged);
  await expect(restore("--map", "connected")).rejects.toMatchObject({
    remoteCode: "backup_corrupt",
  });
  fresh.bucket.objects.clear();
  rmSync(part);
  await expect(restore("--map", "connected")).rejects.toMatchObject({
    remoteCode: "backup_incomplete",
  });
  expect((await fresh.api("GET", "/library")).assets.total).toBe(0);
  copyFileSync(good, part);

  await expect(restore()).rejects.toMatchObject({ remoteCode: "storage_map_needed" });
  const preview = await restore("--preview");
  expect(preview.out).toMatchObject({
    files: 4,
    storage: [{ bucket: "media", action: "unknown" }],
  });
  const done = await restore("--map", "connected");
  expect(done).toMatchObject({
    code: 0,
    out: { state: "complete", files: { total: 4, ok: 4, missing: 0 }, report: { disconnected: 0 } },
  });
  expect(done.out.snapshot.age_seconds).toBeGreaterThanOrEqual(0);
  expect(done.out.recovery_seconds).toBeGreaterThan(0);
  expect(done.out.report.tables).toMatchObject({ assets: { in_backup: 3, added: 3 } });
  const { bindings, ...tables } = done.out.report.tables;
  // The lost bucket is replaced by the connected one, not brought back.
  expect(bindings).toEqual({ in_backup: 1, added: 0, unchanged: 1, kept: 0 });
  for (const [table, row] of Object.entries<Json>(tables)) {
    expect([table, row.added]).toEqual([table, row.in_backup]);
  }

  // Ids, aliases, versions, relations, counts and the bytes themselves.
  expect(await inventory(fresh)).toEqual(before);
  const { asset } = await fresh.api("GET", "/library/resolve?ref=%40summer%2Fhero");
  expect(asset.name).toBe("hero.png");

  const once = await restore("--map", "connected");
  expect(once.out).toMatchObject({ state: "complete", files: { ok: 4 } });
  for (const row of Object.values(once.out.report.tables) as Json[]) expect(row.added).toBe(0);
  expect(await inventory(fresh)).toEqual(before);
});
