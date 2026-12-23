/**
 * Workflow authorizations and runs of one account, kept in that account's
 * AccountSkills Durable Object next to its skills registry.
 *
 *   wfauth:<ownerId>:<name>  the account allowed running this skill's workflow
 *   wfrun:<runId>            one run; run ids sort by start time
 *   wfruns                   index of the runs, oldest first (listing and limits
 *                            read it instead of every full run)
 *
 * A run is saved with a version check, so two requests that read the same run
 * cannot both start its next step (see WorkflowManager).
 */

import type { CostPolicy } from "../../../src/budget/command-cost.js";
import type { MediaKind } from "../../../src/media-library/media-input-kinds.js";
import type { RouteAttempt } from "../../../src/routing/route-gate.js";
import { sha256Hex } from "../library/storage-binding.js";
import type { RegistryStorage } from "./skill-registry.js";
import { type GraphNode, expandGraph } from "./workflow-graph.js";
import type { InputValue, WorkflowManifest } from "./workflow-manifest.js";

/** Runs that have not finished, per account. */
export const MAX_ACTIVE_RUNS = 5;
/** Runs kept per account; the oldest finished ones are dropped first. */
export const MAX_STORED_RUNS = 50;
export const MAX_AUTHORIZATIONS = 200;
/**
 * A running run that no request has updated for this long expires: it fails
 * and frees its active-run slot (WorkflowManager.expireIdleRuns). A run moves
 * only when it is read, and one job is capped at 30 minutes, so a run this
 * idle has been abandoned.
 */
export const RUN_IDLE_EXPIRY_MS = 24 * 60 * 60 * 1000;

export interface WorkflowAuthorization {
  /** Random id: a run keeps it, so a revoked and re-granted authorization does not revive old runs. */
  id: string;
  /** The skill URI it was given for (private or team form). */
  uri: string;
  ownerId: string;
  name: string;
  skillId: string;
  revision: number;
  /** Digest of the manifest file in that revision. */
  digest: string;
  /** Most a whole run may cost, by the price estimates; absent: the server caps only. */
  maxCostUsd?: number;
  costPolicy: CostPolicy;
  grantedAt: number;
}

export type RunStatus = "running" | "succeeded" | "failed" | "canceled";
export type StepStatus =
  | "pending"
  | "starting"
  | "running"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "canceled"
  /** Graphs only: not started, because a step it waits for did not succeed or the run stopped. */
  | "skipped";

export interface StepOutput {
  name: string;
  url: string | null;
  bytes: number;
}

/** What a stored output is, as the job reported it. */
export interface StepFile {
  name: string;
  bytes: number;
  kind: MediaKind;
  sha256: string | null;
}

/** Whether a finished step cost money: `unknown` when the provider may have charged it. */
export type StepCharge = "none" | "charged" | "unknown";

/** Held while one request starts a job; `jobId` is chosen before the job starts. */
export interface StepLease {
  id: string;
  until: number;
  jobId: string;
  estimateUsd: number | null;
}

export interface StepState {
  id: string;
  command: string;
  status: StepStatus;
  jobId?: string;
  outputs?: StepOutput[];
  /** High end of the step's price estimate, counted against maxCostUsd. */
  estimateUsd?: number | null;
  error?: string;
  note?: string;
  /** The rest is kept for the steps of a graph. */
  lease?: StepLease;
  /** 1, and one more for every new job of the step (another route, or a job the server refused). */
  attempt?: number;
  /** High end of its price when the run was planned. */
  plannedUsd?: number | null;
  provider?: string;
  model?: string | null;
  /** Hash of what the step was asked for, links without their query. */
  requestSha256?: string;
  files?: StepFile[];
  charge?: StepCharge;
  actualUsd?: number | null;
  /** End of the lease of a start that had no answer when the run was stopped: `jobId` may name a job that never was. */
  unansweredAt?: number;
  /** Ids the provider gave the job. */
  receipts?: string[];
  /** Finished tries of a step that chooses among routes. */
  routes?: RouteAttempt[];
  /** The earlier run whose result was used instead of a new job. */
  reusedFrom?: string;
  /** The library's id of that decision. */
  reuseId?: string;
  finishedAt?: number;
}

export interface WorkflowRun {
  id: string;
  /** The account running it (the store's own account). */
  userId: string;
  ownerId: string;
  name: string;
  uri: string;
  skillId: string;
  revision: number;
  digest: string;
  authorizationId: string;
  maxCostUsd?: number;
  costPolicy: CostPolicy;
  manifest: WorkflowManifest;
  inputs: Record<string, InputValue>;
  /** Library files the run reads: the reference given, and the version it named when the run started. */
  media?: Record<string, string>;
  status: RunStatus;
  /** Index of the step that runs next or now. */
  step: number;
  steps: StepState[];
  spentUsd: number;
  error?: string;
  /**
   * Held while one request starts the current step's job. `jobId` is chosen
   * before the job starts, so a reader that finds the lease expired can adopt
   * a job that started but was never recorded instead of starting another.
   */
  lease?: StepLease;
  /**
   * Graphs (manifest version 2): every step as it runs; `steps` has the same
   * order. Laid out from the manifest when a run is read, never stored: the
   * copies of a matrix would repeat its texts beyond the size of one value.
   */
  graph?: GraphNode[];
  /**
   * Whether the price of the whole graph is held in the account's budgets.
   * No step starts before that is settled.
   */
  hold?: "pending" | "held" | "released";
  /** Why no further step may start, whatever `on_failure` says. */
  halted?: string;
  /** Use the result of an equal earlier run where there is one. */
  reuse?: boolean;
  /** Hash of the start request, to tell a repeat from another request with the same key. */
  request?: string;
  /** Content hashes of the pinned library files. */
  mediaSha256?: Record<string, string | null>;
  version: number;
  createdAt: number;
  updatedAt: number;
}

/** What listing and the run limits need of a run. */
export interface WorkflowRunSummary {
  id: string;
  status: RunStatus;
  uri: string;
  currentStep: string | null;
  createdAt: number;
  /** Last save of the run; absent in index entries written before it was kept. */
  updatedAt?: number;
}

export function summarize(run: WorkflowRun): WorkflowRunSummary {
  return {
    id: run.id,
    status: run.status,
    uri: run.uri,
    currentStep: run.status === "running" ? (currentStep(run)?.id ?? null) : null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

/** The step that runs or runs next; of a graph the first one in flight. */
export function currentStep(run: WorkflowRun): StepState | undefined {
  return run.graph ? run.steps.find(inFlight) : run.steps[run.step];
}

export const inFlight = (step: StepState): boolean =>
  step.status === "starting" || step.status === "running";

/** Jobs of the run that may be running, started or just being started. */
export function jobsInFlight(run: WorkflowRun): string[] {
  const steps = run.graph ? run.steps.filter(inFlight) : [run.steps[run.step]];
  return steps.flatMap((s) => s?.jobId ?? s?.lease?.jobId ?? run.lease?.jobId ?? []);
}

const INDEX_KEY = "wfruns";

export const authKey = (ownerId: string, name: string) => `wfauth:${ownerId}:${name}`;
const runKey = (runId: string) => `wfrun:${runId}`;
export const RUN_ID_RE = /^wfr_[0-9a-z]{9}_[0-9a-f]{16}$/;

export function newRunId(now: number): string {
  const random = crypto.getRandomValues(new Uint8Array(8));
  const hex = [...random].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `wfr_${now.toString(36).padStart(9, "0")}_${hex}`;
}

/** The same run id for the same key, so a repeated start finds the run it started. */
export async function keyedRunId(accountId: string, key: string): Promise<string> {
  const hash = await sha256Hex(JSON.stringify(["run", accountId, key]));
  return `wfr_${hash.slice(0, 9)}_${hash.slice(9, 25)}`;
}

/** The id of a step's job: starting it again can only find the same job. */
export async function stepJobId(runId: string, stepId: string, attempt: number): Promise<string> {
  const h = await sha256Hex(JSON.stringify(["step", runId, stepId, attempt]));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The run as it is stored: without what its manifest gives again. */
const stored = (run: WorkflowRun): WorkflowRun => ({ ...run, graph: undefined });

const withGraph = (run: WorkflowRun): WorkflowRun =>
  run.manifest.version === 2 ? { ...run, graph: expandGraph(run.manifest) } : run;

export const isFinished = (run: WorkflowRun) => run.status !== "running";

export class WorkflowStore {
  constructor(private readonly storage: RegistryStorage) {}

  async authorization(ownerId: string, name: string): Promise<WorkflowAuthorization | null> {
    return (await this.storage.get<WorkflowAuthorization>(authKey(ownerId, name))) ?? null;
  }

  async authorizations(): Promise<WorkflowAuthorization[]> {
    const rows = await this.storage.list<WorkflowAuthorization>({
      prefix: "wfauth:",
      limit: MAX_AUTHORIZATIONS,
    });
    return [...rows.values()];
  }

  /** Store or replace the authorization for one skill; false when the account holds too many. */
  async putAuthorization(auth: WorkflowAuthorization): Promise<boolean> {
    const key = authKey(auth.ownerId, auth.name);
    if (!(await this.storage.get(key))) {
      const rows = await this.storage.list({ prefix: "wfauth:", limit: MAX_AUTHORIZATIONS });
      if (rows.size >= MAX_AUTHORIZATIONS) return false;
    }
    await this.storage.put({ [key]: auth });
    return true;
  }

  async deleteAuthorization(ownerId: string, name: string): Promise<boolean> {
    return (await this.storage.delete([authKey(ownerId, name)])) > 0;
  }

  async run(runId: string): Promise<WorkflowRun | null> {
    if (!RUN_ID_RE.test(runId)) return null;
    const run = await this.storage.get<WorkflowRun>(runKey(runId));
    return run ? withGraph(run) : null;
  }

  private async index(): Promise<WorkflowRunSummary[]> {
    return (await this.storage.get<WorkflowRunSummary[]>(INDEX_KEY)) ?? [];
  }

  /** Newest first. */
  async runs(): Promise<WorkflowRunSummary[]> {
    return (await this.index()).reverse();
  }

  /**
   * Store a new run, or keep the one that has its id already. Refused (false)
   * while MAX_ACTIVE_RUNS runs are active; beyond MAX_STORED_RUNS the oldest finished runs are dropped.
   */
  async createRun(run: WorkflowRun): Promise<boolean> {
    if (await this.storage.get(runKey(run.id))) return true;
    const index = await this.index();
    if (index.filter((r) => r.status === "running").length >= MAX_ACTIVE_RUNS) return false;
    const excess = Math.max(0, index.length + 1 - MAX_STORED_RUNS);
    const drop = new Set(
      index
        .filter((r) => r.status !== "running")
        .slice(0, excess)
        .map((r) => r.id),
    );
    if (drop.size > 0) await this.storage.delete([...drop].map(runKey));
    const kept = index.filter((r) => !drop.has(r.id));
    await this.storage.put({
      [runKey(run.id)]: stored({ ...run, version: 1 }),
      [INDEX_KEY]: [...kept, summarize(run)],
    });
    return true;
  }

  /**
   * Save `run` if the stored run still has `run.version`; the saved run has
   * the next version. Null when another request saved it first.
   */
  async saveRun(run: WorkflowRun): Promise<WorkflowRun | null> {
    const current = await this.storage.get<WorkflowRun>(runKey(run.id));
    if (!current || current.version !== run.version) return null;
    const next = { ...run, version: run.version + 1 };
    const index = (await this.index()).map((r) => (r.id === run.id ? summarize(next) : r));
    await this.storage.put({ [runKey(run.id)]: stored(next), [INDEX_KEY]: index });
    return next;
  }
}
