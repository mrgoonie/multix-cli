import { describe, expect, it } from "vitest";
import { importEncryptionKey } from "../src/accounts/provider-secret-crypto.js";
import { writeR2Settings } from "../src/accounts/r2-settings.js";
import { type JobCompletion, completionRecords } from "../src/jobs/job-completion.js";
import type { JobResult, JobSpec, JobView } from "../src/jobs/job-protocol.js";
import { JobRunner } from "../src/jobs/job-runner.js";
import { JobStore } from "../src/jobs/job-store.js";
import { connectedStorage } from "../src/library/account-library.js";
import { EXPECTED_SCAN_DELAY_MS, RECHECK_DELAY_MS } from "../src/library/capture-queue.js";
import { libraryCompletion } from "../src/library/library-completion.js";
import type { ReportedFile } from "../src/library/library-types.js";
import { accountFolder, storageBindingOf } from "../src/library/storage-binding.js";
import { fakeKv } from "./fake-kv.js";
import { DAY, OTHER_BUCKET, SETTINGS, world } from "./library-helpers.js";

const ALICE = "gh-1";
const BOB = "gh-2";
const JOB = "11111111-1111-4111-8111-111111111111";
const OTHER_JOB = "22222222-2222-4222-8222-222222222222";

const jobKey = async (user: string, job: string, name: string, directory = "multix") =>
  `${await accountFolder(user, directory)}/${job}/${name}`;

async function register(w: ReturnType<typeof world>, user = ALICE, jobId = JOB) {
  w.core(user).api.registerJob({
    jobId,
    binding: await storageBindingOf(SETTINGS),
    keyPrefix: `${await accountFolder(user, "multix")}/${jobId}`,
    command: "gemini generate",
    provider: "gemini",
    model: "nano",
    project: "web",
  });
}

const complete = (w: ReturnType<typeof world>, files: ReportedFile[], user = ALICE, jobId = JOB) =>
  w.core(user).api.completeJob({
    jobId,
    status: "succeeded",
    command: "gemini generate",
    provider: "gemini",
    model: "nano-2",
    files,
  });

describe("capturing job outputs", () => {
  it("keeps exactly the 2 stored files of a 3-file job through replays, two backfills and 8 days", async () => {
    const w = world();
    const a = await jobKey(ALICE, JOB, "a.png");
    const b = await jobKey(ALICE, JOB, "b.mp4");
    await register(w);
    w.s3.seed(`media/${a}`, "aaaa");
    w.s3.seed(`media/${b}`, "bbbbbb");
    const files: ReportedFile[] = [
      { name: "a.png", bytes: 4, state: "stored", sha256: "a".repeat(64) },
      { name: "b.mp4", bytes: 6, state: "stored", durationS: 5 },
      { name: "c.wav", bytes: 600_000_000, state: "too_large" },
    ];
    complete(w, files);
    await w.settle(ALICE);
    complete(w, files);
    w.clock.advance(RECHECK_DELAY_MS);
    await w.settle(ALICE);
    const binding = await storageBindingOf(SETTINGS);
    for (let i = 0; i < 2; i++) {
      w.core(ALICE).api.startBackfill(binding, ["multix"], false);
      await w.settle(ALICE);
      expect(w.core(ALICE).api.stats().backfill).toMatchObject({ added: 0, existing: 2 });
    }
    w.clock.advance(8 * DAY);
    await w.settle(ALICE);

    const { assets } = w.core(ALICE).index.list();
    expect(assets.map((x) => x.name).sort()).toEqual(["a.png", "b.mp4"]);
    expect(assets.find((x) => x.name === "a.png")).toMatchObject({
      sha256: "a".repeat(64),
      jobId: JOB,
      provider: "gemini",
      model: "nano-2",
      project: "web",
      key: a,
    });
    expect(assets.find((x) => x.name === "b.mp4")).toMatchObject({ durationS: 5, sha256: null });
    expect(w.core(ALICE).api.stats()).toMatchObject({
      assets: 2,
      pendingJobs: 0,
      skipped: [{ jobId: JOB, name: "c.wav", reason: "too_large" }],
    });
  });

  it("finds a file stored just before the job crashed, though nothing was reported", async () => {
    const w = world();
    await register(w);
    w.s3.seed(`media/${await jobKey(ALICE, JOB, "a.png")}`);
    await w.settle(ALICE);
    expect(w.core(ALICE).index.list().assets).toHaveLength(0);
    w.clock.advance(EXPECTED_SCAN_DELAY_MS);
    await w.settle(ALICE);
    expect(w.core(ALICE).index.list().assets).toMatchObject([
      { name: "a.png", provider: "gemini", model: "nano", sha256: null },
    ]);
  });

  it("looks once more for an upload that was still under way when the job ended", async () => {
    const w = world();
    await register(w);
    complete(w, [{ name: "late.png", bytes: 3, state: "failed" }]);
    await w.settle(ALICE);
    expect(w.core(ALICE).api.stats().skipped).toMatchObject([{ reason: "failed" }]);
    w.s3.seed(`media/${await jobKey(ALICE, JOB, "late.png")}`, "xyz");
    w.clock.advance(RECHECK_DELAY_MS);
    await w.settle(ALICE);
    expect(w.core(ALICE).api.stats()).toMatchObject({ assets: 1, skipped: [], pendingJobs: 0 });
  });

  it("indexes a job whose registration was lost, and drops it without storage", async () => {
    const w = world();
    w.s3.seed(`media/${await jobKey(ALICE, JOB, "a.png")}`);
    complete(w, []);
    await w.settle(ALICE);
    expect(w.core(ALICE).index.list().assets).toHaveLength(1);
    w.settings.set(BOB, null);
    complete(w, [], BOB);
    await w.settle(BOB);
    expect(w.core(BOB).api.stats()).toMatchObject({ assets: 0, pendingJobs: 0 });
  });

  it("keeps a job whose registration was lost until the storage settings can be read again", async () => {
    const w = world();
    w.s3.seed(`media/${await jobKey(ALICE, JOB, "a.png")}`);
    w.unreadable.add(ALICE);
    complete(w, []);
    w.core(ALICE).api.startBackfill(await storageBindingOf(SETTINGS), ["multix"], false);
    await w.settle(ALICE);
    expect(w.core(ALICE).api.stats()).toMatchObject({
      assets: 0,
      pendingJobs: 1,
      failingJobs: 1,
      lastError: "The storage settings could not be read",
      backfill: { state: "running" },
    });
    w.unreadable.delete(ALICE);
    w.clock.advance(DAY);
    await w.settle(ALICE);
    expect(w.core(ALICE).api.stats()).toMatchObject({
      assets: 1,
      failingJobs: 0,
      backfill: { state: "done" },
    });
  });

  it("tells settings that cannot be read from having none", async () => {
    const kv = fakeKv();
    const env = {
      ACCOUNTS_KV: kv as never,
      SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    };
    expect(await connectedStorage(env, ALICE)).toBeNull();
    await writeR2Settings(
      kv as never,
      await importEncryptionKey(env.SECRETS_ENCRYPTION_KEY),
      ALICE,
      SETTINGS,
    );
    expect((await connectedStorage(env, ALICE))?.binding.bucket).toBe("media");
    const replaced = { ...env, SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString("base64") };
    await expect(connectedStorage(replaced, ALICE)).rejects.toThrow("could not be read");
  });

  it("waits out a storage failure and a disconnected bucket", async () => {
    const w = world();
    await register(w);
    w.s3.seed(`media/${await jobKey(ALICE, JOB, "a.png")}`);
    complete(w, []);
    w.s3.failWith(() => new Response("", { status: 503 }));
    await w.settle(ALICE);
    expect(w.core(ALICE).api.stats()).toMatchObject({
      failingJobs: 1,
      lastError: "Storage list failed: HTTP 503",
    });
    w.s3.failWith(undefined);
    w.settings.set(ALICE, OTHER_BUCKET);
    w.clock.advance(DAY);
    await w.core(ALICE).reconcile();
    expect(w.core(ALICE).api.stats()).toMatchObject({
      assets: 0,
      lastError: "storage_disconnected",
    });
    w.settings.set(ALICE, SETTINGS);
    w.clock.advance(DAY);
    await w.settle(ALICE);
    expect(w.core(ALICE).api.stats()).toMatchObject({ assets: 1, failingJobs: 0 });
  });

  it("keeps two accounts apart, even with the same file names in one bucket", async () => {
    const w = world();
    for (const user of [ALICE, BOB]) {
      await register(w, user);
      w.s3.seed(`media/${await jobKey(user, JOB, "same.png")}`, user);
      complete(w, [], user);
      await w.settle(user);
    }
    const [mine] = w.core(ALICE).index.list().assets;
    const [theirs] = w.core(BOB).index.list().assets;
    expect(mine?.name).toBe(theirs?.name);
    expect(mine?.key).not.toBe(theirs?.key);
    expect(w.core(BOB).api.get(mine?.id as string)).toBeNull();
    w.core(ALICE).api.startBackfill(await storageBindingOf(SETTINGS), ["multix"], false);
    await w.settle(ALICE);
    expect(w.core(ALICE).api.stats()).toMatchObject({ assets: 1, backfill: { scanned: 1 } });
  });
});

describe("backfill", () => {
  async function seeded(pageSize = 3) {
    const w = world({ pageSize });
    for (let i = 0; i < 7; i++) {
      w.s3.seed(`media/${await jobKey(ALICE, JOB, `file ${i} & más+.png`)}`, `body ${i}`);
    }
    w.s3.seed(`media/${await jobKey(ALICE, OTHER_JOB, "old.mp3", "archive")}`);
    const folder = await accountFolder(ALICE, "multix");
    for (const key of [
      `${folder}/notes.txt`,
      `${folder}/${JOB}/nested/x.png`,
      `${folder}/library/up_1/x.png`,
    ]) {
      w.s3.seed(`media/${key}`);
    }
    w.s3.seed("media/private/holiday.jpg");
    w.s3.seed(`media/${await jobKey(BOB, JOB, "theirs.png")}`);
    return { w, binding: await storageBindingOf(SETTINGS) };
  }

  it("previews without writing, then adds only this account's job files", async () => {
    const { w, binding } = await seeded();
    const { api } = w.core(ALICE);
    api.startBackfill(binding, ["multix", "archive"], true);
    await w.settle(ALICE);
    const counts = { state: "done", scanned: 11, added: 8, existing: 0, excluded: 3, conflicts: 0 };
    expect(api.stats()).toMatchObject({ assets: 0, backfill: { ...counts, dryRun: true } });
    api.startBackfill(binding, ["multix", "archive"], false);
    await w.settle(ALICE);
    expect(api.stats()).toMatchObject({ assets: 8, backfill: { ...counts, dryRun: false } });
    const page = w.core(ALICE).index.list({ query: "más+" });
    expect(page.assets).toHaveLength(7);
    expect(page.assets[0]).toMatchObject({ provider: null, model: null, jobId: JOB });
    const listed = w.s3.requests.map((r) => new URLSearchParams(r.query).get("prefix"));
    const own = await Promise.all(["multix", "archive"].map((d) => accountFolder(ALICE, d)));
    expect(listed.every((prefix) => own.some((folder) => prefix === `${folder}/`))).toBe(true);
  });

  it("continues where it stopped after an error, and pauses on another bucket", async () => {
    const { w, binding } = await seeded();
    const { api } = w.core(ALICE);
    const { id } = api.startBackfill(binding, ["multix"], false);
    await w.core(ALICE).reconcile();
    const first = api.stats().backfill?.scanned as number;
    expect(first).toBe(3);
    w.s3.failWith(() => "unreachable");
    await w.settle(ALICE);
    expect(api.stats().backfill).toMatchObject({ state: "running", scanned: 3 });
    expect(api.stats().backfill?.error).toContain("could not be reached");
    w.s3.failWith(undefined);
    w.settings.set(ALICE, OTHER_BUCKET);
    w.clock.advance(DAY);
    await w.settle(ALICE);
    expect(api.stats().backfill).toMatchObject({ state: "paused", error: "storage_disconnected" });
    w.settings.set(ALICE, SETTINGS);
    expect(api.startBackfill(binding, ["multix"], false).id).toBe(id);
    await w.settle(ALICE);
    expect(api.stats()).toMatchObject({
      assets: 7,
      backfill: { state: "done", scanned: 10, added: 7, excluded: 3 },
    });
  });

  it("reports files that changed since they were indexed", async () => {
    const { w, binding } = await seeded();
    const { api } = w.core(ALICE);
    api.startBackfill(binding, ["multix"], false);
    await w.settle(ALICE);
    const key = await jobKey(ALICE, JOB, "file 0 & más+.png");
    w.s3.seed(`media/${key}`, "another body");
    api.startBackfill(binding, ["multix"], false);
    await w.settle(ALICE);
    expect(api.stats().backfill).toMatchObject({
      conflicts: 1,
      conflictSamples: [{ key, reason: "size_changed" }],
      existing: 6,
    });
  });
});

describe("jobs and the library", () => {
  const prepared = {
    group: "gemini",
    command: "gemini generate",
    argv: ["gemini", "generate", "--model", "nano"],
    keyGroups: ["gemini"],
    inputs: [],
    request: { command: "gemini generate", options: { model: "nano" } },
    settings: {},
  };

  async function run(library: unknown, r2 = SETTINGS as typeof SETTINGS | null) {
    const specs: JobSpec[] = [];
    const view: JobView = { status: "succeeded", createdAt: 1, finishedAt: 2 };
    const runner = new JobRunner({
      userId: ALICE,
      keys: {},
      store: new JobStore(fakeKv() as never),
      backend: {
        start: async (_id: string, spec: JobSpec) => {
          specs.push(spec);
          return view;
        },
        status: async () => view,
        cancel: async () => view,
      } as never,
      quota: { acquire: async () => "ok", release: async () => undefined } as never,
      caps: { perAccount: 1, total: 1 },
      r2Settings: async () => r2,
      library: library as never,
    });
    const payload = await runner.run(prepared as never, 0, JOB);
    return { specs, payload };
  }

  it("records where a job will store its files before it starts, without credentials", async () => {
    const registered: unknown[] = [];
    const { specs } = await run({ registerJob: async (job: unknown) => void registered.push(job) });
    expect(registered).toMatchObject([
      { jobId: JOB, keyPrefix: specs[0]?.upload?.keyPrefix, provider: "gemini", model: "nano" },
    ]);
    expect(JSON.stringify(registered)).not.toContain(SETTINGS.secretAccessKey);
    expect(JSON.stringify(registered)).not.toContain(SETTINGS.accessKeyId);
  });

  it("runs the job when the library fails, and does not call it without storage", async () => {
    const broken = {
      registerJob: async () => {
        throw new Error("down");
      },
    };
    expect((await run(broken)).payload.status).toBe("succeeded");
    let calls = 0;
    const { payload } = await run({ registerJob: async () => void calls++ }, null);
    expect(payload.note).toContain("Output storage is not configured");
    expect(calls).toBe(0);
  });

  it("hands every ended job over without URLs, and nothing when it is turned off", () => {
    const { namespace } = world();
    const result: JobResult = {
      status: "failed",
      exitCode: 0,
      stdout: "",
      stderrTail: "",
      outputs: [
        { name: "a.png", url: "https://signed.example.com/a?sig=1", bytes: 3 },
        { name: "b.png", url: null, bytes: 4 },
      ],
      run: {
        command: "gemini generate",
        provider: "gemini",
        ok: true,
        exitCode: 0,
        durationMs: 1,
        outputs: [{ name: "a.png", bytes: 3, sha256: "f".repeat(64) }],
      },
    };
    const completion = (status: JobView["status"], extra = {}): JobCompletion => ({
      jobId: JOB,
      userId: ALICE,
      command: "gemini generate",
      view: { status, createdAt: 1, finishedAt: 2, ...extra },
    });
    const env = { MULTIX_LIBRARY: namespace };
    for (const status of ["succeeded", "failed", "timed_out", "canceled"] as const) {
      expect(completionRecords(env, completion(status)).has("library")).toBe(true);
    }
    const record = completionRecords(env, completion("failed", { result })).get("library");
    expect(record?.data).toMatchObject({
      files: [
        { name: "a.png", state: "stored", sha256: "f".repeat(64) },
        { name: "b.png", state: "not_sent" },
      ],
    });
    expect(JSON.stringify(record)).not.toContain("https://");
    const off = { ...env, MULTIX_LIBRARY_ENABLED: "false" };
    expect(completionRecords(off, completion("succeeded")).size).toBe(0);
    expect(libraryCompletion.enabled({})).toBe(false);
  });
});
