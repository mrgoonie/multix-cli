/**
 * Workflow graphs through the real manager, job runner and usage ledger, over
 * a job backend that a test drives: a job runs until the test ends it, and is
 * started once per id, as by the Durable Object of a job.
 */

import { limitsFrom } from "../src/config.js";
import type { Env } from "../src/config.js";
import { DEFAULT_JOB_CAPS, type JobQuota } from "../src/jobs/account-job-quota.js";
import type { JobRunSummary, JobSpec, JobView } from "../src/jobs/job-protocol.js";
import type { JobToolsContext } from "../src/jobs/job-runner.js";
import { type JobBackend, JobStore } from "../src/jobs/job-store.js";
import { WorkflowManager } from "../src/skills/workflow-manager.js";
import { WORKFLOW_FILE } from "../src/skills/workflow-manifest.js";
import { settleInputFor } from "../src/usage/usage-completion.js";
import type { SettleInput } from "../src/usage/usage-types.js";
import { memoryClaims } from "./fake-claims.js";
import { fakeKv } from "./fake-kv.js";
import { fullEnv } from "./helpers.js";
import { OWNER, fakeRegistries, skillFiles } from "./skills-helpers.js";
import { memoryUsageNamespace } from "./usage-sql.js";

export const T0 = Date.UTC(2026, 11, 23, 12);
export const URI = "skill://private/studio/SKILL.md";
export const KEYS = {
  GEMINI_API_KEY: "AIza-gemini-secret-value-1234",
  OPENROUTER_API_KEY: "openrouter-secret-value-1234",
  ELEVENLABS_API_KEY: "eleven-secret-value-1234",
  FAL_KEY: "fal-secret-value-123456789",
  WAVESPEED_API_KEY: "wave-secret-value-123456789",
};
/** High ends of the prices of the steps below. */
export const PRICE = { still: 0.3402, clip: 0.4, music: 0.075 };

/** Image to video to edit for two aspect ratios, and music that waits for nothing. */
export const FILM = {
  version: 2,
  description: "A short film in two formats",
  inputs: { subject: { type: "string", required: true, max_length: 200 } },
  matrix: { ratio: ["16:9", "9:16"] },
  concurrency: 3,
  steps: [
    {
      id: "edit",
      command: "media optimize",
      matrix: ["ratio"],
      options: { output: "cut.mp4" },
      inputs: { input: "{{steps.clip.video[0]}}" },
    },
    {
      id: "clip",
      command: "openrouter image-to-video",
      matrix: ["ratio"],
      options: { model: "meta/muse-video-2", prompt: "waves", resolution: "720p" },
      inputs: { "ref-image": "{{steps.still.image[0]}}" },
    },
    {
      id: "still",
      command: "gemini generate",
      matrix: ["ratio"],
      options: { prompt: "{{inputs.subject}}", "aspect-ratio": "{{matrix.ratio}}" },
    },
    { id: "music", command: "elevenlabs music", options: { prompt: "calm" } },
  ],
};
export const FILM_USD = Number((2 * PRICE.still + 2 * PRICE.clip + PRICE.music).toFixed(6));

/** One free local step after the other or side by side. */
export const local = (id: string, extra: object = {}) => ({
  id,
  command: "media inspect",
  inputs: { file: "https://media.example.com/a.png" },
  ...extra,
});

const EXTENSIONS: Record<string, string> = {
  "gemini generate": "png",
  "openrouter image-to-video": "mp4",
  "elevenlabs music": "mp3",
};

type Ending = Partial<JobRunSummary> & {
  status?: JobView["status"];
  error?: string;
  /** Files it made; one of the command's kind by default. */
  files?: string[];
  stderr?: string;
};

export class DrivenBackend implements JobBackend {
  readonly specs = new Map<string, JobSpec>();
  readonly commands = new Map<string, string>();
  /** Every id a job was really started under, once each. */
  readonly submitted: string[] = [];
  readonly canceled: string[] = [];
  private readonly views = new Map<string, JobView>();
  peak = 0;
  /** What happens to the next start: `lost` before it, `unanswered` after it, or no free container. */
  next: ("lost" | "unanswered" | "full")[] = [];

  constructor(private readonly settle: (input: SettleInput) => void) {}

  async start(jobId: string, spec: JobSpec, _user: string, command: string): Promise<JobView> {
    const how = this.next.shift();
    if (how === "lost") throw new Error("connection lost");
    const known = this.views.get(jobId);
    if (known) return known;
    this.commands.set(jobId, command);
    if (how === "full") {
      const error = "server at capacity: every job container is in use; retry in a few minutes";
      const view: JobView = { status: "failed", createdAt: T0, finishedAt: T0, error };
      this.views.set(jobId, view);
      return view;
    }
    this.specs.set(jobId, spec);
    this.submitted.push(jobId);
    const view: JobView = { status: "running", createdAt: T0 };
    this.views.set(jobId, view);
    this.peak = Math.max(this.peak, this.running().length);
    if (how === "unanswered") throw new Error("answer lost");
    return view;
  }

  async status(jobId: string): Promise<JobView | null> {
    return this.views.get(jobId) ?? null;
  }

  async cancel(jobId: string): Promise<JobView | null> {
    if (!this.views.has(jobId)) return null;
    this.canceled.push(jobId);
    this.end(jobId, { status: "canceled", files: [] });
    return this.views.get(jobId) ?? null;
  }

  running(): string[] {
    return this.submitted.filter((id) => this.views.get(id)?.status === "running");
  }

  /** The job has ended, and its report reaches the ledger. */
  end(jobId: string, ending: Ending = {}): void {
    const command = this.commands.get(jobId) as string;
    const { status = "succeeded", error, files, stderr = "", ...run } = ending;
    const names = files ?? [`out.${EXTENSIONS[command] ?? "mp4"}`];
    const free = command.startsWith("media ");
    const outputs = names.map((name) => ({
      name,
      bytes: 7,
      url: `https://media.example.com/${jobId}/${name}?X-Amz-Signature=secret`,
    }));
    const view: JobView = {
      status,
      createdAt: T0,
      finishedAt: T0 + 9_000,
      ...(error ? { error } : {}),
      result: {
        status: status as "succeeded",
        exitCode: status === "succeeded" ? 0 : 1,
        stdout: "",
        stderrTail: stderr,
        outputs,
        files: names.map((name) => ({ name, bytes: 7, state: "stored", sha256: "e".repeat(64) })),
        run: {
          command,
          provider: command.split(" ")[0] as string,
          ok: status === "succeeded",
          exitCode: 0,
          durationMs: 9_000,
          providerIds: free ? [] : [`task-${jobId.slice(0, 8)}`],
          cost: free
            ? { operation_id: jobId, role: "none", status: "settled", actual_source: "no_request" }
            : { operation_id: jobId, role: "charge", status: "settled", actual_usd: 0.1 },
          ...run,
        } as JobRunSummary,
      },
    };
    this.views.set(jobId, view);
    const settled = settleInputFor(jobId, view);
    if (settled) this.settle(settled as SettleInput);
  }

  /** The job's record is dropped, as when the time it is kept is over. */
  forget(jobId: string): void {
    this.views.delete(jobId);
  }

  /** End every job that runs now. */
  endAll(): void {
    for (const id of this.running()) this.end(id);
  }
}

export function graphSetup(env: Partial<Env> = {}, account = OWNER) {
  let now = T0;
  const registries = fakeRegistries(() => now);
  const usage = memoryUsageNamespace(() => now);
  const ledger = usage.service(account);
  const backend = new DrivenBackend((input) => ledger.settle(input));
  const quota = {
    ...memoryClaims(),
    busy: false,
    blocking: false,
    acquire: async () => (quota.busy ? "account-busy" : "ok"),
    release: async () => undefined,
    blockingBudget: async () => quota.blocking,
  } as JobQuota & { busy: boolean; blocking: boolean };
  const jobs: JobToolsContext = {
    userId: account,
    keys: KEYS,
    store: new JobStore(fakeKv()),
    backend,
    quota,
    caps: DEFAULT_JOB_CAPS,
    r2Settings: async () => null,
    sleep: async () => undefined,
    now: () => now,
    usage: usage.namespace.getByName(account),
    source: "rest",
  };
  const limits = limitsFrom(fullEnv({ ...KEYS, ...env }));
  const manager = (jobsOver: Partial<JobToolsContext> = {}) =>
    new WorkflowManager({
      userId: account,
      registries,
      jobs: { ...jobs, ...jobsOver },
      limits,
      now: () => now,
    });
  const publish = (manifest: unknown = FILM) =>
    registries.getByName(account).publish({
      ownerId: account,
      visibility: "private",
      files: skillFiles("studio", "Film studio", { [WORKFLOW_FILE]: JSON.stringify(manifest) }),
    });
  const authorize = async (terms: object = {}) => {
    const { revision, digest } = await manager().describe(URI);
    return manager().authorize(URI, { revision, digest, ...terms });
  };
  /** Publish and authorize; `estimate` prices are accepted unless the terms say otherwise. */
  const ready = async (manifest: unknown = FILM, terms: object = {}) => {
    await publish(manifest);
    await authorize({ max_cost_usd: 5, cost_policy: "estimate", ...terms });
  };
  const blockAt = (limitUsd: number) => {
    quota.blocking = true;
    return ledger.createBudget(
      {
        name: "Cap",
        scope: "account",
        period: "month",
        limitUsd,
        mode: "block",
        unknownPrice: "block",
      },
      "t",
    );
  };
  /** What the budgets hold for jobs that wait and jobs that run. */
  const heldUsd = () => {
    const one = (sql: string) =>
      Number(ledger.ledger.sql.exec<{ x: number | null }>(sql)[0]?.x ?? 0);
    return {
      planned: one("SELECT sum(amount_usd) AS x FROM planned_jobs"),
      running: one("SELECT sum(amount_usd) AS x FROM reservations WHERE state = 'held'"),
    };
  };
  return {
    registries,
    usage,
    ledger,
    backend,
    quota,
    jobs,
    limits,
    manager,
    publish,
    authorize,
    ready,
    blockAt,
    heldUsd,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** Read the run and end its jobs until it has finished; returns the last view. */
export async function drive(w: ReturnType<typeof graphSetup>, runId: string) {
  for (let i = 0; i < 60; i++) {
    const view = await w.manager().status(runId);
    if (view.status !== "running") return view;
    w.backend.endAll();
  }
  throw new Error("the run did not finish");
}

/** Status of each step by id. */
export const states = (view: { steps: { id: string; status: string }[] }) =>
  Object.fromEntries(view.steps.map((s) => [s.id, s.status]));
