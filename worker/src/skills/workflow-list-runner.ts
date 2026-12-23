/**
 * Moves the run of a workflow list (manifest version 1) forward whenever it is
 * read: one step after the other, each started when the one before succeeded.
 */

import { MultixError } from "../../../src/core/errors.js";
import { secretValues } from "../config.js";
import { isTerminal } from "../jobs/job-protocol.js";
import {
  BudgetBlockedError,
  JobCapacityError,
  JobNotFoundError,
  type JobRunner,
  LedgerUnavailableError,
} from "../jobs/job-runner.js";
import { LibraryError } from "../library/library-errors.js";
import { sanitizeText } from "../redaction.js";
import type { SkillAuthoringStub } from "./account-skills.js";
import {
  LOST_JOB_ERROR,
  STEP_LEASE_MS,
  type WorkflowContext,
  WorkflowError,
  assertAuthorized,
  prepareStep,
  startedBefore,
} from "./workflow-step.js";
import {
  type StepLease,
  type StepState,
  type StepStatus,
  type WorkflowRun,
  isFinished,
} from "./workflow-store.js";

export class ListRunner {
  private readonly now: () => number;

  constructor(
    private readonly ctx: WorkflowContext,
    private readonly own: SkillAuthoringStub,
    private readonly runner: JobRunner,
  ) {
    this.now = ctx.now ?? Date.now;
  }

  /** Move the run forward until a step is in flight or the run is finished. */
  async advance(initial: WorkflowRun): Promise<WorkflowRun> {
    let run = initial;
    while (run.status === "running") {
      const state = run.steps[run.step] as StepState;
      const before = run.step;
      const next = state.jobId ? await this.follow(run, state.jobId) : await this.startStep(run);
      // Start the next step right away only when this call finished the previous one.
      if (next.status !== "running" || next.step === before || next.steps[next.step]?.jobId) {
        return next;
      }
      run = next;
    }
    return run;
  }

  private async reload(run: WorkflowRun): Promise<WorkflowRun> {
    return (await this.own.workflowRun(this.ctx.userId, run.id)) ?? run;
  }

  private fail(run: WorkflowRun, state: StepState, status: StepStatus, error: string): void {
    state.status = status;
    state.error = error;
    run.status = "failed";
    run.error = `step "${state.id}" ${status === "failed" ? "failed" : status}: ${error}`;
  }

  /** Check on the current step's job; on success record its outputs and move to the next step. */
  private async follow(run: WorkflowRun, jobId: string): Promise<WorkflowRun> {
    const state = run.steps[run.step] as StepState;
    let payload: Record<string, unknown>;
    try {
      payload = await this.runner.status(jobId);
    } catch (error) {
      if (!(error instanceof JobNotFoundError)) throw error;
      payload = { status: "failed", error: "the step's job record is gone", outputs: [] };
    }
    const status = payload.status as StepStatus;
    if (!isTerminal(status as never)) {
      state.status = "running";
      return run;
    }
    state.outputs = (payload.outputs as StepState["outputs"]) ?? [];
    if (status === "succeeded") {
      state.status = "succeeded";
      run.step += 1;
      if (run.step >= run.steps.length) run.status = "succeeded";
    } else {
      const secrets = this.ctx.jobs ? secretValues(this.ctx.jobs.keys) : [];
      const error = (payload.error as string | undefined) ?? `the job ${status}`;
      this.fail(run, state, status, sanitizeText(error, secrets));
    }
    run.updatedAt = this.now();
    return (await this.own.saveWorkflowRun(this.ctx.userId, run)) ?? (await this.reload(run));
  }

  /**
   * Start the current step's job under a lease, so two readers of the same
   * run cannot both start it. The lease records the job id before the job
   * starts: a reader that finds it expired adopts that job when it exists and
   * starts the step again, under the same id, only when it never did. A busy job slot leaves the
   * step pending.
   */
  private async startStep(run: WorkflowRun): Promise<WorkflowRun> {
    const { runner } = this;
    const now = this.now();
    if (run.lease && run.lease.until > now) return run;
    if (run.lease) {
      const adopted = await this.adopt(run, run.lease);
      if (adopted) return adopted;
      let lost: boolean;
      try {
        lost = await startedBefore(this.ctx, run.lease.jobId);
      } catch {
        // Without the ledger's answer nothing is bought; the next read asks again.
        return run;
      }
      if (lost) return this.failLost(run, run.lease);
    }
    const leasing = structuredClone(run);
    const lease = {
      id: crypto.randomUUID(),
      until: now + STEP_LEASE_MS,
      // The id of an unanswered start is kept: a job is started once per id.
      jobId: run.lease?.jobId ?? crypto.randomUUID(),
      estimateUsd: null as number | null,
    };
    leasing.lease = lease;
    const leasingState = leasing.steps[leasing.step] as StepState;
    leasingState.status = "starting";
    leasingState.note = undefined;
    let current = await this.own.saveWorkflowRun(this.ctx.userId, leasing);
    if (!current) return this.reload(run);

    let started = false;
    try {
      const definition = current.manifest.steps[current.step];
      if (!definition) throw new WorkflowError("the run has no such step", "invalid");
      await assertAuthorized(this.ctx, current);
      const outputs = Object.fromEntries(
        current.steps
          .slice(0, current.step)
          .map((s) => [s.id, (s.outputs ?? []).map((o) => o.url)]),
      );
      const remaining =
        current.maxCostUsd === undefined
          ? undefined
          : Math.max(0, current.maxCostUsd - current.spentUsd);
      const { prepared, price } = await prepareStep(
        this.ctx,
        definition,
        { inputs: current.inputs, outputs, pins: current.media },
        { remaining, costPolicy: current.costPolicy },
      );
      if (remaining !== undefined) lease.estimateUsd = price.highUsd;
      // Record the estimate, and stop here if the run was canceled meanwhile.
      const ready = await this.own.saveWorkflowRun(this.ctx.userId, { ...current, lease });
      if (!ready) return this.reload(run);
      current = ready;
      started = true;
      const payload = await runner.run(prepared, 0, lease.jobId, {
        traceId: run.id,
        step: current.steps[current.step]?.id,
      });
      const state = current.steps[current.step] as StepState;
      state.jobId = payload.job_id as string;
      state.status = payload.status as StepStatus;
      state.estimateUsd = lease.estimateUsd;
      current.spentUsd += lease.estimateUsd ?? 0;
    } catch (error) {
      const state = current.steps[current.step] as StepState;
      if (error instanceof JobCapacityError) {
        state.status = "pending";
        state.note = `waiting for a free job slot (${error.message}); read the run again later`;
      } else if (error instanceof LedgerUnavailableError) {
        state.status = "pending";
        state.note = `${error.message} by reading the run again`;
      } else if (error instanceof LibraryError && error.code === "storage_error") {
        state.status = "pending";
        state.note = `a library file could not be read (${sanitizeText(error.message, [])}); read the run again later`;
      } else if (error instanceof LibraryError) {
        // Raised before the job is recorded, so nothing was started.
        this.fail(current, state, "failed", sanitizeText(error.message, []));
      } else if (
        error instanceof MultixError &&
        (!started || error instanceof BudgetBlockedError)
      ) {
        const secrets = this.ctx.jobs ? secretValues(this.ctx.jobs.keys) : [];
        this.fail(current, state, "failed", sanitizeText(error.message, secrets));
      } else {
        // The job may have started: keep the lease, so a later reader adopts it or starts again.
        // Nobody reads on a run that was canceled meanwhile, so its job is stopped here.
        if (started && isFinished(await this.reload(run))) {
          await runner.cancel(lease.jobId).catch(() => undefined);
        }
        throw error;
      }
    }
    current.lease = undefined;
    current.updatedAt = this.now();
    const saved = await this.own.saveWorkflowRun(this.ctx.userId, current);
    if (saved) return saved;
    // Canceled while the job started: stop the job too.
    if (started) await runner.cancel(lease.jobId).catch(() => undefined);
    return this.reload(run);
  }

  /** The job was started and its record is gone since: it may have been paid for, so it is not bought again. */
  private async failLost(run: WorkflowRun, lease: StepLease): Promise<WorkflowRun> {
    const next = structuredClone(run);
    const state = next.steps[next.step] as StepState;
    Object.assign(state, { jobId: lease.jobId, estimateUsd: lease.estimateUsd, charge: "unknown" });
    next.spentUsd += lease.estimateUsd ?? 0;
    next.lease = undefined;
    next.updatedAt = this.now();
    this.fail(next, state, "failed", LOST_JOB_ERROR);
    return (await this.own.saveWorkflowRun(this.ctx.userId, next)) ?? (await this.reload(run));
  }

  /** Record the job an expired lease started; null when it never started. */
  private async adopt(run: WorkflowRun, lease: StepLease): Promise<WorkflowRun | null> {
    let payload: Record<string, unknown>;
    try {
      payload = await this.runner.status(lease.jobId);
    } catch (error) {
      if (error instanceof JobNotFoundError) return null;
      throw error;
    }
    const next = structuredClone(run);
    const state = next.steps[next.step] as StepState;
    state.jobId = lease.jobId;
    state.status = payload.status as StepStatus;
    state.estimateUsd = lease.estimateUsd;
    next.spentUsd += lease.estimateUsd ?? 0;
    next.lease = undefined;
    next.updatedAt = this.now();
    return (await this.own.saveWorkflowRun(this.ctx.userId, next)) ?? (await this.reload(run));
  }
}
