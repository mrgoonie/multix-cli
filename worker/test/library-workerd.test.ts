/**
 * The media library on the real Workers runtime (workerd, started by
 * Wrangler): its schema and queries on Durable Object SQL storage, and the
 * alarm that scans a bucket with the runtime's own fetch, HMAC and streams.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Unstable_DevWorker, unstable_dev } from "wrangler";

const src = (path: string) => JSON.stringify(fileURLToPath(new URL(path, import.meta.url)));

/** The bucket lives in the entry module, so the library's fetch never leaves the process. */
const ENTRY = `
import { importEncryptionKey } from ${src("../src/accounts/provider-secret-crypto.ts")};
import { writeR2Settings } from ${src("../src/accounts/r2-settings.ts")};
import { AccountStore } from ${src("../src/accounts/account-store.ts")};
import { libraryServiceFor } from ${src("../src/library/library-service.ts")};
import { storageBindingOf } from ${src("../src/library/storage-binding.ts")};
import { jobPrefixOf } from ${src("../src/library/account-library.ts")};
import { mockS3 } from ${src("./mock-s3.ts")};
export { AccountLibrary } from ${src("../src/library/account-library.ts")};

const SETTINGS = {
  accountId: "0123456789abcdef0123456789abcdef",
  accessKeyId: "LIBRARYACCESSKEY0001",
  secretAccessKey: "library-secret-access-key-0123456789",
  bucket: "media",
};
const s3 = mockS3({ ...SETTINGS, pageSize: 2 });
globalThis.fetch = (input, init) => s3.fetch(input, init);

const actions = {
  async connect(env, user) {
    await writeR2Settings(env.ACCOUNTS_KV, await importEncryptionKey(env.SECRETS_ENCRYPTION_KEY), user, SETTINGS);
  },
  async seed(env, user, jobId, names) {
    const prefix = await jobPrefixOf(user)(SETTINGS, jobId);
    for (const name of names) s3.seed("media/" + prefix + "/" + name, name);
  },
  async binding() {
    return storageBindingOf(SETTINGS);
  },
  backups(env, user, method, ...args) {
    const accounts = new AccountStore(env.ACCOUNTS_KV, importEncryptionKey(env.SECRETS_ENCRYPTION_KEY));
    return libraryServiceFor({ env, accounts }, {}, user).backups[method](...args);
  },
  library: (env, user, method, ...args) => env.MULTIX_LIBRARY.getByName(user)[method](...args),
};
export default {
  async fetch(request, env) {
    const { action, args } = await request.json();
    try {
      return Response.json({ value: (await actions[action](env, ...args)) ?? null });
    } catch (error) {
      return Response.json({ error: String(error?.stack ?? error) });
    }
  },
};
`;

let dir: string;
let worker: Unstable_DevWorker;

const start = () =>
  unstable_dev(join(dir, "entry.ts"), {
    config: join(dir, "wrangler.json"),
    local: true,
    persistTo: join(dir, "state"),
    logLevel: "error",
    experimental: { disableExperimentalWarning: true },
  });

// biome-ignore lint/suspicious/noExplicitAny: each call returns its own shape.
async function call(action: string, ...args: unknown[]): Promise<any> {
  const response = await worker.fetch("http://library.test/", {
    method: "POST",
    body: JSON.stringify({ action, args }),
  });
  const body = (await response.json()) as { value?: unknown; error?: string };
  if (body.error) throw new Error(body.error);
  return body.value;
}

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "multix-library-workerd-"));
  await writeFile(join(dir, "entry.ts"), ENTRY);
  await writeFile(
    join(dir, "wrangler.json"),
    JSON.stringify({
      name: "library-test",
      main: "entry.ts",
      compatibility_date: "2026-09-01",
      compatibility_flags: ["nodejs_compat"],
      vars: { SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") },
      kv_namespaces: [{ binding: "ACCOUNTS_KV", id: "accounts" }],
      durable_objects: { bindings: [{ name: "MULTIX_LIBRARY", class_name: "AccountLibrary" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["AccountLibrary"] }],
    }),
  );
  worker = await start();
}, 60_000);

afterAll(async () => {
  await worker?.stop();
  await rm(dir, { recursive: true, force: true });
});

const JOB = "11111111-2222-4333-8444-555555555555";
const OLD_JOB = "99999999-2222-4333-8444-555555555555";

describe("media library on workerd", () => {
  it("indexes a finished job from its alarm, without anyone asking for the job", async () => {
    await call("connect", "gh-1");
    await call("seed", "gh-1", JOB, ["cat & dog.png", "clip.mp4"]);
    await call("library", "gh-1", "completeJob", {
      jobId: JOB,
      status: "succeeded",
      command: "gemini generate",
      provider: "gemini",
      model: null,
      files: [{ name: "clip.mp4", bytes: 8, state: "stored", sha256: "a".repeat(64) }],
    });
    await until(
      async () => (await call("library", "gh-1", "list")).assets.length === 2,
      "the job's files",
    );
    const { assets } = await call("library", "gh-1", "list", { kind: "video" });
    expect(assets).toMatchObject([{ name: "clip.mp4", sha256: "a".repeat(64), jobId: JOB }]);
    const [found] = (await call("library", "gh-1", "list", { query: "dog" })).assets;
    expect(found).toMatchObject({ name: "cat & dog.png", sha256: null, provider: "gemini" });
    expect((await call("library", "gh-2", "list")).assets).toEqual([]);
    expect(await call("library", "gh-2", "get", found.id)).toBeNull();
  });

  it("keeps, opens and ends public links with the same queries", async () => {
    const { assets } = await call("library", "gh-1", "list");
    const col = (await call("library", "gh-1", "createCollection", "Set", null)).collection;
    const changes = { addToCollections: [col.id] };
    await call(
      "library",
      "gh-1",
      "editAssets",
      assets.map(({ id }: { id: string }) => id),
      changes,
    );
    const make = (tokenHash: string, pinned: boolean) =>
      call("library", "gh-1", "createShare", {
        tokenHash,
        target: { collectionId: col.id },
        title: "Set",
        pinned,
        password: null,
        lifetime: 60_000,
      });
    const { share } = await make("a".repeat(64), true);
    expect(share).toMatchObject({ files: 2, state: "active" });
    await make("b".repeat(64), false);
    for (const hash of ["a".repeat(64), "b".repeat(64)]) {
      const page = await call("library", "gh-1", "sharedPage", hash, null, 1);
      expect(page).toMatchObject({ state: "open", more: false });
      expect(page.files).toHaveLength(2);
      const { item, asset } = page.files[1];
      expect(await call("library", "gh-1", "sharedItem", hash, null, item)).toMatchObject({
        file: { asset: { id: asset.id } },
      });
    }
    await call("library", "gh-1", "revokeShare", share.id);
    const revoked = await call("library", "gh-1", "sharedPage", "a".repeat(64), null, 1);
    expect(revoked).toEqual({ state: "gone" });
    await call("library", "gh-1", "removeCollection", col.id);
    const ended = await call("library", "gh-1", "sharedPage", "b".repeat(64), null, 1);
    expect(ended).toEqual({ state: "gone" });
  });

  it("keeps its files after a restart, and a scan for older ones adds only those", async () => {
    await worker.stop();
    worker = await start();
    expect((await call("library", "gh-1", "stats")).assets).toBe(2);
    await call("seed", "gh-1", JOB, ["cat & dog.png", "clip.mp4"]);
    await call("seed", "gh-1", OLD_JOB, ["old.mp3"]);
    await call("library", "gh-1", "startBackfill", await call("binding"), ["multix"], false);
    await until(
      async () => (await call("library", "gh-1", "stats")).backfill.state === "done",
      "the scan",
    );
    expect(await call("library", "gh-1", "stats")).toMatchObject({
      assets: 3,
      backfill: { scanned: 3, added: 1, existing: 2, conflicts: 0 },
    });
  }, 60_000);

  it("moves files to the trash, restores and deletes them with the same queries", async () => {
    const library = (method: string, ...args: unknown[]) =>
      call("library", "gh-1", method, ...args);
    const { assets } = await library("list");
    const ids = assets.map(({ id }: { id: string }) => id);
    const active = { assetIds: [], traceIds: [] };
    expect((await library("trashAssets", ids.slice(0, 1), false))[0]).toMatchObject({
      problem: null,
      references: { shares: [], running: false, versions: 1 },
    });
    expect((await library("trash", null, 10)).files).toHaveLength(1);
    expect((await library("restoreAssets", ids.slice(0, 1)))[0].asset.id).toBe(ids[0]);
    await library("setPolicy", "default", { draftDays: 1 });
    expect(await library("policies")).toMatchObject([{ scope: "default", draftDays: 1 }]);
    const bindingId = (await call("binding")).id;
    const preview = await library("cleanup", { scope: null, bindingId, active, plan: null });
    expect(preview).toMatchObject({ plan: null, files: [] });
    expect(await library("duplicates", 1)).toMatchObject({ groups: [], more: false });
    await library("startCheck", await call("binding"));
    await until(async () => (await library("check")).run.state === "done", "the check");
    expect(await library("check")).toMatchObject({ run: { existing: 3, missing: 0 }, total: 0 });

    await library("trashAssets", ids.slice(0, 1), false);
    const request = { ids: ids.slice(0, 1), skipWait: true, active };
    const { plan } = await library("purge", { ...request, plan: null });
    const done = await library("purge", { ...request, plan });
    expect(done.files).toMatchObject([{ id: ids[0], state: "purged" }]);
    expect((await library("stats")).assets).toBe(2);
  }, 60_000);

  it("backs up, and restores into another account with the alarm looking up the files", async () => {
    const { recovery_key: key } = await call("backups", "gh-1", "setRecoveryKey");
    const backup = await call("backups", "gh-1", "create");
    expect(backup).toMatchObject({ files: 2, counts: { assets: 2 } });
    await call("connect", "gh-2");
    const input = { backup_id: backup.id, path: backup.folder, recovery_key: key };
    const { id } = await call("backups", "gh-2", "restore", input);
    const restored = () => call("backups", "gh-2", "restored", id);
    await until(async () => (await restored()).state !== "checking", "the files");
    expect(await restored()).toMatchObject({ state: "complete", files: { total: 2, missing: 0 } });
    const ids = async (user: string) =>
      (await call("library", user, "list")).assets.map((a: { id: string }) => a.id);
    expect(await ids("gh-2")).toEqual(await ids("gh-1"));
    const again = await call("backups", "gh-2", "restore", input);
    expect(again.report.tables.assets).toMatchObject({ added: 0, unchanged: 2 });
  }, 30_000);
});
