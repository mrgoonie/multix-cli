/**
 * The one way a client starts a command: REST, MCP, the dashboard and reruns
 * all go through `submitRun`, so checks, prices, budgets and answers are the
 * same. Workflows start their steps with JobRunner themselves, under the
 * budget of the workflow.
 *
 * Two things that look alike are kept apart:
 * - an idempotency key repeats a request: it answers with the job that request
 *   started, whatever became of it, and never starts a second one;
 * - `reuse` asks for a finished result of an equal request: nothing is started
 *   when one is still there, and without it every request starts its own run.
 */

import type { CostPolicy } from "../../../src/budget/command-cost.js";
import { ValidationError } from "../../../src/core/errors.js";
import type { Limits } from "../config.js";
import { LibraryError, lineageError } from "../library/library-errors.js";
import type { ReuseMiss } from "../library/lineage-types.js";
import { sha256Hex, storageBindingOf } from "../library/storage-binding.js";
import { type PresetStore, presetSummary, withPresetModel } from "../presets/preset-store.js";
import { costPreflight } from "./cost-preflight.js";
import {
  JobRunner,
  type JobToolsContext,
  PROJECT_RE,
  type RunMeta,
  scrubList,
} from "./job-runner.js";
import { type PreparedRun, type RunRequest, prepareRun } from "./run-argv-builder.js";
import { lineageInputs, recordedRequest, runFingerprint } from "./run-lineage.js";
import { mediaView, withPinnedMedia } from "./run-media.js";
import { assertSpendGuard } from "./run-option-caps.js";

export interface Submission {
  request: RunRequest;
  waitSeconds: number;
  maxCostUsd?: number;
  costPolicy?: CostPolicy;
  preset?: string;
  project?: string;
  /** Only price the run. */
  estimate?: boolean;
  /** Hand out the result of an equal earlier run instead, if there is one. */
  reuse?: boolean;
  idempotencyKey?: string;
  rerun?: RunMeta["rerun"];
}

/** A request that is put together from stored data, only once it is known not to be a repeat. */
export interface LateSubmission extends Omit<Submission, "request" | "rerun" | "preset"> {
  /** What the client sent. */
  asked: object;
  load(): Promise<Pick<Submission, "request" | "rerun" | "preset">>;
}

export const IDEMPOTENCY_KEY_RE = /^[\x21-\x7e]{1,200}$/;

/** The same text for the same values, whatever the order of their names. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_name, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
}

/** The job that answers a request with an idempotency key, and its answer if it was started. */
class RepeatedRequest {
  private constructor(
    private readonly ctx: JobToolsContext,
    private readonly runner: JobRunner,
    private readonly key: string,
    private readonly digest: string,
  ) {}

  static async of(
    ctx: JobToolsContext,
    runner: JobRunner,
    submission: Submission | LateSubmission,
  ) {
    const { idempotencyKey: key, project, reuse, estimate } = submission;
    if (key === undefined || estimate) return undefined;
    if (!IDEMPOTENCY_KEY_RE.test(key)) {
      throw new ValidationError(
        "idempotency_key must be 1 to 200 visible ASCII characters without spaces",
      );
    }
    // Limits and waiting are not part of the request: a repeat may raise the budget.
    let what: object;
    if ("load" in submission) what = submission.asked;
    else {
      const { command, args, options, inputs } = submission.request;
      what = { command, args, options, inputs, preset: submission.preset };
    }
    const asked = { ...what, project, reuse: reuse === true };
    return new RepeatedRequest(
      ctx,
      runner,
      await sha256Hex(key),
      await sha256Hex(canonical(asked)),
    );
  }

  /** The answer of the job this request started before. */
  async answer(): Promise<Record<string, unknown> | undefined> {
    const claim = await this.ctx.quota.claimed(this.ctx.userId, this.key);
    if (!claim) return undefined;
    this.assertSame(claim.digest);
    const payload = await this.runner.resume(claim.jobId);
    return payload && payload !== "refused" ? { ...payload, replayed: true } : undefined;
  }

  /**
   * The id to start the job under. When an earlier attempt got no clear answer it is the same id
   * again: a job is started once per id, so that attempt cannot turn into a second one.
   */
  async jobId(): Promise<string> {
    const { ctx, key, digest } = this;
    const claim = await ctx.quota.claim(ctx.userId, key, digest, crypto.randomUUID());
    this.assertSame(claim.digest);
    if ((await this.runner.resume(claim.jobId)) !== "refused") return claim.jobId;
    const next = await ctx.quota.claim(ctx.userId, key, digest, crypto.randomUUID(), claim.jobId);
    return next.jobId;
  }

  private assertSame(digest: string): void {
    if (digest === this.digest) return;
    throw new LibraryError(
      "idempotency_conflict",
      "This idempotency key was used for another request: use a new key",
    );
  }
}

/** The stored result of an equal earlier run, or why there is none to hand out. */
export async function reuseResult(
  ctx: JobToolsContext,
  prepared: PreparedRun,
  jobId: string,
  { project, rerun, traceId, step }: Pick<RunMeta, "project" | "rerun" | "traceId" | "step">,
): Promise<{ answer: Record<string, unknown>; hashes: (string | null)[] } | { miss: ReuseMiss }> {
  const { library, media, userId } = ctx;
  if (!library || !media) {
    throw new LibraryError("unavailable", "Results can only be reused on a server with a library");
  }
  if (!media.mayRead) {
    throw new LibraryError(
      "insufficient_scope",
      "Results can only be reused with an API key that has the library:read scope",
    );
  }
  const found = await runFingerprint(userId, prepared);
  if ("miss" in found) return found;
  const storage = await ctx.r2Settings();
  if (!storage) return { miss: "storage_disconnected" };
  const match = await library.reusable(found.fingerprint, (await storageBindingOf(storage)).id);
  if ("miss" in match) return match;
  const outputs = await media.outputs(match.outputs, storage.linkExpirySeconds);
  if (!outputs) return { miss: "output_missing" };
  const { inputs, redacted } = await lineageInputs(prepared.request, storage, userId);
  const id = `reuse_${jobId}`;
  const problem = await library.recordReuse(
    {
      id,
      command: prepared.command,
      provider: prepared.target?.provider ?? prepared.group,
      model: prepared.target?.model ?? null,
      project,
      traceId,
      step,
      request: recordedRequest(prepared, scrubList(ctx.keys, storage), redacted),
      fingerprint: found.fingerprint,
      inputs,
      rerun,
    },
    match.runId,
  );
  if (problem) throw lineageError(problem);
  const answer = {
    job_id: match.runId,
    status: "succeeded",
    outputs,
    stdout: "",
    stderr_tail: "",
    exit_code: null,
    reuse: {
      hit: true,
      reason: "same_request",
      run_id: id,
      from_run_id: match.runId,
      /** Nothing new was generated; the original cost stays with the original run. */
      new_cost_usd: 0,
      original_cost_usd: match.costUsd,
      original_cost_estimated: match.costEstimated,
    },
    ...(prepared.media ? { media_inputs: mediaView(prepared.media) } : {}),
  };
  // In the order of the outputs.
  return { answer, hashes: match.outputs.map(({ sha256 }) => sha256) };
}

/**
 * Check a request, price it, and start it unless it is only an estimate or an
 * earlier result answers it.
 */
export async function submitRun(
  ctx: JobToolsContext,
  limits: Limits,
  asked: Submission | LateSubmission,
  presets?: PresetStore,
): Promise<Record<string, unknown>> {
  const { estimate = false, maxCostUsd, project } = asked;
  if (project !== undefined && !PROJECT_RE.test(project)) {
    throw new ValidationError("project must be 1 to 64 letters, digits, '.', '_' or '-'");
  }
  const runner = new JobRunner(ctx);
  const repeated = await RepeatedRequest.of(ctx, runner, asked);
  const earlier = await repeated?.answer();
  if (earlier) return earlier;
  const submission: Submission = "load" in asked ? { ...asked, ...(await asked.load()) } : asked;
  // The preset's model goes through the same caps, guard and pre-flight as a given one.
  const { request, preset } = await withPresetModel(submission.request, presets, submission.preset);
  const run = await withPinnedMedia(request, ctx.media);
  const prepared = prepareRun(run, limits);
  const summary = presetSummary(preset);
  const jobId = (await repeated?.jobId()) ?? crypto.randomUUID();
  let reuse: ReuseMiss | undefined;
  if (submission.reuse && !estimate) {
    const result = await reuseResult(ctx, prepared, jobId, submission);
    if (!("miss" in result)) return { ...result.answer, ...summary };
    reuse = result.miss;
  }
  // An estimate starts nothing, so the guard does not apply to it.
  if (!estimate) assertSpendGuard(prepared.command, prepared.uncappedSpend, limits, maxCostUsd);
  // The estimate cannot see the uncapped part, so only a proven ceiling counts.
  const preflight = costPreflight(prepared.command, {
    options: prepared.costOptions ?? run.options,
    args: run.args,
    inputs: run.inputs,
    estimate,
    max_cost_usd: maxCostUsd,
    cost_policy: prepared.uncappedSpend ? "strict" : submission.costPolicy,
  });
  if (preflight) return { ...preflight, ...summary };
  const { rerun } = submission;
  const payload = await runner.run(prepared, submission.waitSeconds, jobId, {
    project,
    rerun,
    reuse,
  });
  return { ...payload, ...(reuse ? { reuse: { hit: false, reason: reuse } } : {}), ...summary };
}
