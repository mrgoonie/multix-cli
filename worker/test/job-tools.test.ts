import { describe, expect, it } from "vitest";
import type { R2Settings } from "../src/accounts/r2-settings.js";
import {
  type AcquireResult,
  DEFAULT_JOB_CAPS,
  type JobCaps,
  type JobQuota,
  SERVER_SLOTS_NAME,
  accountBusyError,
  takeSlot,
} from "../src/jobs/account-job-quota.js";
import { type JobSpec, type JobView, SERVER_AT_CAPACITY_ERROR } from "../src/jobs/job-protocol.js";
import { type JobToolsContext, NO_STORAGE_NOTE, outputKeyPrefix } from "../src/jobs/job-runner.js";
import { type JobBackend, JobStore } from "../src/jobs/job-store.js";
import { PresetStore, withPresetModel } from "../src/presets/preset-store.js";
import { memoryClaims } from "./fake-claims.js";
import { fakeKv } from "./fake-kv.js";
import legacySchemas from "./fixtures/legacy-tool-input-schemas.json";
import { callTool, fullEnv, rpc } from "./helpers.js";

const GEMINI_KEY = "AIza-gemini-secret-value-1234";
const R2: R2Settings = {
  accountId: "0123456789abcdef0123456789abcdef",
  accessKeyId: "r2-access-key-id-123456",
  secretAccessKey: "r2-secret-access-key-value-123456",
  bucket: "media",
};

/** Backend stub: each job reports `running` for `runningPolls` status reads, then `final`. */
class FakeBackend implements JobBackend {
  readonly specs = new Map<string, JobSpec>();
  readonly canceled: string[] = [];
  private readonly polls = new Map<string, number>();

  constructor(
    private readonly final: (spec: JobSpec) => JobView,
    private readonly runningPolls = 1,
  ) {}

  async start(jobId: string, spec: JobSpec, _userId: string): Promise<JobView> {
    this.specs.set(jobId, spec);
    this.polls.set(jobId, 0);
    return { status: "running", createdAt: 1 };
  }

  async status(jobId: string): Promise<JobView | null> {
    const spec = this.specs.get(jobId);
    if (!spec) return null;
    const n = (this.polls.get(jobId) ?? 0) + 1;
    this.polls.set(jobId, n);
    if (this.canceled.includes(jobId)) return { status: "canceled", createdAt: 1, finishedAt: 2 };
    return n > this.runningPolls ? this.final(spec) : { status: "running", createdAt: 1 };
  }

  async cancel(jobId: string): Promise<JobView | null> {
    if (!this.specs.has(jobId)) return null;
    this.canceled.push(jobId);
    return { status: "canceled", createdAt: 1, finishedAt: 2, error: "Canceled by the caller" };
  }
}

const succeeded = (spec: JobSpec): JobView => ({
  status: "succeeded",
  createdAt: 1,
  finishedAt: 2,
  result: {
    status: "succeeded",
    exitCode: 0,
    stdout: `saved out/cat.png with key ${spec.env.GEMINI_API_KEY ?? "none"}`,
    stderrTail: `debug ${spec.upload?.r2.secretAccessKey ?? ""}`,
    outputs: [{ name: "cat.png", url: "https://media.example.com/cat.png", bytes: 42 }],
  },
});

/** In-memory JobQuota with the real slot rules, keyed by account plus one server-wide set. */
class FakeQuota implements JobQuota {
  private readonly claims = memoryClaims();
  claimed = this.claims.claimed;
  claim = this.claims.claim;
  async blockingBudget(): Promise<boolean> {
    return false;
  }
  readonly slots = new Map<string, Record<string, number>>();
  readonly released: string[] = [];

  constructor(readonly caps: JobCaps = DEFAULT_JOB_CAPS) {}

  private take(name: string, jobId: string, limit: number): boolean {
    const { ok, slots } = takeSlot(this.slots.get(name) ?? {}, jobId, 0, limit);
    this.slots.set(name, slots);
    return ok;
  }

  async acquire(userId: string, jobId: string): Promise<AcquireResult> {
    if (!this.take(userId, jobId, this.caps.perAccount)) return "account-busy";
    if (this.take(SERVER_SLOTS_NAME, jobId, this.caps.total)) return "ok";
    delete this.slots.get(userId)?.[jobId];
    return "server-busy";
  }

  async release(userId: string, jobId: string): Promise<void> {
    this.released.push(jobId);
    delete this.slots.get(userId)?.[jobId];
    delete this.slots.get(SERVER_SLOTS_NAME)?.[jobId];
  }
}

function jobsContext(
  backend: JobBackend,
  overrides: Partial<JobToolsContext> = {},
): JobToolsContext & { clock: { t: number } } {
  const clock = { t: 0 };
  return {
    userId: "gh-1",
    keys: { GEMINI_API_KEY: GEMINI_KEY },
    store: new JobStore(fakeKv()),
    backend,
    quota: new FakeQuota(),
    caps: DEFAULT_JOB_CAPS,
    r2Settings: async () => null,
    sleep: async (ms) => {
      clock.t += ms;
    },
    now: () => clock.t,
    clock,
    ...overrides,
  };
}

const env = fullEnv({ GEMINI_API_KEY: GEMINI_KEY });

type JsonSchema = { properties: Record<string, unknown>; [key: string]: unknown };
const pick = (obj: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));

describe("CLI runner tools", () => {
  it("keeps the tool input schemas 2025 clients already know", async () => {
    const list = await rpc(
      env,
      "tools/list",
      {},
      { jobs: jobsContext(new FakeBackend(succeeded)) },
    );
    const schemas = Object.fromEntries(
      list.result.tools.map((t: { name: string; inputSchema: unknown }) => [t.name, t.inputSchema]),
    );
    // New tools and optional parameters are allowed; anything a 2025 client
    // sends must still validate the same way.
    expect(Object.keys(schemas)).toEqual(expect.arrayContaining(Object.keys(legacySchemas)));
    for (const [name, legacy] of Object.entries(legacySchemas) as [string, JsonSchema][]) {
      const current = schemas[name] as JsonSchema;
      const { properties: legacyProps, ...legacyRest } = legacy;
      const { properties: currentProps, ...currentRest } = current;
      expect(currentRest, name).toEqual(legacyRest);
      expect(pick(currentProps, Object.keys(legacyProps)), name).toEqual(legacyProps);
    }
  });

  it("lists the job tools only when the job backend is available", async () => {
    const withJobs = await rpc(
      env,
      "tools/list",
      {},
      { jobs: jobsContext(new FakeBackend(succeeded)) },
    );
    const names = withJobs.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "multix_catalog",
        "multix_decide",
        "multix_model_catalog",
        "multix_run",
        "multix_job_status",
        "multix_job_cancel",
        "multix_route",
        "multix_route_run",
        "multix_skills",
      ]),
    );
    expect(names).toHaveLength(9);
    const without = await rpc(env, "tools/list");
    expect(without.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "multix_catalog",
      "multix_model_catalog",
      "multix_route",
      "multix_skills",
    ]);
  });

  it("multix_catalog lists groups with key readiness and never key values", async () => {
    const jobs = jobsContext(new FakeBackend(succeeded));
    const result = await callTool(env, "multix_catalog", {}, { jobs });
    const groups = result.structuredContent.groups as { group: string; has_keys: boolean }[];
    const byName = Object.fromEntries(groups.map((g) => [g.group, g.has_keys]));
    expect(byName).toMatchObject({ gemini: true, openai: false, media: true });
    expect(byName.check).toBeUndefined();
    expect(byName.update).toBeUndefined();
    expect(result.content[0].text).not.toContain(GEMINI_KEY);

    const detail = await callTool(env, "multix_catalog", { group: "openai" }, { jobs });
    const generate = detail.structuredContent.commands.find(
      (c: { command: string }) => c.command === "openai generate",
    );
    const driver = generate.options.find((o: { name: string }) => o.name === "driver");
    expect(driver.forced).toBe("api");
    const unknown = await callTool(env, "multix_catalog", { group: "nope" }, { jobs });
    expect(unknown.isError).toBe(true);
  });

  it("multix_catalog filters by task and inspects verified models from the CLI registry", async () => {
    const jobs = jobsContext(new FakeBackend(succeeded));
    const speech = (await callTool(env, "multix_catalog", { task: "speech" }, { jobs }))
      .structuredContent;
    expect(speech.schema).toBe("multix.capabilities/v1");
    const commands = speech.commands.map((c: { command: string }) => c.command);
    expect(commands).toContain("gemini generate-speech");
    expect(commands).not.toContain("fal run");
    expect(commands).not.toContain("openrouter generate");
    const models = speech.models as { model: string; command: string; has_keys: boolean }[];
    expect(models.map((m) => m.model)).toContain("elevenlabs/tts/eleven-v4");
    const native = models.filter((m) => m.command === "gemini generate-speech");
    expect(native.map((m) => m.model).sort()).toEqual([
      "gemini-3.8-flash-lite-tts",
      "gemini-3.8-flash-tts",
    ]);
    expect(native.every((m) => m.has_keys)).toBe(true);
    expect(
      models
        .filter((m) => !native.includes(m))
        .every((m) => m.command.startsWith("fal ") && m.has_keys === false),
    ).toBe(true);
    expect(models.find((m) => m.model === "elevenlabs/tts/eleven-v4")?.command).toBe("fal tts");
    const tts = speech.commands.find(
      (c: { command: string }) => c.command === "gemini generate-speech",
    );
    expect(tts).toMatchObject({ has_keys: true, tasks: ["speech"], outputs: ["audio"] });

    const inGroup = (
      await callTool(env, "multix_catalog", { task: "speech", group: "gemini" }, { jobs })
    ).structuredContent;
    expect(inGroup.commands.map((c: { command: string }) => c.command)).toEqual([
      "gemini generate-speech",
    ]);
    expect(inGroup.models).toEqual(native);

    const model = (
      await callTool(env, "multix_catalog", { model: "google/gemini-3.8-flash-tts" }, { jobs })
    ).structuredContent;
    expect(model.verified).toMatchObject({ provider: "fal", command: "fal tts" });
    expect(model.verified.voices).toContain("Kore");
    expect(model.usage).toContain('command "fal tts", args ["<text>"]');
    // Typed fal tts flags set the endpoint fields; the rest go through input.
    expect(model.usage).toContain('"voice": "<voice>"');
    expect(model.usage).toContain('"style": "<style_instructions>"');
    expect(model.usage).toMatch(/"input": "<JSON object with any of [^>]*turns/);
    expect(model.usage).not.toContain("by long name");
    expect(model.usage).not.toContain('"style_instructions":');

    const eleven = (
      await callTool(env, "multix_catalog", { model: "elevenlabs/tts/eleven-v4" }, { jobs })
    ).structuredContent;
    expect(eleven.usage).toContain('"format": "<output_format>"');
    expect(eleven.usage).toContain('"language": "<language_code>"');
    expect(eleven.usage).not.toContain('"stability":');

    const runner = (
      await callTool(env, "multix_catalog", { model: "fal-ai/minimax/speech-2.8-hd" }, { jobs })
    ).structuredContent;
    expect(runner.usage).toContain('command "fal run", args ["fal-ai/minimax/speech-2.8-hd"]');

    const unknownModel = (
      await callTool(env, "multix_catalog", { model: "someone/new-model" }, { jobs })
    ).structuredContent;
    expect(unknownModel.verified).toBeNull();

    const badTask = await callTool(env, "multix_catalog", { task: "telepathy" }, { jobs });
    expect(badTask.isError).toBe(true);
  });

  it("runs a job, waits for it, and scrubs keys from its output (no R2: note, no upload)", async () => {
    const backend = new FakeBackend(succeeded, 2);
    const jobs = jobsContext(backend);
    const result = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "a cat" }, wait_seconds: 10 },
      { jobs },
    );
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent;
    expect(payload).toMatchObject({ status: "succeeded", exit_code: 0, note: NO_STORAGE_NOTE });
    expect(payload.outputs).toEqual([
      { name: "cat.png", url: "https://media.example.com/cat.png", bytes: 42 },
    ]);
    expect(payload.stdout).toBe("saved out/cat.png with key [redacted]");
    expect(result.content[0].text).not.toContain(GEMINI_KEY);

    const spec = backend.specs.get(payload.job_id);
    expect(spec?.argv).toEqual(["gemini", "generate", "--prompt=a cat"]);
    expect(spec?.env).toEqual({ GEMINI_API_KEY: GEMINI_KEY });
    expect(spec?.upload).toBeUndefined();
    expect(jobs.clock.t).toBe(6_000); // two running reads, then the result, 2 s apart
  });

  it("uploads to the account's R2 prefix and scrubs R2 credentials", async () => {
    const backend = new FakeBackend(succeeded, 0);
    const jobs = jobsContext(backend, { r2Settings: async () => R2 });
    const result = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "a cat" } },
      { jobs },
    );
    const payload = result.structuredContent;
    const spec = backend.specs.get(payload.job_id);
    expect(spec?.upload?.keyPrefix).toBe(await outputKeyPrefix("gh-1", payload.job_id));
    expect(spec?.upload?.keyPrefix).toMatch(/^multix\/[0-9a-f]{16}\/[0-9a-f-]{36}$/);
    expect(payload.note).toBeUndefined();
    expect(payload.stderr_tail).toBe("debug [redacted]");
  });

  it("uploads under the account's chosen directory path", async () => {
    const backend = new FakeBackend(succeeded, 0);
    const jobs = jobsContext(backend, { r2Settings: async () => ({ ...R2, prefix: "team/out" }) });
    const result = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "a cat" } },
      { jobs },
    );
    const spec = backend.specs.get(result.structuredContent.job_id);
    expect(spec?.upload?.keyPrefix).toMatch(/^team\/out\/[0-9a-f]{16}\/[0-9a-f-]{36}$/);
  });

  it("records the provider and model a job runs with its owner record", async () => {
    const store = new JobStore(fakeKv());
    const jobs = jobsContext(new FakeBackend(succeeded), { store });
    const result = await callTool(
      env,
      "multix_run",
      {
        command: "gemini generate",
        options: { prompt: "a cat", model: "imagen-4.0-generate-001" },
      },
      { jobs },
    );
    const record = await store.ownedBy(result.structuredContent.job_id, "gh-1");
    expect(record).toMatchObject({
      command: "gemini generate",
      provider: "gemini",
      model: "imagen-4.0-generate-001",
    });
  });

  it("returns a running job after wait_seconds and lets only its owner read or cancel it", async () => {
    const backend = new FakeBackend(succeeded, 100);
    const store = new JobStore(fakeKv());
    const owner = jobsContext(backend, { store });
    const started = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "slow" }, wait_seconds: 0 },
      { jobs: owner },
    );
    const jobId = started.structuredContent.job_id as string;
    expect(started.structuredContent).toMatchObject({
      status: "running",
      next: { tool: "multix_job_status", arguments: { job_id: jobId } },
    });

    const intruder = jobsContext(backend, { store, userId: "gh-2" });
    for (const tool of ["multix_job_status", "multix_job_cancel"]) {
      const denied = await callTool(env, tool, { job_id: jobId }, { jobs: intruder });
      expect(denied.isError).toBe(true);
      expect(denied.content[0].text).toBe("Job not found");
    }
    expect(backend.canceled).toEqual([]);

    const status = await callTool(env, "multix_job_status", { job_id: jobId }, { jobs: owner });
    expect(status.structuredContent.status).toBe("running");
    const canceled = await callTool(env, "multix_job_cancel", { job_id: jobId }, { jobs: owner });
    expect(canceled.structuredContent).toMatchObject({ status: "canceled" });
    expect(backend.canceled).toEqual([jobId]);
    const missing = await callTool(
      env,
      "multix_job_status",
      { job_id: "not-a-job" },
      { jobs: owner },
    );
    expect(missing.content[0].text).toBe("Job not found");
  });

  it("caps running jobs per account with a distinct busy error", async () => {
    const backend = new FakeBackend(succeeded, 100);
    const quota = new FakeQuota();
    const run = (jobs: JobToolsContext) =>
      callTool(
        env,
        "multix_run",
        { command: "gemini generate", options: { prompt: "p" }, wait_seconds: 0 },
        { jobs },
      );
    const mine = jobsContext(backend, { quota });
    expect((await run(mine)).structuredContent.status).toBe("running");
    expect((await run(mine)).structuredContent.status).toBe("running");
    const third = await run(mine);
    expect(third.isError).toBe(true);
    expect(third.content[0].text).toBe(accountBusyError(2));
    expect(third.content[0].text).toMatch(/^busy: you already have 2 running jobs/);
    expect(third.structuredContent?.error).toMatchObject({ code: "RATE_LIMITED", retryable: true });
    expect(backend.specs.size).toBe(2);
    // Another account is not affected.
    const other = jobsContext(backend, { quota, userId: "gh-2" });
    expect((await run(other)).structuredContent.status).toBe("running");
  });

  it("applies configured caps: per account and server-wide", async () => {
    const backend = new FakeBackend(succeeded, 100);
    const caps = { perAccount: 1, total: 2 };
    const quota = new FakeQuota(caps);
    const run = (userId: string) =>
      callTool(
        env,
        "multix_run",
        { command: "gemini generate", options: { prompt: "p" }, wait_seconds: 0 },
        { jobs: jobsContext(backend, { quota, caps, userId }) },
      );
    expect((await run("gh-1")).structuredContent.status).toBe("running");
    const second = await run("gh-1");
    expect(second.content[0].text).toBe(
      "busy: you already have 1 running job; wait for one to finish or cancel it",
    );
    expect((await run("gh-2")).structuredContent.status).toBe("running");
    const full = await run("gh-3");
    expect(full.isError).toBe(true);
    expect(full.content[0].text).toBe(SERVER_AT_CAPACITY_ERROR);
    // The refused job keeps no account slot.
    expect(Object.keys(quota.slots.get("gh-3") ?? {})).toHaveLength(0);
    expect(backend.specs.size).toBe(2);
  });

  it("reports a full server separately and gives the slot back when the start fails", async () => {
    const quota = new FakeQuota();
    const full = new FakeBackend(succeeded);
    full.start = async () => ({
      status: "failed",
      createdAt: 1,
      finishedAt: 1,
      error: SERVER_AT_CAPACITY_ERROR,
    });
    const atCapacity = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "p" } },
      { jobs: jobsContext(full, { quota }) },
    );
    expect(atCapacity.isError).toBe(true);
    expect(atCapacity.content[0].text).toBe(SERVER_AT_CAPACITY_ERROR);

    const broken = new FakeBackend(succeeded);
    broken.start = async () => {
      throw new Error("rpc lost");
    };
    const failed = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "p" } },
      { jobs: jobsContext(broken, { quota }) },
    );
    expect(failed.isError).toBe(true);
    expect(quota.released).toHaveLength(1);
    expect(Object.keys(quota.slots.get("gh-1") ?? {})).toHaveLength(1); // the capacity job's DO releases its own
  });

  it("counts the container start against wait_seconds", async () => {
    const backend = new FakeBackend(succeeded, 100);
    const jobs = jobsContext(backend);
    const slowStart = backend.start.bind(backend);
    backend.start = async (jobId, spec, userId) => {
      jobs.clock.t += 30_000; // a cold start
      return slowStart(jobId, spec, userId);
    };
    const result = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "p" }, wait_seconds: 40 },
      { jobs },
    );
    expect(result.structuredContent.status).toBe("running");
    expect(jobs.clock.t).toBe(40_000);
  });

  it("reports validation errors with CLI flag names and starts nothing", async () => {
    const backend = new FakeBackend(succeeded);
    const jobs = jobsContext(backend);
    const result = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "p", "num-images": 9 } },
      { jobs },
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("--num-images must be at most 4 on this server");
    expect(result.structuredContent?.error).toMatchObject({
      code: "INVALID_INPUT",
      retryable: false,
    });
    expect(backend.specs.size).toBe(0);
  });

  it("prices the duration supplied by the server for OpenRouter image guidance", async () => {
    const backend = new FakeBackend(succeeded);
    const result = await callTool(
      env,
      "multix_run",
      {
        command: "openrouter image-to-video",
        options: { model: "meta/muse-video-2", prompt: "waves", resolution: "720p" },
        inputs: { "ref-image": ["https://cdn.example.com/wave.jpg"] },
        estimate: true,
        max_cost_usd: 0.4,
      },
      { jobs: jobsContext(backend) },
    );
    expect(result.structuredContent).toMatchObject({
      estimate: {
        upper_bound: "proven",
        high_usd: 0.4,
        units: { output_video_seconds: { high: 5 } },
      },
      budget: { ok: true },
    });
    expect(backend.specs.size).toBe(0);
  });

  it("prices the resolution and length the server fills in, not the CLI's own defaults", async () => {
    const quote = async (
      args: Record<string, unknown>,
      vars: Record<string, string> = {},
      backend = new FakeBackend(succeeded),
    ) => {
      const result = await callTool({ ...env, ...vars }, "multix_run", args, {
        jobs: jobsContext(backend),
      });
      return { result, backend };
    };
    const high = async (options: Record<string, unknown>, vars?: Record<string, string>) => {
      const { result } = await quote({ command: "byteplus video", options, estimate: true }, vars);
      return (result.structuredContent as { estimate: { high_usd: number } }).estimate.high_usd;
    };
    const omitted = await high({ prompt: "waves" });
    expect(omitted).toBe(await high({ prompt: "waves", resolution: "720p" }));
    expect(omitted).toBeLessThan(await high({ prompt: "waves", resolution: "1080p" }));

    // An operator that allows only 4k makes the omitted resolution 4k: the cap must see that price.
    const only4k = { MULTIX_MCP_ALLOWED_RESOLUTIONS: "4k" };
    const fourK = await high({ prompt: "waves" }, only4k);
    expect(fourK).toBe(await high({ prompt: "waves", resolution: "4k" }, only4k));
    const run = {
      command: "byteplus video",
      options: { prompt: "waves" },
      cost_policy: "estimate",
    };
    const refused = await quote({ ...run, max_cost_usd: fourK - 0.01 }, only4k);
    expect(refused.result.isError).toBe(true);
    expect(refused.backend.specs.size).toBe(0);

    const music = await quote({
      command: "elevenlabs music",
      options: { prompt: "jazz" },
      estimate: true,
    });
    expect(music.result.structuredContent).toMatchObject({
      estimate: { units: { output_audio_seconds: { low: 30, high: 30 } } },
    });
  });

  it("estimate returns a priced range and starts nothing", async () => {
    const backend = new FakeBackend(succeeded);
    const jobs = jobsContext(backend);
    const result = await callTool(
      env,
      "multix_run",
      {
        command: "elevenlabs tts",
        options: { text: "Xin chào thế giới", "previous-text": "Trước đó." },
        estimate: true,
        max_cost_usd: 0.0001,
      },
      { jobs },
    );
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      estimate_only: true,
      command: "elevenlabs tts",
      estimate: {
        status: "estimated",
        upper_bound: "proven",
        units: { characters: { low: 17, expected: 17, high: 26 } },
      },
      budget: { ok: false, code: "BUDGET_EXCEEDED", max_cost_usd: 0.0001 },
    });
    expect(backend.specs.size).toBe(0);
  });

  it("max_cost_usd refuses an unknown or unproven ceiling before starting a job", async () => {
    const backend = new FakeBackend(succeeded);
    const jobs = jobsContext(backend);
    const unknown = await callTool(
      env,
      "multix_run",
      { command: "cloudflare generate", options: { prompt: "a cat" }, max_cost_usd: 5 },
      { jobs },
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0].text).toMatch(
      /^Refusing to run: cost of cloudflare( \S+)? is unknown/,
    );
    const unproven = await callTool(
      env,
      "multix_run",
      { command: "gemini generate-speech", options: { text: "hi" }, max_cost_usd: 5 },
      { jobs },
    );
    expect(unproven.isError).toBe(true);
    expect(unproven.content[0].text).toContain('cost_policy "estimate"');
    expect(backend.specs.size).toBe(0);
  });

  it("fish tts with a --dictionary-file input is refused under max_cost_usd: the aliases are not read here", async () => {
    const backend = new FakeBackend(succeeded);
    const jobs = jobsContext(backend);
    const run = {
      command: "fish tts",
      options: { text: "50 km/h" },
      inputs: { "dictionary-file": "https://example.com/dict.json" },
    };
    const refused = await callTool(env, "multix_run", { ...run, max_cost_usd: 5 }, { jobs });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/^Refusing to run: cost of fish is unknown/);
    expect(refused.content[0].text).toContain("--dictionary-file");
    expect(refused.structuredContent?.error).toMatchObject({ code: "BUDGET_UNPROVEN" });
    const priced = await callTool(
      env,
      "multix_run",
      { command: "fish tts", options: { text: "50 km/h" }, estimate: true, max_cost_usd: 5 },
      { jobs },
    );
    expect(priced.structuredContent).toMatchObject({
      estimate: { status: "estimated", provider: "fish" },
      budget: { ok: true },
    });
    expect(backend.specs.size).toBe(0);
  });

  it("max_cost_usd with cost_policy estimate lets an estimated ceiling under the limit run", async () => {
    const backend = new FakeBackend(succeeded, 0);
    const jobs = jobsContext(backend);
    const result = await callTool(
      env,
      "multix_run",
      {
        command: "gemini generate-speech",
        options: { text: "hi" },
        max_cost_usd: 5,
        cost_policy: "estimate",
        wait_seconds: 10,
      },
      { jobs },
    );
    expect(result.isError).toBeUndefined();
    expect(backend.specs.size).toBe(1);
  });
});

describe("multix_run: runs the operator caps cannot bound", () => {
  const falEnv = (mode?: string) =>
    fullEnv({ FAL_KEY: "fal-key-1234567890", MULTIX_MCP_UNCAPPED_SPEND: mode });
  const falRun = { command: "fal run", args: ["fal-ai/any-model"], options: { input: "{}" } };

  it("refuses a pass-through run without max_cost_usd and starts nothing", async () => {
    const backend = new FakeBackend(succeeded);
    const result = await callTool(falEnv(), "multix_run", falRun, {
      jobs: jobsContext(backend),
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(
      '"fal run" is not bounded by this server\'s caps: the request body is passed to the provider as given. Pass max_cost_usd',
    );
    expect(backend.specs.size).toBe(0);
  });

  it("with max_cost_usd still refuses a run whose price is unknown (fail closed)", async () => {
    const backend = new FakeBackend(succeeded);
    const result = await callTool(
      falEnv("budget"),
      "multix_run",
      { ...falRun, max_cost_usd: 1, cost_policy: "estimate" },
      { jobs: jobsContext(backend) },
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^Refusing to run: cost of .* is unknown/);
    expect(backend.specs.size).toBe(0);
  });

  it("answers an estimate-only call without starting a job", async () => {
    const backend = new FakeBackend(succeeded);
    const result = await callTool(
      falEnv(),
      "multix_run",
      { ...falRun, estimate: true },
      { jobs: jobsContext(backend) },
    );
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ estimate_only: true, command: "fal run" });
    expect(backend.specs.size).toBe(0);
  });

  it("deny refuses even with a budget; allow runs it", async () => {
    const denied = new FakeBackend(succeeded);
    const refused = await callTool(
      falEnv("deny"),
      "multix_run",
      { ...falRun, max_cost_usd: 1 },
      { jobs: jobsContext(denied) },
    );
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("This server does not run such commands.");
    const estimate = await callTool(
      falEnv("deny"),
      "multix_run",
      { ...falRun, estimate: true },
      { jobs: jobsContext(denied) },
    );
    expect(estimate.structuredContent).toMatchObject({ estimate_only: true });
    expect(denied.specs.size).toBe(0);

    const allowed = new FakeBackend(succeeded, 0);
    const ran = await callTool(
      falEnv("allow"),
      "multix_run",
      { ...falRun, wait_seconds: 10 },
      { jobs: jobsContext(allowed) },
    );
    expect(ran.isError).toBeUndefined();
    expect(allowed.specs.size).toBe(1);
  });

  it("prices a Kling 4.5 Preview fal run from its model id and enforces max_cost_usd", async () => {
    const kling = {
      command: "fal run",
      args: ["kling/v4.5-preview/text-to-video"],
      options: { input: '{"prompt":"a fox","duration":5,"resolution":"480p"}' },
    };
    const backend = new FakeBackend(succeeded, 0);
    const estimate = await callTool(
      falEnv("budget"),
      "multix_run",
      { ...kling, estimate: true },
      { jobs: jobsContext(backend) },
    );
    expect(estimate.structuredContent.estimate).toMatchObject({
      status: "estimated",
      high_usd: 0.33,
      upper_bound: "proven",
    });
    const over = await callTool(
      falEnv("budget"),
      "multix_run",
      { ...kling, max_cost_usd: 0.2 },
      { jobs: jobsContext(backend) },
    );
    expect(over.content[0].text).toMatch(/exceeds max_cost_usd/);
    expect(backend.specs.size).toBe(0);
    const draft = await callTool(
      falEnv("budget"),
      "multix_run",
      {
        command: "fal run",
        args: ["kling/v4.5-preview/draft-to-video"],
        options: { input: '{"draft_id":"d1"}' },
        max_cost_usd: 5,
      },
      { jobs: jobsContext(backend) },
    );
    expect(draft.content[0].text).toMatch(/is unknown \(unknown_duration/);
    expect(backend.specs.size).toBe(0);
    const ran = await callTool(
      falEnv("budget"),
      "multix_run",
      { ...kling, max_cost_usd: 0.33, wait_seconds: 10 },
      { jobs: jobsContext(backend) },
    );
    expect(ran.isError).toBeUndefined();
    expect(backend.specs.size).toBe(1);
  });

  it("checks ordered Kling references before starting a job, even without a cap", async () => {
    const backend = new FakeBackend(succeeded, 0);
    const input = {
      prompt: "@Image2 follows @image_1",
      image_urls: ["https://example.invalid/b.png", "https://example.invalid/a.png"],
      resolution: "480p",
    };
    const submit = (data: object, fields: object = {}) =>
      callTool(
        falEnv("allow"),
        "multix_run",
        {
          command: "fal run",
          args: ["kling/v4.5-preview/reference-to-video"],
          options: { input: JSON.stringify(data) },
          ...fields,
        },
        { jobs: jobsContext(backend) },
      );
    const quote = await submit(input, { estimate: true, max_cost_usd: 0.66 });
    expect(quote.structuredContent).toMatchObject({
      estimate: { high_usd: 0.66 },
      budget: { ok: true },
    });
    expect((await submit(input, { max_cost_usd: 0.65 })).isError).toBe(true);
    expect((await submit({ ...input, duration: null }, { max_cost_usd: 10 })).isError).toBe(true);
    expect((await submit({ ...input, prompt: "@Image3" })).content[0].text).toMatch(/out of range/);
    expect(backend.specs.size).toBe(0);
    await submit(input, { max_cost_usd: 0.66 });
    expect([...backend.specs.values()][0]?.argv).toContain(`--input=${JSON.stringify(input)}`);
  });

  it("prices Meshy 7.5 by configuration and tells the three budget refusals apart", async () => {
    const input = {
      should_remesh: true,
      topology: "quad",
      target_polycount: 50000,
      should_texture: true,
      texture_resolution: "4k",
      enable_pbr: true,
      enable_rigging: true,
    };
    const run = (body: Record<string, unknown>) => ({
      command: "fal run",
      args: ["meshy/v7.5/image-to-3d"],
      options: { input: JSON.stringify({ image_url: "https://cdn.example.com/a.png", ...body }) },
    });
    const preset = {
      command: "fal 3d",
      options: { model: "meshy/v7.5/image-to-3d", input: JSON.stringify(input) },
      inputs: { ref: "https://cdn.example.com/a.png" },
    };
    const backend = new FakeBackend(succeeded, 0);
    const call = (request: Record<string, unknown>) =>
      callTool(falEnv("budget"), "multix_run", request, { jobs: jobsContext(backend) });

    // The same price as the CLI's own estimate.
    const { estimateCommand } = await import("../../src/budget/command-cost.js");
    const local = estimateCommand("fal run", run(input).options, {
      model: "meshy/v7.5/image-to-3d",
    });
    expect(local.high_usd).toBe(1.4);
    for (const request of [run(input), preset]) {
      const priced = await call({ ...request, estimate: true });
      expect(priced.structuredContent.estimate).toMatchObject({
        high_usd: local.high_usd,
        low_usd: local.low_usd,
        assumptions: local.assumptions,
        upper_bound: "proven",
      });

      const missing = (await call(request)).structuredContent.error;
      expect(missing.code).toBe("BUDGET_REQUIRED");
      expect(missing.message).toContain("Pass max_cost_usd (USD, next to command)");
      expect(missing.hint).toContain("not in options");
      const over = (await call({ ...request, max_cost_usd: 1.39 })).structuredContent.error;
      expect(over.code).toBe("BUDGET_EXCEEDED");
      expect(over.message).toContain("up to $1.4000 exceeds max_cost_usd $1.3900");
      expect(over.hint).toContain("max_cost_usd");
    }
    const unpriced = (await call({ ...run({ ...input, hd_mode: true }), max_cost_usd: 5 }))
      .structuredContent.error;
    expect(unpriced.code).toBe("BUDGET_UNPROVEN");
    expect(unpriced.message).toContain("does not list hd_mode");
    const misplaced = await call({
      ...run(input),
      options: { ...run(input).options, max_cost_usd: 2 },
    });
    expect(misplaced.content[0].text).toContain("next to command, not in options");
    expect(backend.specs.size).toBe(0);

    for (const request of [run(input), preset]) {
      const ran = await call({ ...request, max_cost_usd: 1.4, wait_seconds: 10 });
      expect(ran.isError).toBeUndefined();
    }
    expect(backend.specs.size).toBe(2);
  });

  it("multix_catalog shows Kling 4.5 Preview ids as verified previews", async () => {
    const jobs = jobsContext(new FakeBackend(succeeded));
    for (const [group, model] of [
      ["fal", "kling/v4.5-preview/image-to-video"],
      ["fal", "kling/v4.5-preview/reference-to-video"],
      ["atlas", "kwaivgi/kling-v4.5-preview/draft-complete"],
    ]) {
      const view = (await callTool(env, "multix_catalog", { group, model }, { jobs }))
        .structuredContent;
      expect(view.verified, model).toMatchObject({
        provider: group,
        model,
        preview: true,
        command: `${group} run`,
        source: { verified_at: group === "fal" ? "2026-12-27" : "2026-12-16" },
      });
    }
  });

  it("leaves capped commands alone and states the mode in the tool description", async () => {
    const backend = new FakeBackend(succeeded, 0);
    const ran = await callTool(
      env,
      "multix_run",
      { command: "gemini generate", options: { prompt: "a cat" }, wait_seconds: 10 },
      { jobs: jobsContext(backend) },
    );
    expect(ran.isError).toBeUndefined();
    expect(backend.specs.size).toBe(1);

    const list = await rpc(
      env,
      "tools/list",
      {},
      { jobs: jobsContext(new FakeBackend(succeeded)) },
    );
    const tool = list.result.tools.find((t: { name: string }) => t.name === "multix_run");
    expect(tool.description).toContain(
      "need max_cost_usd and start only when their price is known",
    );
  });
});

describe("model presets over MCP", () => {
  it("quotes OpenRouter guidance using the preset model and server duration together", async () => {
    const presets = new PresetStore(fakeKv(), "gh-1");
    await presets.save("film", {
      models: { "image-to-video": "openrouter:meta/muse-video-2" },
      default: true,
    });
    const backend = new FakeBackend(succeeded);
    const result = await callTool(
      env,
      "multix_run",
      {
        command: "openrouter image-to-video",
        options: { prompt: "waves", resolution: "720p" },
        inputs: { "ref-image": ["https://cdn.example.com/wave.jpg"] },
        estimate: true,
        max_cost_usd: 0.4,
      },
      { jobs: jobsContext(backend), presets },
    );
    expect(result.structuredContent).toMatchObject({
      preset: { name: "film", model: "openrouter:meta/muse-video-2" },
      estimate: { high_usd: 0.4, units: { output_video_seconds: { high: 5 } } },
      budget: { ok: true },
    });
    expect(backend.specs.size).toBe(0);
  });

  it("saves presets with multix_presets and multix_run takes the default preset's model", async () => {
    const presets = new PresetStore(fakeKv(), "gh-1");
    const backend = new FakeBackend(succeeded, 0);
    const jobs = jobsContext(backend);
    const call = (name: string, args: Record<string, unknown>) =>
      callTool(env, name, args, { jobs, presets });

    const saved = await call("multix_presets", {
      action: "save",
      name: "fast",
      models: { image: "gemini:gemini-2.5-flash-image", speech: "openai:tts-1" },
      default: true,
    });
    expect(saved.structuredContent).toMatchObject({ created: true, default: "fast" });
    const bad = await call("multix_presets", {
      action: "save",
      name: "bad",
      models: { image: "flux" },
    });
    expect(bad.isError).toBe(true);
    expect(bad.structuredContent.error.code).toBe("INVALID_INPUT");
    expect((await call("multix_presets", { action: "get", name: "nope" })).isError).toBe(true);
    const listed = await call("multix_presets", { action: "list" });
    expect(listed.structuredContent.presets).toHaveLength(1);

    const ran = await call("multix_run", {
      command: "gemini generate",
      options: { prompt: "a cat" },
    });
    expect(ran.structuredContent.preset).toEqual({
      name: "fast",
      task: "image",
      model: "gemini:gemini-2.5-flash-image",
    });
    const [spec] = [...backend.specs.values()];
    expect(spec?.argv).toContain("--model=gemini-2.5-flash-image");

    const estimate = await call("multix_run", {
      command: "gemini generate",
      options: { prompt: "a cat" },
      estimate: true,
    });
    expect(estimate.structuredContent).toMatchObject({
      estimate_only: true,
      estimate: { model: "gemini-2.5-flash-image" },
      preset: { name: "fast" },
    });

    // speech generate gets --provider from the preset too (the job then gets only that provider's key).
    const speech = await call("multix_run", {
      command: "speech generate",
      options: { text: "hi", voice: "alloy" },
      estimate: true,
    });
    expect(speech.structuredContent.preset).toMatchObject({ model: "openai:tts-1" });

    expect(
      (await call("multix_presets", { action: "set_default", default_name: null }))
        .structuredContent.default,
    ).toBeNull();
    const plain = await call("multix_run", {
      command: "gemini generate",
      options: { prompt: "a cat" },
      estimate: true,
    });
    expect(plain.structuredContent.preset).toBeUndefined();
    const typo = await call("multix_run", {
      command: "gemini generate",
      options: { prompt: "a cat" },
      preset: "typo",
      estimate: true,
    });
    expect(typo.isError).toBe(true);
    expect(
      (await call("multix_presets", { action: "delete", name: "fast" })).structuredContent.deleted,
    ).toBe("fast");
  });

  it("tells image-to-video from text-to-video by the run's inputs, and matches --provider", async () => {
    const presets = new PresetStore(fakeKv(), "gh-1");
    await presets.save("v", {
      models: {
        video: "fal:fal-ai/t2v-model",
        "image-to-video": "fal:fal-ai/i2v-model",
        speech: ["openai:tts-1", "elevenlabs:eleven_v3"],
      },
      default: true,
    });
    const at = (request: Parameters<typeof withPresetModel>[0]) =>
      withPresetModel(request, presets).then((r) => r.request.options);
    expect(await at({ command: "fal video", args: ["waves"] })).toMatchObject({
      model: "fal-ai/t2v-model",
    });
    expect(
      await at({
        command: "fal video",
        args: ["waves"],
        inputs: { "image-url": "https://example.com/a.png" },
      }),
    ).toMatchObject({ model: "fal-ai/i2v-model" });
    expect(
      await at({ command: "speech generate", options: { provider: "elevenlabs", text: "hi" } }),
    ).toEqual({ provider: "elevenlabs", text: "hi", model: "eleven_v3" });
  });
});
