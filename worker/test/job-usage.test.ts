import { describe, expect, it } from "vitest";
import { DEFAULT_JOB_CAPS, type JobQuota } from "../src/jobs/account-job-quota.js";
import {
  type CompletionRecord,
  completionRecords,
  deliverCompletion,
  relayCompletion,
} from "../src/jobs/job-completion.js";
import type { JobSpec, JobView } from "../src/jobs/job-protocol.js";
import { SERVER_AT_CAPACITY_ERROR } from "../src/jobs/job-protocol.js";
import type { JobToolsContext } from "../src/jobs/job-runner.js";
import { type JobBackend, JobStore } from "../src/jobs/job-store.js";
import type { AccountUsageStub } from "../src/usage/account-usage.js";
import { settleInputFor } from "../src/usage/usage-completion.js";
import type { SettleInput } from "../src/usage/usage-types.js";
import { memoryClaims } from "./fake-claims.js";
import { fakeKv } from "./fake-kv.js";
import { callTool, fullEnv } from "./helpers.js";
import { memoryUsageNamespace } from "./usage-sql.js";

const env = fullEnv();
const T0 = Date.UTC(2026, 9, 26, 12);

const finished = (spec: JobSpec): JobView => ({
  status: "succeeded",
  createdAt: T0,
  runningAt: T0 + 1_000,
  finishedAt: T0 + 9_000,
  result: {
    status: "succeeded",
    exitCode: 0,
    stdout: `ran ${spec.argv?.join(" ")}`,
    stderrTail: "",
    outputs: [{ name: "cat.png", url: "https://media.example.com/cat.png", bytes: 42 }],
    timings: { inputsMs: 0, cliMs: 7_000, uploadMs: 500 },
    run: {
      command: "gemini generate",
      provider: "gemini",
      model: "gemini-3-pro-image",
      ok: true,
      exitCode: 0,
      durationMs: 6_000,
      usage: { cost_usd: 0.04 },
      http: { requests: 1, errors: 0, ms: 6_000 },
    },
  },
});

class Backend implements JobBackend {
  readonly specs = new Map<string, JobSpec>();
  constructor(private readonly start_: (spec: JobSpec) => JobView = finished) {}
  async start(jobId: string, spec: JobSpec): Promise<JobView> {
    this.specs.set(jobId, spec);
    return this.start_(spec);
  }
  async status(jobId: string): Promise<JobView | null> {
    const spec = this.specs.get(jobId);
    return spec ? this.start_(spec) : null;
  }
  async cancel(): Promise<JobView | null> {
    return null;
  }
}

const freeQuota: JobQuota = {
  ...memoryClaims(),
  acquire: async () => "ok",
  release: async () => undefined,
  blockingBudget: async () => false,
};

function setup(backend: JobBackend = new Backend(), usage?: AccountUsageStub | null) {
  const ns = memoryUsageNamespace(() => T0);
  const jobs: JobToolsContext = {
    userId: "gh-1",
    keys: { GEMINI_API_KEY: "AIza-gemini-secret-value-1234" },
    store: new JobStore(fakeKv()),
    backend,
    quota: freeQuota,
    caps: DEFAULT_JOB_CAPS,
    r2Settings: async () => null,
    sleep: async () => undefined,
    now: () => T0,
    usage: usage === null ? undefined : (usage ?? ns.namespace.getByName("gh-1")),
    source: "mcp",
    clientId: "mcp:client-1",
  };
  return { jobs, ledger: ns.service("gh-1") };
}

const run = (jobs: JobToolsContext, extra: Record<string, unknown> = {}) =>
  callTool(
    env,
    "multix_run",
    {
      command: "gemini generate",
      options: { prompt: "a cat", model: "gemini-3-pro-image" },
      wait_seconds: 5,
      ...extra,
    },
    { jobs },
  );

describe("multix_model_catalog usage view", () => {
  it("counts the account's jobs per offering", async () => {
    const { jobs, ledger } = setup();
    ledger.begin({
      jobId: "00000000-0000-4000-8000-000000000001",
      source: "mcp",
      command: "gemini generate",
      provider: "gemini",
      startedAt: T0,
      price: { free: false, expectedUsd: null, holdUsd: null, upperBound: "none" },
    });
    const view = finished({} as JobSpec);
    ledger.settle({
      jobId: "00000000-0000-4000-8000-000000000001",
      status: "succeeded",
      createdAt: T0,
      finishedAt: T0 + 9_000,
      exitCode: 0,
      outputs: [],
      run: view.result?.run,
    } as SettleInput);
    const result = await callTool(
      env,
      "multix_model_catalog",
      { view: "usage", by: "offering" },
      { jobs },
    );
    expect(result.structuredContent).toMatchObject({
      schema: "multix.catalog/v1",
      usage: [{ key: "gemini:gemini-3-pro-image", requests: 1, cost: { known_usd: 0.04 } }],
      ledger: { available: true, runs: 1 },
    });
  });
});

describe("job usage capture", () => {
  it("records a pending event before the job starts, tagged with caller and project", async () => {
    const { jobs, ledger } = setup();
    const result = await run(jobs, { project: "site-redesign" });
    expect(result.isError).toBeUndefined();
    const id = result.structuredContent.job_id;
    const detail = ledger.event(id);
    expect(detail?.event).toMatchObject({
      source: "mcp",
      clientId: "mcp:client-1",
      project: "site-redesign",
      provider: "gemini",
      command: "gemini generate",
      modelRequested: "gemini-3-pro-image",
      status: "submitted",
    });
    expect(result.structuredContent.usage).toMatchObject({
      provider: "gemini",
      model: "gemini-3-pro-image",
      cost_usd: 0.04,
    });
  });

  it("rejects an invalid project before anything starts", async () => {
    const backend = new Backend();
    const { jobs } = setup(backend, null);
    const result = await run(jobs, { project: "bad project!" });
    expect(result.isError).toBe(true);
    expect(backend.specs.size).toBe(0);
  });

  it("refuses a job a blocking budget cannot cover, and starts nothing", async () => {
    const backend = new Backend();
    const { jobs, ledger } = setup(backend);
    ledger.createBudget(
      {
        name: "Hard cap",
        scope: "account",
        period: "month",
        limitUsd: 1,
        mode: "block",
        unknownPrice: "block",
      },
      "t",
    );
    const result = await run(jobs);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/budget/i);
    expect(backend.specs.size).toBe(0);
    const events = ledger.events({ from: T0 - 1, to: T0 + 1 }, null);
    expect(events.ok && events.value.items[0]?.status).toBe("rejected");
  });

  describe("while the ledger cannot be reached", () => {
    const broken = new Proxy({} as AccountUsageStub, {
      get: () => async () => {
        throw new Error("DO unavailable");
      },
    });

    it("runs a job of an account without a blocking budget", async () => {
      const backend = new Backend();
      const { jobs } = setup(backend, broken);
      const result = await run(jobs);
      expect(result.isError).toBeUndefined();
      expect(backend.specs.size).toBe(1);
    });

    it("refuses when a blocking budget exists, or when that cannot be read", async () => {
      for (const blockingBudget of [
        async () => true,
        async () => {
          throw new Error("DO unavailable");
        },
      ]) {
        const backend = new Backend();
        const { jobs } = setup(backend, broken);
        const result = await run({ ...jobs, quota: { ...freeQuota, blockingBudget } });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/usage ledger is unavailable/);
        expect(backend.specs.size).toBe(0);
      }
    });
  });

  it("gives the hold back when a failure proves the job never started", async () => {
    const failing = async () => {
      throw new Error("storage down");
    };
    for (const broken of [
      { quota: { ...freeQuota, acquire: failing } },
      { store: { create: failing } as unknown as JobStore },
    ]) {
      const { jobs: base, ledger } = setup();
      const result = await run({ ...base, ...broken });
      expect(result.isError).toBe(true);
      const events = ledger.events({ from: T0 - 1, to: T0 + 1 }, null);
      expect(events.ok && events.value.items[0]).toMatchObject({
        status: "rejected",
        chargeState: "no_charge",
      });
    }
  });

  it("releases the event when the server is at capacity", async () => {
    const backend = new Backend(() => ({
      status: "failed",
      createdAt: T0,
      finishedAt: T0,
      error: SERVER_AT_CAPACITY_ERROR,
    }));
    const { jobs, ledger } = setup(backend);
    const result = await run(jobs);
    expect(result.isError).toBe(true);
    const events = ledger.events({ from: T0 - 1, to: T0 + 1 }, null);
    const event = events.ok ? events.value.items[0] : undefined;
    expect(event).toMatchObject({ chargeState: "no_charge" });
    // The job's own report of the refusal adds nothing.
    expect(
      settleInputFor(event?.id ?? "", {
        status: "failed",
        createdAt: T0,
        finishedAt: T0,
        error: SERVER_AT_CAPACITY_ERROR,
      }),
    ).toBeUndefined();
  });

  it("keeps the budget hold when the start had no clear answer", async () => {
    const backend = new Backend(() => {
      throw new Error("RPC lost");
    });
    const { jobs, ledger } = setup(backend);
    const result = await run(jobs);
    expect(result.isError).toBe(true);
    const events = ledger.events({ from: T0 - 1, to: T0 + 1 }, null);
    expect(events.ok && events.value.items[0]).toMatchObject({
      status: "submitted",
      chargeState: "uncertain",
      errorCode: "START_UNCERTAIN",
    });
  });

  it("runs without a ledger binding", async () => {
    const { jobs } = setup(new Backend(), null);
    const result = await run(jobs, { project: "p1" });
    expect(result.isError).toBeUndefined();
  });

  it("multix_usage returns the digest with known cost and budgets", async () => {
    const { jobs, ledger } = setup();
    const started = await run(jobs);
    const id = started.structuredContent.job_id;
    ledger.settle(settleInputFor(id, finished({ argv: [] } as unknown as JobSpec)) as SettleInput);
    const result = await callTool(
      env,
      "multix_usage",
      { from: "2026-10-01", to: "2026-10-26" },
      { jobs },
    );
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.kpis).toMatchObject({ jobs: 1 });
    expect(result.structuredContent.topProviders[0]).toMatchObject({ key: "gemini" });

    const bad = await callTool(
      env,
      "multix_usage",
      { from: "2026-10-30", to: "2026-10-01" },
      { jobs },
    );
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/from must be before to/);
  });

  it("offers multix_usage only when the ledger is bound", async () => {
    const { jobs } = setup(new Backend(), null);
    await expect(callTool(env, "multix_usage", {}, { jobs })).rejects.toThrow(/not found/);
  });
});

describe("usage outbox", () => {
  it("settleInputFor reduces a finished view to counts and timings", () => {
    expect(settleInputFor("j1", { status: "running", createdAt: T0 })).toBeUndefined();
    const input = settleInputFor("j1", finished({ argv: [] } as unknown as JobSpec));
    expect(input).toMatchObject({
      jobId: "j1",
      status: "succeeded",
      runningAt: T0 + 1_000,
      exitCode: 0,
      outputs: [{ name: "cat.png", bytes: 42, stored: true }],
      timings: { cliMs: 7_000 },
    });
    expect(JSON.stringify(input)).not.toContain("https://");
  });

  it("relays each consumer's record until it is accepted, and gives up at the limit", async () => {
    const usage = memoryUsageNamespace(() => T0);
    const env = { MULTIX_USAGE: usage.namespace };
    const view = finished({ argv: [] } as unknown as JobSpec);
    const records = completionRecords(env, {
      jobId: "j1",
      userId: "gh-1",
      command: "gemini generate",
      view,
    });
    expect([...records.keys()]).toEqual(["usage"]);
    expect(completionRecords({}, { jobId: "j1", userId: "gh-1", command: "", view }).size).toBe(0);
    const stored = new Map<string, CompletionRecord>(records);
    const scheduled: Array<[string, number]> = [];
    let fail = true;
    const port = {
      load: async (name: string) => stored.get(name),
      remove: async (name: string) => {
        stored.delete(name);
      },
      deliver: async (name: string, record: CompletionRecord) => {
        if (fail) throw new Error("DO busy");
        await deliverCompletion(env, name, record);
      },
      scheduleRelay: async (name: string, attempt: number) => {
        scheduled.push([name, attempt]);
      },
    };
    await relayCompletion(port, "usage", 1);
    expect(stored.size).toBe(1);
    expect(scheduled).toEqual([["usage", 2]]);
    await relayCompletion(port, "usage", 1_000);
    expect(scheduled).toHaveLength(1);

    // Another consumer's record is neither held up nor touched by this one's failure.
    const taken: string[] = [];
    stored.set("library", { userId: "gh-1", data: { jobId: "j1" } });
    await relayCompletion(
      { ...port, deliver: async (name: string) => void taken.push(name) },
      "library",
      1,
    );
    expect(taken).toEqual(["library"]);
    expect([...stored.keys()]).toEqual(["usage"]);

    fail = false;
    await relayCompletion(port, "usage", 2);
    expect(stored.size).toBe(0);
    expect(usage.service("gh-1").event("j1")?.event.status).toBe("succeeded");
    // A consumer this version does not know keeps its record.
    await expect(deliverCompletion(env, "gone", { userId: "gh-1", data: {} })).rejects.toThrow();
  });
});
