/**
 * Moves the run of a workflow graph (manifest version 2) forward whenever it
 * is read: collects finished jobs, settles what can no longer run, and starts
 * every step whose dependencies succeeded, up to the manifest's concurrency.
 *
 * What keeps a crash, a lost answer or two readers from paying twice:
 * - the whole graph is held in the account's budgets before its first step;
 * - a step's job id follows from the run, the step and its attempt, and is
 *   saved under a lease before the job starts. A job is started once per id,
 *   so starting it again finds the same job. A job whose record is gone is
 *   not started again when the ledger shows that it ran;
 * - every change is saved against the stored version and applied again to the
 *   newer run when another reader was first;
 * - a job that failed after it may have reached the provider is never started
 *   again; only a proven refusal lets a routed step try its next route.
 */

import { MultixError } from "../../../src/core/errors.js";
import { judgeAttempt } from "../../../src/routing/route-gate.js";
import type { RouteProvider } from "../../../src/routing/route-types.js";
import { secretValues } from "../config.js";
import {
  JOB_RETENTION_SECONDS,
  type JobView,
  SERVER_AT_CAPACITY_ERROR,
  isTerminal,
} from "../jobs/job-protocol.js";
import {
  BudgetBlockedError,
  JobCapacityError,
  JobNotFoundError,
  type JobRunner,
  LedgerUnavailableError,
  type RunMeta,
} from "../jobs/job-runner.js";
import { attemptFrom } from "../jobs/route-runner.js";
import { reuseResult } from "../jobs/submit-run.js";
import { LibraryError } from "../library/library-errors.js";
import { sanitizeText } from "../redaction.js";
import type { SkillAuthoringStub } from "./account-skills.js";
import type { GraphManifest, GraphNode } from "./workflow-graph.js";
import {
  chargeOf,
  filesOf,
  jobFacts,
  requestHash,
  usedOutputs,
  withLibraryOutputs,
} from "./workflow-outputs.js";
import { type GraphQuote, plannedJobs, quoteGraph } from "./workflow-plan.js";
import {
  LOST_JOB_ERROR,
  type PreparedStep,
  STEP_LEASE_MS,
  type WorkflowContext,
  WorkflowError,
  assertAuthorized,
  prepareStep,
  routeAttempts,
  startedBefore,
} from "./workflow-step.js";
import {
  type StepOutput,
  type StepState,
  type StepStatus,
  type WorkflowRun,
  inFlight,
  isFinished,
  stepJobId,
} from "./workflow-store.js";

/** How often a change is applied again to a run other readers keep changing. */
const MAX_SAVES = 25;

const STOPPED_NOTE = "not started: the run stopped after a failure";
const FAILED: ReadonlySet<StepStatus> = new Set(["failed", "timed_out", "canceled"]);
const usd = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * What a step counts against the run's cap: its price once it was started,
 * unless it proved free. Until its job has a price, that is the planned one.
 */
export function countedUsd(step: StepState): number {
  if (step.status === "pending") return step.plannedUsd ?? 0;
  if (step.status === "skipped" || step.charge === "none") return 0;
  if (step.status === "starting") return step.estimateUsd ?? step.plannedUsd ?? 0;
  return step.estimateUsd ?? 0;
}

/** What one step may still cost beside all the others; undefined without a cap. */
function remainingUsd(run: WorkflowRun, id: string): number | undefined {
  if (run.maxCostUsd === undefined) return undefined;
  const others = run.steps.filter((s) => s.id !== id).reduce((sum, s) => sum + countedUsd(s), 0);
  return usd(Math.max(0, run.maxCostUsd - others));
}

const started = (step: StepState) => step.status !== "pending" && step.status !== "skipped";

/** After a failure under `on_failure: stop`, or once the run may not go on, nothing more is started. */
const isStopping = (run: WorkflowRun): boolean =>
  run.halted !== undefined ||
  ((run.manifest as GraphManifest).on_failure === "stop" &&
    run.steps.some((s) => FAILED.has(s.status)));

/** Sum of the price estimates of every step that was started. */
export const spentUsd = (run: WorkflowRun): number =>
  usd(run.steps.filter(started).reduce((sum, step) => sum + countedUsd(step), 0));

interface Claim {
  id: string;
  leaseId: string;
  jobId: string;
  attempt: number;
  /** An earlier request started or tried to start this job. */
  retry: boolean;
}

export class GraphScheduler {
  private readonly now: () => number;

  constructor(
    private readonly ctx: WorkflowContext,
    private readonly own: SkillAuthoringStub,
    private readonly runner: JobRunner,
  ) {
    this.now = ctx.now ?? Date.now;
  }

  /** Move the run on as far as it goes now. `quote` is the one it was started with. */
  async advance(initial: WorkflowRun, quote?: GraphQuote): Promise<WorkflowRun> {
    let run = await this.collect(initial);
    for (;;) {
      if (!isFinished(run)) run = await this.holdPrices(run, quote);
      if (isFinished(run) || run.hold === "pending") break;
      const claimed = await this.claim(run);
      run = claimed.run;
      const { claims } = claimed;
      if (claims.length === 0) break;
      await Promise.all(claims.map((claim) => this.launch(claimed.run, claim)));
      run = await this.reload(run);
      // Go on only when a step ended without a job, such as with a reused result.
      const ended = (id: string) =>
        !["pending", "starting", "running"].includes(find(run, id).status);
      if (!claims.some(({ id }) => ended(id))) break;
    }
    return this.releaseHold(run);
  }

  private async reload(run: WorkflowRun): Promise<WorkflowRun> {
    return (await this.own.workflowRun(this.ctx.userId, run.id)) ?? run;
  }

  /** Save a change; when another request saved first, make it again on the newer run. False: nothing to save. */
  private async update(
    initial: WorkflowRun,
    change: (run: WorkflowRun) => boolean | Promise<boolean>,
  ): Promise<WorkflowRun> {
    let run = initial;
    for (let i = 0; i < MAX_SAVES; i++) {
      const next = structuredClone(run);
      if (!(await change(next))) return run;
      next.updatedAt = this.now();
      next.spentUsd = spentUsd(next);
      const saved = await this.own.saveWorkflowRun(this.ctx.userId, next);
      if (saved) return saved;
      run = await this.reload(run);
    }
    throw new WorkflowError("the run kept changing; retry", "conflict");
  }

  /** Record every job that has finished. */
  private async collect(run: WorkflowRun): Promise<WorkflowRun> {
    const open = run.steps.filter((s) => s.status === "running" && s.jobId);
    const reports = await Promise.all(
      open.map(async ({ id, jobId }) => {
        try {
          return { id, jobId, ...(await this.runner.inspect(jobId as string)) };
        } catch (error) {
          if (!(error instanceof JobNotFoundError)) throw error;
          const lost = "the step's job record is gone";
          const view: JobView = { status: "failed", createdAt: 0, error: lost };
          return { id, jobId, view, payload: { status: "failed", error: lost, outputs: [] } };
        }
      }),
    );
    const done = reports.filter(({ view }) => isTerminal(view.status));
    if (done.length === 0) return run;
    return this.update(run, (next) => {
      let changed = false;
      for (const { id, jobId, view, payload } of done) {
        const step = find(next, id);
        if (step.status !== "running" || step.jobId !== jobId) continue;
        this.finishStep(next, step, view, payload);
        changed = true;
      }
      if (changed) settle(next);
      return changed;
    });
  }

  private finishStep(
    run: WorkflowRun,
    step: StepState,
    view: JobView,
    payload: Record<string, unknown>,
  ): void {
    const outputs = (payload.outputs as StepOutput[] | undefined) ?? [];
    // The route's own model id, which the next try is told apart by.
    const model = step.model ?? "";
    Object.assign(step, jobFacts(view, step.plannedUsd === 0), {
      status: view.status as StepStatus,
      outputs,
      files: filesOf(outputs, view),
      finishedAt: view.finishedAt ?? this.now(),
      note: undefined,
      error: undefined,
    });
    if (view.status !== "succeeded") {
      step.error = this.safe(jobError(payload) ?? `the job ${view.status}`);
    }
    const route = nodeOf(run, step.id).definition.route;
    if (!route || !step.jobId) return;
    const attempt = attemptFrom(
      (step.routes?.length ?? 0) + 1,
      { offering: `${step.provider}:${model}`, provider: step.provider as RouteProvider, model },
      step.jobId,
      view,
      step.estimateUsd ?? undefined,
    );
    step.routes = [...(step.routes ?? []), attempt];
    const again =
      route.fallback &&
      view.status !== "succeeded" &&
      step.routes.length < routeAttempts(route) &&
      judgeAttempt(attempt).may_fall_back;
    if (!again) return;
    // Proven: nothing was bought. The next approved route gets a job of its own.
    Object.assign(step, {
      status: "pending",
      jobId: undefined,
      estimateUsd: undefined,
      // What the refused try left behind says nothing about the next one; `routes` keeps it.
      charge: undefined,
      actualUsd: undefined,
      receipts: undefined,
      outputs: undefined,
      files: undefined,
      error: undefined,
      finishedAt: undefined,
    });
    step.attempt = (step.attempt ?? 1) + 1;
    step.note = `${attempt.offering} refused the request; the next approved route is tried`;
  }

  private safe(message: string): string {
    return sanitizeText(message, this.ctx.jobs ? secretValues(this.ctx.jobs.keys) : []);
  }

  /** Hold the price of the whole graph, or of nothing, before any step starts. */
  private async holdPrices(run: WorkflowRun, given?: GraphQuote): Promise<WorkflowRun> {
    if (run.hold !== "pending") return run;
    const quote =
      given ??
      (await quoteGraph(this.ctx, run.graph ?? [], {
        inputs: run.inputs,
        pins: run.media,
        capUsd: run.maxCostUsd,
        costPolicy: run.costPolicy,
        freeCommands: true,
      }));
    let refused: string | undefined;
    try {
      const answer = await this.runner.plan(run.id, await plannedJobs(run.id, quote));
      if (answer.state === "refused") refused = answer.message;
    } catch (error) {
      if (!(error instanceof LedgerUnavailableError)) throw error;
      return this.update(run, (next) => {
        if (isFinished(next) || next.hold !== "pending") return false;
        const first = next.steps.find((s) => s.status === "pending");
        if (first) first.note = `${error.message} by reading the run again`;
        return true;
      });
    }
    const held = await this.update(run, (next) => {
      if (isFinished(next) || next.hold !== "pending") return false;
      next.hold = "held";
      if (refused) {
        next.halted = `the budgets of the account do not cover the whole workflow: ${refused}`;
        settle(next);
      }
      return true;
    });
    // Canceled in the meantime: nothing will use what was just held.
    if (isFinished(held)) await this.runner.unplan(run.id).catch(() => undefined);
    return held;
  }

  /** Give back what a finished run still holds; a failure is repaired by the next read. */
  async releaseHold(run: WorkflowRun): Promise<WorkflowRun> {
    if (!isFinished(run) || run.hold !== "held") return run;
    try {
      await this.runner.unplan(run.id);
    } catch {
      return run;
    }
    const { updatedAt } = run;
    const next = { ...run, hold: "released" as const, updatedAt };
    return (await this.own.saveWorkflowRun(this.ctx.userId, next)) ?? next;
  }

  /** What the ledger says became of the steps nobody could tell the cost of. */
  async charges(run: WorkflowRun): Promise<Map<string, Partial<StepState>>> {
    const found = new Map<string, Partial<StepState>>();
    const usage = this.ctx.jobs?.usage;
    if (!usage) return found;
    for (const { id, jobId, unansweredAt } of run.steps.filter((s) => s.charge === "unknown")) {
      if (!jobId) continue;
      const detail = await usage.event(jobId).catch(() => undefined);
      if (detail) {
        const charge = chargeOf(detail.event.chargeState);
        if (charge === "unknown") continue;
        found.set(id, {
          charge,
          actualUsd: charge === "none" ? 0 : (detail.event.actualCostUsd ?? null),
        });
      } else if (
        detail === null &&
        // While its lease lasts, the request that starts the job may still be at it.
        unansweredAt !== undefined &&
        this.now() >= unansweredAt &&
        this.now() - unansweredAt < JOB_RETENTION_SECONDS * 1000 &&
        (await this.neverRan(jobId))
      ) {
        found.set(id, { charge: "none", actualUsd: 0, jobId: undefined });
      }
    }
    return found;
  }

  private async neverRan(jobId: string): Promise<boolean> {
    try {
      await this.runner.inspect(jobId);
      return false;
    } catch (error) {
      return error instanceof JobNotFoundError;
    }
  }

  /** Save what the ledger has learned about unclear charges. */
  async reconcile(run: WorkflowRun): Promise<WorkflowRun> {
    const found = await this.charges(run);
    if (found.size === 0) return run;
    return this.update(run, (next) => {
      for (const [id, facts] of found) Object.assign(find(next, id), facts);
      return true;
    });
  }

  /** Put a lease on every step that may start now. */
  private async claim(run: WorkflowRun): Promise<{ run: WorkflowRun; claims: Claim[] }> {
    const { concurrency } = run.manifest as GraphManifest;
    let claims: Claim[] = [];
    let skipped: string[] = [];
    const saved = await this.update(run, async (next) => {
      claims = [];
      skipped = [];
      if (isFinished(next)) return false;
      const before = JSON.stringify(next.steps.map((s) => s.status));
      settle(next);
      skipped = next.steps.filter((s) => s.status === "skipped").map((s) => s.id);
      const at = this.now();
      let free = concurrency - next.steps.filter(inFlight).length;
      if (!isFinished(next)) {
        for (const step of next.steps) {
          const retry = step.status === "starting" && (step.lease?.until ?? 0) <= at;
          if (!retry && !(step.status === "pending" && free > 0 && isReady(next, step.id)))
            continue;
          if (!retry) free -= 1;
          const attempt = step.attempt ?? 1;
          const jobId = await stepJobId(next.id, step.id, attempt);
          const claim = { id: step.id, leaseId: crypto.randomUUID(), jobId, attempt, retry };
          step.status = "starting";
          step.attempt = attempt;
          step.note = undefined;
          step.lease = { id: claim.leaseId, until: at + STEP_LEASE_MS, jobId, estimateUsd: null };
          claims.push(claim);
        }
      }
      return claims.length > 0 || JSON.stringify(next.steps.map((s) => s.status)) !== before;
    });
    if (skipped.length > 0 && !isFinished(saved)) {
      const ids = await Promise.all(skipped.map((id) => stepJobId(run.id, id, 1)));
      await this.runner.unplan(run.id, ids).catch(() => undefined);
    }
    return { run: saved, claims };
  }

  /**
   * Change one step, as long as this request still holds its lease and the run
   * goes on. False when it does not, or when `change` answers false to save nothing.
   */
  private async updateStep(
    run: WorkflowRun,
    claim: Claim,
    change: (step: StepState, run: WorkflowRun) => unknown,
  ): Promise<boolean> {
    let mine = false;
    await this.update(run, (next) => {
      const step = find(next, claim.id);
      mine = !isFinished(next) && step.lease?.id === claim.leaseId;
      if (mine) mine = change(step, next) !== false;
      return mine;
    });
    return mine;
  }

  /** Start one step, and record what became of it. */
  private async launch(run: WorkflowRun, claim: Claim): Promise<void> {
    const { jobId } = claim;
    let submitted = false;
    try {
      const known = claim.retry ? await this.existing(jobId) : undefined;
      if (known) {
        await this.record(run, claim, known);
        return;
      }
      if (claim.retry && (await startedBefore(this.ctx, jobId))) {
        await this.recordLost(run, claim);
        return;
      }
      if (claim.retry && isStopping(run)) {
        // Neither the server nor the ledger knows the job, so the lost start never reached it.
        await this.leaveOut(run, claim);
        return;
      }
      await assertAuthorized(this.ctx, run);
      const work = await this.price(run, claim);
      // Canceled, stopped, or taken over by another request, which starts the same job.
      if (!work) return;
      const meta: RunMeta = {
        traceId: run.id,
        step: claim.id,
        planned: { retryId: await stepJobId(run.id, claim.id, claim.attempt + 1) },
        madeFrom: usedOutputs(run, nodeOf(run, claim.id)),
      };
      if (run.reuse && this.ctx.jobs) {
        const result = await reuseResult(this.ctx.jobs, work.prepared, jobId, meta);
        if (!("miss" in result)) {
          await this.recordReuse(run, claim, result, work);
          return;
        }
        meta.reuse = result.miss;
      }
      submitted = true;
      const payload = await this.runner.run(work.prepared, 0, jobId, meta);
      await this.record(run, claim, payload);
    } catch (error) {
      await this.recordProblem(run, claim, error, submitted);
    }
  }

  /**
   * Prepare a step and save its price. Steps start side by side, each priced
   * from the run as it saw it, so the price is held against the cap again in
   * the save itself: a step that no longer fits is prepared anew.
   */
  private async price(run: WorkflowRun, claim: Claim): Promise<PreparedStep | undefined> {
    let current = run;
    for (let i = 0; i < MAX_SAVES; i++) {
      const work = await this.prepare(current, claim.id);
      const requestSha256 = await requestHash(work.prepared.request);
      let late = false;
      const mine = await this.updateStep(current, claim, (step, next) => {
        if (isStopping(next)) return false;
        const remaining = remainingUsd(next, claim.id);
        late = remaining !== undefined && (work.price.highUsd ?? 0) > remaining;
        if (late) return false;
        if (step.lease) step.lease.estimateUsd = work.price.highUsd;
        Object.assign(step, { provider: work.provider, model: work.model, requestSha256 });
        step.command = work.prepared.command;
        step.estimateUsd = work.price.highUsd;
        return true;
      });
      if (mine) return work;
      current = await this.reload(current);
      if (!late) {
        if (isStopping(current)) await this.leaveOut(current, claim);
        return undefined;
      }
    }
    throw new Error("the prices of the other steps kept changing");
  }

  private prepare(run: WorkflowRun, id: string) {
    const { jobs } = this.ctx;
    const step = find(run, id);
    const node = nodeOf(run, id);
    const outputs = Object.fromEntries(
      run.steps.map((s) => [s.id, s.outputs?.map((o) => o.url) ?? []]),
    );
    const kinds = Object.fromEntries(
      run.steps.map((s) => [s.id, s.files?.map((f) => f.kind) ?? []]),
    );
    return prepareStep(
      this.ctx,
      node.definition,
      {
        inputs: run.inputs,
        outputs,
        kinds,
        pins: run.media,
        routes: step.routes,
        // Also without reuse: a later run can only find a result whose inputs have a known hash.
        ...(jobs?.library && jobs.media?.mayRead
          ? { adjust: (request) => withLibraryOutputs(request, run, node, jobs.library) }
          : {}),
      },
      {
        remaining: remainingUsd(run, id),
        costPolicy: run.costPolicy,
        freeCommands: true,
      },
    );
  }

  /** The job an earlier request started under this id; undefined when it never ran. */
  private async existing(jobId: string): Promise<Record<string, unknown> | undefined> {
    try {
      const { payload, view } = await this.runner.inspect(jobId);
      if (view.status === "failed" && view.error === SERVER_AT_CAPACITY_ERROR) {
        throw new JobCapacityError(SERVER_AT_CAPACITY_ERROR, true);
      }
      return payload;
    } catch (error) {
      if (error instanceof JobNotFoundError) return undefined;
      throw error;
    }
  }

  /** The job was started and its record is gone since: it may have been paid for, so it is not bought again. */
  private async recordLost(run: WorkflowRun, claim: Claim): Promise<void> {
    await this.updateStep(run, claim, (step, next) => {
      Object.assign(step, {
        status: "failed",
        jobId: claim.jobId,
        charge: "unknown",
        error: LOST_JOB_ERROR,
        lease: undefined,
        finishedAt: this.now(),
      });
      settle(next);
    });
  }

  /** Another step failed while this one was about to start, and nothing more may start. */
  private async leaveOut(run: WorkflowRun, claim: Claim): Promise<void> {
    const mine = await this.updateStep(run, claim, (step, next) => {
      Object.assign(step, {
        status: "skipped",
        note: STOPPED_NOTE,
        lease: undefined,
        estimateUsd: undefined,
      });
      settle(next);
    });
    if (!mine) return;
    await this.ctx.jobs?.usage
      ?.release(claim.jobId, "NOT_STARTED", "The workflow stopped before the job started")
      .catch(() => undefined);
    await this.runner.unplan(run.id, [claim.jobId]).catch(() => undefined);
  }

  private async record(run: WorkflowRun, claim: Claim, payload: Record<string, unknown>) {
    let over = false;
    await this.update(run, (next) => {
      const step = find(next, claim.id);
      over = isFinished(next);
      // Another request that took over records the same job.
      if (over || step.lease?.id !== claim.leaseId) return false;
      // A job that has ended already is collected like any other by the next read.
      Object.assign(step, {
        status: "running",
        jobId: payload.job_id,
        lease: undefined,
        note: undefined,
      });
      return true;
    });
    // The run was canceled while the job started: stop the job too.
    if (over) await this.runner.cancel(claim.jobId).catch(() => undefined);
  }

  private async recordReuse(
    run: WorkflowRun,
    claim: Claim,
    { answer, hashes }: { answer: Record<string, unknown>; hashes: (string | null)[] },
    work: { provider: string; model: string | null },
  ) {
    const outputs = answer.outputs as StepOutput[];
    const reuse = answer.reuse as { run_id: string; from_run_id: string };
    await this.updateStep(run, claim, (step, next) => {
      Object.assign(step, {
        status: "succeeded",
        jobId: reuse.from_run_id,
        outputs,
        files: filesOf(outputs).map((file, i) => ({ ...file, sha256: hashes[i] ?? null })),
        provider: work.provider,
        model: work.model,
        estimateUsd: 0,
        actualUsd: 0,
        charge: "none",
        reusedFrom: reuse.from_run_id,
        reuseId: reuse.run_id,
        lease: undefined,
        finishedAt: this.now(),
      });
      settle(next);
    });
    await this.runner.unplan(run.id, [claim.jobId]).catch(() => undefined);
  }

  /** What a start that did not succeed means: wait, fail, or find out later. */
  private async recordProblem(
    run: WorkflowRun,
    claim: Claim,
    error: unknown,
    submitted: boolean,
  ): Promise<void> {
    const wait = (note: string) =>
      this.updateStep(run, claim, (step) => {
        Object.assign(step, { status: "pending", lease: undefined, estimateUsd: undefined, note });
        if (error instanceof JobCapacityError && error.idUsed) step.attempt = claim.attempt + 1;
      });
    if (error instanceof JobCapacityError) {
      await wait(`waiting for a free job slot (${error.message}); read the run again later`);
    } else if (error instanceof LedgerUnavailableError) {
      await wait(`${error.message} by reading the run again`);
    } else if (
      error instanceof LibraryError &&
      (error.code === "storage_error" || error.code === "insufficient_scope")
    ) {
      await wait(
        `the library could not be used (${this.safe(error.message)}); read the run again later`,
      );
    } else if (
      error instanceof LibraryError ||
      (error instanceof MultixError && (!submitted || error instanceof BudgetBlockedError))
    ) {
      // Raised before the job was handed over, so nothing was started.
      await this.updateStep(run, claim, (step, next) => {
        const message = this.safe(error.message);
        step.status = "failed";
        const refused = step.routes?.at(-1)?.error;
        step.error = refused
          ? `${this.safe(refused.message ?? refused.code)}; ${message}`
          : message;
        step.charge = "none";
        step.lease = undefined;
        step.finishedAt = this.now();
        if (error instanceof WorkflowError && error.reason === "not_authorized") {
          next.halted = message;
        }
        settle(next);
      });
    } else {
      // The job may have started. The lease keeps its id, and the next reader after it looks that
      // job up, or starts it under the same id, which cannot make a second one.
      const mine = await this.updateStep(run, claim, (step) => {
        step.note = submitted
          ? "the start had no clear answer, so the job may be running; it is looked up under its id before anything else is started"
          : "the step could not be started; it is tried again";
      });
      // The run was canceled while the job started: stop the job too.
      if (!mine && submitted && isFinished(await this.reload(run))) {
        await this.runner.cancel(claim.jobId).catch(() => undefined);
      }
    }
  }
}

/** Why a job failed: the server's reason, or the line on which the command said so. */
function jobError({ error, stderr_tail: tail }: Record<string, unknown>): string | undefined {
  const line = String(tail ?? "")
    .split("\n")
    .filter((text) => text.startsWith("Error: "))
    .at(-1);
  return (error as string | undefined) ?? line?.slice("Error: ".length, 500);
}

export function find(run: WorkflowRun, id: string): StepState {
  const step = run.steps.find((s) => s.id === id);
  if (!step) throw new WorkflowError("the run has no such step", "invalid");
  return step;
}

export function nodeOf(run: WorkflowRun, id: string): GraphNode {
  const node = run.graph?.find((n) => n.id === id);
  if (!node) throw new WorkflowError("the run has no such step", "invalid");
  return node;
}

const isReady = (run: WorkflowRun, id: string): boolean =>
  nodeOf(run, id).needs.every((need) => find(run, need).status === "succeeded");

/**
 * Skip what can no longer run, and finish the run when nothing is left. After
 * a failure `on_failure: stop` starts nothing more, while `continue` leaves
 * out only what depends on the failed step. Jobs in flight always finish:
 * they may be paid for already.
 */
export function settle(run: WorkflowRun): void {
  const failed = run.steps.filter((s) => FAILED.has(s.status));
  const stop = isStopping(run);
  // The graph is in dependency order, so one pass reaches every descendant.
  for (const node of run.graph ?? []) {
    const step = find(run, node.id);
    if (step.status !== "pending") continue;
    const missing = node.needs.find((id) => {
      const { status } = find(run, id);
      return FAILED.has(status) || status === "skipped";
    });
    if (missing === undefined && !stop) continue;
    step.status = "skipped";
    step.note =
      missing !== undefined ? `not started: step "${missing}" did not succeed` : STOPPED_NOTE;
  }
  if (run.steps.some((s) => s.status === "pending" || inFlight(s))) return;
  const [first] = failed;
  run.status = first || run.halted ? "failed" : "succeeded";
  if (run.status === "succeeded") return;
  const verb = first?.status === "failed" ? "failed" : first?.status;
  const more = failed.length > 1 ? ` (and ${failed.length - 1} more)` : "";
  run.error = run.halted ?? `step "${first?.id}" ${verb}: ${first?.error}${more}`;
}
