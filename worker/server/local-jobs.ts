/**
 * Job execution in the standalone server: the local child-process executor
 * (container/local-executor.mjs) behind the same bindings the Worker uses on
 * Cloudflare, so `multix_run`, the job REST endpoints, quota checks and spend
 * caps run their unchanged code paths.
 *
 *  - MULTIX_JOBS: `getByName(jobId)` answers startJob / jobStatus / cancelJob
 *    from the executor (the Durable Object RPC surface, JobContainerStub).
 *  - MULTIX_JOB_QUOTA: the real AccountJobQuota Durable Object on SQLite,
 *    plus `heldJobIds` / `clearSlots`, used only at start-up and in tests.
 *
 * When a job has ended and its CLI process has exited (`onFinal`, once per
 * job; a canceled job keeps its slots until its CLI is gone) its account and
 * server slots are given back, its lifecycle events are published to the
 * owner's AccountEvents object and its completion consumers (the usage
 * ledger, src/jobs/job-completion.ts) get their records. A failure there is
 * logged (identifiers only) and never crashes the server: the executor calls
 * the hook again later, and every receiver ignores a repeat. At start-up the executor records jobs left running by the previous
 * process as interrupted, never running them again, then every job slot
 * left behind (account and server-wide) is cleared, because no job of this
 * executor is running yet.
 *
 * Provider keys reach the CLI only through the in-memory job spec: the
 * executor never writes a spec. Input downloads use job-network.mjs (public
 * addresses only, checked at connect time); output uploads use the global
 * fetch, which the server's public-fetch guard covers.
 */

import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { runJob } from "../container/job-runner.mjs";
import {
  createKubernetesJobRunner,
  inClusterKubernetesApi,
  kubernetesSettingsFromEnv,
} from "../container/k8s-job-runner.mjs";
import { createLocalExecutor } from "../container/local-executor.mjs";
import type { WorkerEnv } from "../src/config.js";
import type { MultixEvent } from "../src/events/event-catalog.js";
import { jobEvents } from "../src/events/job-events.js";
import {
  AccountJobQuota,
  type AccountJobQuotaStub,
  type JobSlots,
  SLOTS_KEY,
  durableJobQuota,
} from "../src/jobs/account-job-quota.js";
import { completionRecords, deliverCompletion } from "../src/jobs/job-completion.js";
import type { JobSpec, JobView } from "../src/jobs/job-protocol.js";
import type { JobContainerStub, JobNamespace } from "../src/jobs/job-store.js";
import { logEvent } from "../src/redaction.js";

/** The real slot object plus two calls used only while the server starts and in tests. */
export class LocalAccountJobQuota extends AccountJobQuota {
  /** Job ids holding a slot here, expired leases included. */
  async heldJobIds(): Promise<string[]> {
    return Object.keys((await this.ctx.storage.get<JobSlots>(SLOTS_KEY)) ?? {});
  }

  /** Give back every slot; how many were held. */
  async clearSlots(): Promise<number> {
    const held = await this.heldJobIds();
    if (held.length > 0) await this.ctx.storage.delete(SLOTS_KEY);
    return held.length;
  }
}

export interface LocalQuotaStub extends AccountJobQuotaStub {
  heldJobIds(): Promise<string[]>;
  clearSlots(): Promise<number>;
}

interface JobOwner {
  userId: string;
  command: string;
}

/** Receivers that already have a job's final view, stored with the job record. */
interface FinalAcks {
  has(receiver: string): boolean;
  add(receiver: string): Promise<void>;
}

/** `egressEnv` routes the CLI through the executor's public-only egress proxy; pass it on unchanged. */
type RunJob = (
  spec: JobSpec,
  options: { signal: AbortSignal; egressEnv: Record<string, string> },
) => Promise<unknown>;

/** What the server uses of container/local-executor.mjs. */
interface LocalExecutor {
  maxConcurrent: number;
  activeJobs(): number;
  accepting(): boolean;
  start(jobId: string, spec: JobSpec, userId: string, command?: string): Promise<JobView>;
  status(jobId: string): Promise<JobView | null>;
  ownerOf(jobId: string): Promise<JobOwner | null>;
  cancel(jobId: string): Promise<JobView | null>;
  close(): Promise<void>;
}

export interface LocalJobsOptions {
  /** Job records and the executor lock (`<MULTIX_DATA_DIR>/jobs`), mode 0700. */
  stateDir: string;
  /** MULTIX_LOCAL_MAX_CONCURRENT_JOBS. */
  maxConcurrent: number;
  /** The multix CLI: a name looked up on PATH or an absolute path. */
  cliBin?: string;
  /** How long close() waits for running CLI processes to exit. */
  closeTimeoutMs?: number;
  /** Injected in tests instead of job-runner.mjs `runJob`; also the Kubernetes runner. */
  runJob?: RunJob;
  /**
   * Replaces the loopback egress proxy. The Kubernetes runner passes one that
   * starts nothing: its job pods are confined by a NetworkPolicy instead.
   */
  startEgressProxy?: () => Promise<{ env: Record<string, string>; close(): Promise<void> }>;
  /** Run after the executor holds its state directory, before any job starts. */
  prepare?: () => Promise<unknown>;
}

export interface LocalJobs {
  readonly maxConcurrent: number;
  /** Upper bound of close(): the executor's wait for CLI processes plus its own writes. */
  readonly closeBudgetMs: number;
  activeJobs(): number;
  accepting(): boolean;
  /** The MULTIX_JOBS binding. */
  readonly namespace: JobNamespace;
  /**
   * Stop accepting jobs, record running ones as interrupted, stop their CLI
   * processes and wait for their final hooks (slot release, events). Every
   * call returns the same promise.
   */
  close(): Promise<void>;
}

/** The executor's default wait for CLI processes at close. */
const EXECUTOR_CLOSE_TIMEOUT_MS = 10_000;
/** Time close() needs on top of that wait: final writes (with retries) and hooks. */
const CLOSE_MARGIN_MS = 5_000;

/** Start-up reads of the job slot objects the server keeps. */
export interface LocalJobsDeps {
  /** Names of every stored MULTIX_JOB_QUOTA object (accounts and the server-wide one). */
  quotaObjectNames(): string[];
}

export const DEFAULT_CLI_BIN = "multix";

/** Absolute path of an executable `bin` (on PATH unless absolute); undefined when there is none. */
export async function resolveExecutable(
  bin: string,
  pathEnv: string | undefined = process.env.PATH,
): Promise<string | undefined> {
  const candidates = isAbsolute(bin)
    ? [bin]
    : bin.includes("/")
      ? []
      : (pathEnv ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((dir) => join(dir, bin));
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here; try the next PATH entry.
    }
  }
  return undefined;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

/**
 * Options that run each job as a Kubernetes Job (MULTIX_JOB_EXECUTOR=kubernetes)
 * instead of a child process; see container/k8s-job-runner.mjs. Checks the
 * job NetworkPolicy before returning, so a server without it never starts.
 */
export async function kubernetesJobOptions(
  env: NodeJS.ProcessEnv,
): Promise<Pick<LocalJobsOptions, "runJob" | "startEgressProxy" | "prepare">> {
  const settings = kubernetesSettingsFromEnv(env);
  const runner = createKubernetesJobRunner({ settings, kube: inClusterKubernetesApi(env) });
  await runner.verify();
  return {
    runJob: (spec, { signal }) => runner.runJob(spec, { signal }),
    startEgressProxy: async () => ({ env: {}, close: async () => {} }),
    prepare: async () => {
      const removed = await runner.removeLeftoverJobs();
      if (removed > 0) logEvent("info", "k8s_leftover_jobs_removed", { removed });
    },
  };
}

/** The production runner: the multix CLI at `cliBin`, behind the executor's egress proxy. */
export function cliRunner(cliBin: string): RunJob {
  return (spec, { signal, egressEnv }) => runJob(spec, { signal, egressEnv, bin: cliBin });
}

/**
 * Start the executor and bind it. `env` must already hold MULTIX_JOB_QUOTA
 * (a LocalAccountJobQuota namespace) and may hold MULTIX_EVENTS.
 */

export async function startLocalJobs(
  env: WorkerEnv,
  options: LocalJobsOptions,
  deps: LocalJobsDeps,
): Promise<LocalJobs> {
  const quotaNamespace = env.MULTIX_JOB_QUOTA;
  if (!quotaNamespace) throw new Error("MULTIX_JOB_QUOTA must be bound before jobs start");
  const quota = durableJobQuota(quotaNamespace);
  const cliBin = options.cliBin ?? DEFAULT_CLI_BIN;
  const run: RunJob = options.runJob ?? cliRunner(cliBin);
  /** Final hooks still running, awaited by close() so the database outlives them. */
  const finals = new Set<Promise<void>>();

  async function publish(owner: JobOwner, events: MultixEvent[]): Promise<void> {
    if (events.length === 0 || !env.MULTIX_EVENTS) return;
    await env.MULTIX_EVENTS.getByName(owner.userId).publish(events);
  }

  /**
   * Give the slots back, then hand the end of the job to each receiver (the
   * event hub and every completion consumer) on its own: one that fails or
   * hangs delays no other, and only those without an acknowledgement are
   * tried again.
   */
  async function finalHook(
    jobId: string,
    view: JobView,
    owner: JobOwner,
    acks: FinalAcks,
  ): Promise<void> {
    try {
      await quota.release(owner.userId, jobId);
    } catch (error) {
      // The slot lease frees it later.
      logEvent("warn", "job_slot_release_failed", { job: jobId, error: errorName(error) });
    }
    const receivers = new Map<string, () => Promise<void>>([
      ["events", () => publish(owner, jobEvents({ jobId, command: owner.command }, view))],
    ]);
    for (const [name, record] of completionRecords(env, { jobId, ...owner, view })) {
      receivers.set(`completion:${name}`, () => deliverCompletion(env, name, record));
    }
    const results = await Promise.all(
      [...receivers].map(async ([receiver, deliver]) => {
        if (acks.has(receiver)) return true;
        try {
          await deliver();
          await acks.add(receiver);
          return true;
        } catch (error) {
          logEvent("warn", "job_final_delivery_failed", {
            receiver,
            job: jobId,
            error: errorName(error),
          });
          return false;
        }
      }),
    );
    // The executor keeps the job marked and calls again.
    if (results.includes(false)) throw new Error("final hook incomplete");
  }

  const executor = (await createLocalExecutor({
    stateDir: options.stateDir,
    maxConcurrent: options.maxConcurrent,
    closeTimeoutMs: options.closeTimeoutMs,
    runJob: run as never,
    startEgressProxy: options.startEgressProxy,
    prepare: options.prepare,
    onFinal: (jobId: string, view: object, owner: JobOwner, acks: FinalAcks) => {
      const done = finalHook(jobId, view as JobView, owner, acks);
      finals.add(done);
      done.finally(() => finals.delete(done)).catch(() => undefined);
      return done;
    },
  })) as unknown as LocalExecutor;

  // Nothing of this executor runs yet and the listener is not open, so every
  // slot still held (account or server-wide) belongs to a job of an earlier
  // process: interrupted, never recorded (stopped between taking its slots and
  // writing its record) or ended without its release. Give them all back.
  try {
    let released = 0;
    for (const name of deps.quotaObjectNames()) {
      released += await (quotaNamespace.getByName(name) as LocalQuotaStub).clearSlots();
    }
    if (released > 0) logEvent("info", "job_slots_reconciled", { released });
  } catch (error) {
    logEvent("warn", "job_slots_reconcile_failed", { error: errorName(error) });
  }

  const stub = (jobId: string): JobContainerStub => ({
    startJob: (spec, userId, command) => executor.start(jobId, spec, userId, command ?? ""),
    jobStatus: () => executor.status(jobId),
    cancelJob: () => executor.cancel(jobId),
  });

  let closing: Promise<void> | undefined;
  async function shutdown(): Promise<void> {
    await executor.close();
    // onFinal is called on a later microtask than the CLI's exit.
    await new Promise((resolve) => setImmediate(resolve));
    await Promise.allSettled([...finals]);
  }

  return {
    maxConcurrent: executor.maxConcurrent,
    closeBudgetMs: (options.closeTimeoutMs ?? EXECUTOR_CLOSE_TIMEOUT_MS) + CLOSE_MARGIN_MS,
    activeJobs: () => executor.activeJobs(),
    accepting: () => executor.accepting(),
    namespace: { getByName: stub },
    close() {
      closing ??= shutdown();
      return closing;
    },
  };
}
