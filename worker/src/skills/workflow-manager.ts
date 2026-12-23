/**
 * Run a skill's workflow (`multix.workflow.json`) for the calling account,
 * shared by the MCP tool (multix_workflow) and the REST API
 * (/api/v1/workflows, /workflow-authorizations, /workflow-runs).
 *
 * A run starts only under an authorization the account gave over REST for
 * exactly the skill id, revision and manifest digest it runs, and every step
 * re-checks that authorization and the served skill before its job starts.
 * A list of steps (manifest version 1) runs here, one step after the other; a
 * graph (version 2) is moved on by GraphScheduler, with the same checks per step.
 * Each step is one multix_run job: same command policy, caps, URL guard,
 * spend guard and cost check. A run advances when it is read: the reader
 * collects the finished step's outputs and starts the next step. A running
 * run not updated (advanced) for RUN_IDLE_EXPIRY_MS fails when it is read, the account's
 * runs are listed or a new run starts: abandoned runs do not hold the active slots, and
 * no step is started again after the records of its job are gone.
 */

import { type CostPolicy, parseCostPolicy } from "../../../src/budget/command-cost.js";
import { isTerminal } from "../jobs/job-protocol.js";
import { JobRunner, scrubList } from "../jobs/job-runner.js";
import { mediaUses } from "../jobs/run-media.js";
import { IDEMPOTENCY_KEY_RE, canonical } from "../jobs/submit-run.js";
import type { RunDetails } from "../library/lineage-types.js";
import { sha256Hex } from "../library/storage-binding.js";
import type { SkillAuthoringStub } from "./account-skills.js";
import { locate } from "./skill-catalog.js";
import { decodeText } from "./skill-files.js";
import { skillUri } from "./skill-manager.js";
import type { Skill } from "./skill-types.js";
import { type GraphManifest, type GraphNode, expandGraph } from "./workflow-graph.js";
import { ListRunner } from "./workflow-list-runner.js";
import {
  WORKFLOW_FILE,
  type WorkflowManifest,
  WorkflowManifestError,
  knownBeforeRun,
  parseWorkflowManifest,
  renderStep,
  validateRunInputs,
} from "./workflow-manifest.js";
import { filesOf, jobFacts } from "./workflow-outputs.js";
import {
  type GraphQuote,
  assertQuote,
  nodesOf,
  plannedJobs,
  quoteGraph,
  quoteView,
} from "./workflow-plan.js";
import { GraphScheduler } from "./workflow-scheduler.js";
import { type WorkflowContext, WorkflowError } from "./workflow-step.js";
import {
  MAX_ACTIVE_RUNS,
  MAX_AUTHORIZATIONS,
  RUN_IDLE_EXPIRY_MS,
  type StepLease,
  type StepState,
  type WorkflowAuthorization,
  type WorkflowRun,
  currentStep,
  inFlight,
  isFinished,
  jobsInFlight,
  keyedRunId,
  newRunId,
} from "./workflow-store.js";
import { authorizationView, runRecord, runSummary, runView } from "./workflow-views.js";

export {
  STEP_LEASE_MS,
  type WorkflowContext,
  WorkflowError,
  type WorkflowErrorReason,
} from "./workflow-step.js";
/** Highest max_cost_usd an authorization may carry. */
export const MAX_WORKFLOW_COST_USD = 10_000;

/** The cap a run would have. */
export interface PlanTerms {
  max_cost_usd?: number;
  cost_policy?: string;
}

export interface AuthorizeInput extends PlanTerms {
  revision: number;
  digest: string;
}

export interface StartOptions {
  /** Repeating a start with the same key answers with the run it started. */
  idempotencyKey?: string;
  /** Use the results of equal earlier runs; never without being asked. */
  reuse?: boolean;
}

interface SkillRef {
  ownerId: string;
  name: string;
  uri: string;
}

interface LoadedWorkflow extends SkillRef {
  skill: Skill;
  revision: number;
  digest: string;
  manifest: WorkflowManifest;
}

function matches(auth: WorkflowAuthorization | null, loaded: LoadedWorkflow): boolean {
  return (
    auth !== null &&
    auth.skillId === loaded.skill.id &&
    auth.revision === loaded.revision &&
    auth.digest === loaded.digest
  );
}

/** The provider may have been paid for a step in flight; the ledger learns it when the job reports. */
function markUnclear(step: StepState, lease: StepLease | undefined): void {
  step.charge = "unknown";
  if (step.jobId || !lease) return;
  step.jobId = lease.jobId;
  step.unansweredAt = lease.until;
}

/** Stop every step that is not done: what runs is canceled, what waits is left out. */
function stopSteps(run: WorkflowRun): void {
  if (!run.graph) {
    const step = run.steps[run.step] as StepState;
    step.status = "canceled";
    if (step.jobId || run.lease) markUnclear(step, run.lease);
    return;
  }
  for (const step of run.steps) {
    if (step.status === "pending") step.status = "skipped";
    else if (inFlight(step)) {
      step.status = "canceled";
      // Its price is saved before a job is handed over, so without one there is no job.
      if (step.estimateUsd === undefined) step.charge = "none";
      else markUnclear(step, step.lease);
      step.lease = undefined;
    }
  }
}

function graphView(manifest: GraphManifest) {
  return {
    manifest_version: 2,
    matrix: manifest.matrix ?? {},
    concurrency: manifest.concurrency,
    on_failure: manifest.on_failure,
    expanded_steps: expandGraph(manifest).map(({ id, step, matrix, needs }) => ({
      id,
      step,
      ...(matrix ? { matrix } : {}),
      depends_on: needs,
    })),
  };
}

export class WorkflowManager {
  private readonly now: () => number;

  constructor(private readonly ctx: WorkflowContext) {
    this.now = ctx.now ?? Date.now;
  }

  private get me(): string {
    return this.ctx.userId;
  }

  /** The caller's own object: its authorizations and runs. */
  private get own(): SkillAuthoringStub {
    return this.ctx.registries.getByName(this.me);
  }

  private runner(): JobRunner {
    if (!this.ctx.jobs) {
      throw new WorkflowError("Jobs are not available on this server", "unavailable");
    }
    return new JobRunner(this.ctx.jobs);
  }

  /** `skill://private/<name>[/…]` or `skill://team/<owner>/<name>[/…]` → owner and name. */
  private ref(uri: string): SkillRef {
    let located: ReturnType<typeof locate>;
    try {
      located = locate(uri);
    } catch {
      throw new WorkflowError(
        "expected a skill URI: skill://private/<name>/SKILL.md or skill://team/<owner>/<name>/SKILL.md",
        "invalid",
      );
    }
    if (located.kind === "builtin") {
      throw new WorkflowError("built-in skills have no workflow", "not_found");
    }
    const ownerId = located.kind === "team" ? located.ownerId : this.me;
    return {
      ownerId,
      name: located.name,
      uri: skillUri({ name: located.name, ownerId, visibility: located.kind }),
    };
  }

  /** The served revision's manifest, as the caller may read it. */
  private async load(ref: SkillRef): Promise<LoadedWorkflow> {
    const registry = this.ctx.registries.getByName(ref.ownerId);
    const served = await registry.served(ref.ownerId, this.me, ref.name);
    if (!served) throw new WorkflowError(`no skill is served at ${ref.uri}`, "not_found");
    const file = served.revision.files.find((f) => f.path === WORKFLOW_FILE);
    if (!file) throw new WorkflowError(`${ref.uri} has no ${WORKFLOW_FILE}`, "not_found");
    const read = await registry.readFile(ref.ownerId, this.me, ref.name, WORKFLOW_FILE);
    if (!read || read.file.digest !== file.digest) {
      throw new WorkflowError("the skill changed while it was read; retry", "conflict");
    }
    let manifest: WorkflowManifest;
    try {
      manifest = parseWorkflowManifest(decodeText(read.bytes) ?? "");
    } catch (error) {
      if (!(error instanceof WorkflowManifestError)) throw error;
      throw new WorkflowError(`${WORKFLOW_FILE}: ${error.message}`, "invalid");
    }
    return {
      ...ref,
      // The URI form that matches the skill's visibility, whichever form the caller used.
      uri: skillUri({ name: ref.name, ownerId: ref.ownerId, visibility: served.skill.visibility }),
      skill: served.skill,
      revision: served.revision.revision,
      digest: file.digest,
      manifest,
    };
  }

  /** The served workflow, and whether the caller authorized exactly it. */
  async describe(uri: string) {
    const loaded = await this.load(this.ref(uri));
    const auth = await this.own.workflowAuthorization(this.me, loaded.ownerId, loaded.name);
    const authorized = matches(auth, loaded);
    return {
      uri: loaded.uri,
      owner: loaded.ownerId,
      skill: loaded.name,
      revision: loaded.revision,
      digest: loaded.digest,
      description: loaded.manifest.description ?? null,
      inputs: loaded.manifest.inputs,
      steps: loaded.manifest.steps,
      ...(loaded.manifest.version === 2 ? graphView(loaded.manifest) : {}),
      authorized,
      authorization: auth ? authorizationView(auth) : null,
      ...(authorized
        ? {}
        : {
            authorize: {
              note: "Running needs your authorization for this revision and digest. Review the steps, then authorize over REST with an API key from /dashboard that has the workflows:authorize scope; MCP cannot authorize.",
              method: "POST",
              path: "/api/v1/workflow-authorizations",
              body: { uri: loaded.uri, revision: loaded.revision, digest: loaded.digest },
            },
          }),
    };
  }

  private maxCost(max: number | undefined): number | undefined {
    if (max === undefined || (Number.isFinite(max) && max >= 0 && max <= MAX_WORKFLOW_COST_USD)) {
      return max;
    }
    throw new WorkflowError(`max_cost_usd must be 0 to ${MAX_WORKFLOW_COST_USD}`, "invalid");
  }

  private costPolicy(policy: string | undefined): CostPolicy {
    try {
      return parseCostPolicy(policy);
    } catch (error) {
      throw new WorkflowError((error as Error).message, "invalid");
    }
  }

  /** Allow the caller to run the served workflow; revision and digest must be the served ones. */
  async authorize(uri: string, input: AuthorizeInput) {
    const loaded = await this.load(this.ref(uri));
    if (input.revision !== loaded.revision || input.digest !== loaded.digest) {
      throw new WorkflowError(
        `${loaded.uri} serves revision ${loaded.revision} with workflow digest ${loaded.digest}; review that one and authorize it`,
        "conflict",
      );
    }
    const max = this.maxCost(input.max_cost_usd);
    const costPolicy = this.costPolicy(input.cost_policy);
    const auth: WorkflowAuthorization = {
      id: `wfa_${crypto.randomUUID()}`,
      uri: loaded.uri,
      ownerId: loaded.ownerId,
      name: loaded.name,
      skillId: loaded.skill.id,
      revision: loaded.revision,
      digest: loaded.digest,
      ...(max !== undefined ? { maxCostUsd: max } : {}),
      costPolicy,
      grantedAt: this.now(),
    };
    if (!(await this.own.putWorkflowAuthorization(this.me, auth))) {
      throw new WorkflowError(
        `an account may hold at most ${MAX_AUTHORIZATIONS} workflow authorizations`,
        "invalid",
      );
    }
    return { authorization: authorizationView(auth) };
  }

  async authorizations() {
    const rows = await this.own.workflowAuthorizations(this.me);
    return { authorizations: rows.map(authorizationView) };
  }

  /** Withdraw an authorization; runs under it stop before their next step. */
  async revoke(uri: string) {
    const ref = this.ref(uri);
    return { revoked: await this.own.deleteWorkflowAuthorization(this.me, ref.ownerId, ref.name) };
  }

  /** The authorization that covers exactly the served workflow. */
  private async authorizationOf(loaded: LoadedWorkflow): Promise<WorkflowAuthorization> {
    const auth = await this.own.workflowAuthorization(this.me, loaded.ownerId, loaded.name);
    if (auth && matches(auth, loaded)) return auth;
    throw new WorkflowError(
      `${loaded.uri} revision ${loaded.revision} (workflow digest ${loaded.digest}) is not authorized for your account. Review it with describe, then authorize it over REST: POST /api/v1/workflow-authorizations with an API key from /dashboard that has the workflows:authorize scope.`,
      "not_authorized",
    );
  }

  /**
   * What a run would do and cost, step by step, without starting or recording
   * anything. The cap and cost policy are those of the authorization, unless
   * given: a plan can come before the authorization it helps to decide on.
   */
  async plan(uri: string, inputs: Record<string, unknown> = {}, terms: PlanTerms = {}) {
    const runner = this.runner();
    const loaded = await this.load(this.ref(uri));
    const auth = await this.own.workflowAuthorization(this.me, loaded.ownerId, loaded.name);
    const authorized = matches(auth, loaded);
    const granted = authorized ? auth : null;
    const cap = this.maxCost(terms.max_cost_usd) ?? granted?.maxCostUsd;
    const costPolicy =
      terms.cost_policy === undefined && granted
        ? granted.costPolicy
        : this.costPolicy(terms.cost_policy);
    const { manifest } = loaded;
    const values = validateRunInputs(manifest, inputs);
    const nodes = nodesOf(manifest);
    const { media } = await this.pinMedia(nodes, values);
    const graph = manifest.version === 2;
    const quote = await quoteGraph(this.ctx, nodes, {
      inputs: values,
      pins: media,
      capUsd: cap,
      costPolicy,
      freeCommands: graph,
    });
    let budgets: string | null = null;
    if (graph && !quote.refused) {
      const id = `plan_${crypto.randomUUID()}`;
      const answer = await runner.plan(id, await plannedJobs(id, quote), true);
      if (answer.state === "refused") budgets = answer.message;
    }
    const { steps, cost } = quoteView(quote, this.ctx);
    const refused =
      quote.refused ??
      (budgets === null ? undefined : { step: null, code: "BUDGET_BLOCKED", message: budgets });
    return {
      plan_only: true,
      uri: loaded.uri,
      revision: loaded.revision,
      digest: loaded.digest,
      manifest_version: manifest.version,
      authorized,
      concurrency: manifest.version === 2 ? manifest.concurrency : 1,
      on_failure: manifest.version === 2 ? manifest.on_failure : "stop",
      steps,
      cost: { ...cost, max_cost_usd: cap ?? null, cost_policy: costPolicy },
      /** Whether a run with these inputs would start under this cap. */
      ok: refused === undefined,
      ...(refused ? { refused } : {}),
    };
  }

  /** Start a run of an authorized workflow and the steps that wait for nothing. */
  async start(uri: string, inputs: Record<string, unknown> = {}, options: StartOptions = {}) {
    const runner = this.runner();
    const ref = this.ref(uri);
    const { idempotencyKey: key, reuse = false } = options;
    if (key !== undefined && !IDEMPOTENCY_KEY_RE.test(key)) {
      throw new WorkflowError(
        "idempotency_key must be 1 to 200 visible ASCII characters without spaces",
        "invalid",
      );
    }
    const request = await sha256Hex(canonical({ skill: [ref.ownerId, ref.name], inputs, reuse }));
    const id = key === undefined ? newRunId(this.now()) : await keyedRunId(this.me, key);
    if (key !== undefined) {
      // A repeat gets the run it started, whatever became of its authorization since.
      const earlier = await this.own.workflowRun(this.me, id);
      if (earlier) return this.replay(earlier, request);
      if (await this.usedBefore(id)) {
        // Unless another request with the key has only just started it.
        const started = await this.own.workflowRun(this.me, id);
        if (started) return this.replay(started, request);
        throw new WorkflowError(
          "the run this idempotency key started is no longer kept, and it may have been paid for: use a new key to run the workflow again",
          "conflict",
        );
      }
    }
    const loaded = await this.load(ref);
    const auth = await this.authorizationOf(loaded);
    const { manifest } = loaded;
    const values = validateRunInputs(manifest, inputs);
    const nodes = nodesOf(manifest);
    const { media, sha256 } = await this.pinMedia(nodes, values);
    const graph = manifest.version === 2;
    if (reuse) this.assertReuse(graph);
    let quote: GraphQuote | undefined;
    if (graph) {
      quote = await quoteGraph(this.ctx, nodes, {
        inputs: values,
        pins: media,
        capUsd: auth.maxCostUsd,
        costPolicy: auth.costPolicy,
        freeCommands: true,
      });
      assertQuote(quote);
    }
    await this.expireIdleRuns();
    const at = this.now();
    const run: WorkflowRun = {
      id,
      userId: this.me,
      ownerId: loaded.ownerId,
      name: loaded.name,
      uri: loaded.uri,
      skillId: loaded.skill.id,
      revision: loaded.revision,
      digest: loaded.digest,
      authorizationId: auth.id,
      ...(auth.maxCostUsd !== undefined ? { maxCostUsd: auth.maxCostUsd } : {}),
      costPolicy: auth.costPolicy,
      manifest,
      inputs: values,
      ...(media ? { media, mediaSha256: sha256 } : {}),
      status: "running",
      step: 0,
      steps: nodes.map((node, i): StepState => {
        const step = { id: node.id, command: node.definition.command, status: "pending" as const };
        const quoted = quote?.steps[i]?.step;
        if (!quoted) return step;
        const { provider, model, price } = quoted;
        return { ...step, provider, model, plannedUsd: price.highUsd };
      }),
      ...(graph ? { graph: nodes, hold: "pending" as const, reuse } : {}),
      ...(key === undefined ? {} : { request }),
      spentUsd: 0,
      version: 1,
      createdAt: at,
      updatedAt: at,
    };
    if (!(await this.own.createWorkflowRun(this.me, run))) {
      throw new WorkflowError(
        `at most ${MAX_ACTIVE_RUNS} workflow runs may be active; wait for one or cancel it`,
        "busy",
      );
    }
    if (key === undefined) return runView(await this.advance(run, runner, quote));
    // Another request with the same key may have created it first.
    const stored = await this.getRun(id);
    return stored.createdAt === at && stored.request === request
      ? runView(await this.advance(stored, runner, quote))
      : this.replay(stored, request);
  }

  /** Whether the ledger knows jobs of a run that is not kept any more. */
  private async usedBefore(runId: string): Promise<boolean> {
    const usage = this.ctx.jobs?.usage;
    if (!usage) return false;
    let page: Awaited<ReturnType<typeof usage.events>>;
    try {
      page = await usage.events({ from: 0, to: Number.MAX_SAFE_INTEGER, q: runId }, null, 200);
    } catch {
      throw new WorkflowError(
        "the usage ledger is unavailable, so nobody can tell whether this idempotency key was used before; send the same request again later",
        "unavailable",
      );
    }
    return page.ok && page.value.items.some((e) => e.traceId === runId && e.status !== "rejected");
  }

  private async replay(run: WorkflowRun, request: string) {
    if (run.request !== request) {
      throw new WorkflowError(
        "this idempotency key was used for another workflow or other inputs: use a new key",
        "conflict",
      );
    }
    return { ...runView(await this.refresh(run)), replayed: true };
  }

  private assertReuse(graph: boolean): void {
    if (!graph) throw new WorkflowError("reuse needs a manifest of version 2", "invalid");
    const { library, media } = this.ctx.jobs ?? {};
    if (!library || !media) {
      throw new WorkflowError(
        "results can only be reused on a server with a library",
        "unavailable",
      );
    }
    if (!media.mayRead) {
      throw new WorkflowError(
        "results can only be reused with an API key that has the library:read scope",
        "invalid",
      );
    }
  }

  /**
   * Every library file any step will read, pinned before the first step can
   * cost anything. Files a step gets from an earlier one are not known yet.
   */
  private async pinMedia(
    nodes: readonly GraphNode[],
    inputs: WorkflowRun["inputs"],
  ): Promise<{ media?: Record<string, string>; sha256?: Record<string, string | null> }> {
    const uses = nodes.flatMap(({ id, definition }) =>
      // A route hands addresses to the provider itself, so it takes no library file.
      definition.route
        ? []
        : mediaUses(renderStep(knownBeforeRun(definition), inputs, {})).map((use) => ({
            ...use,
            where: `step "${id}", ${use.where}`,
          })),
    );
    if (uses.length === 0) return {};
    const pinned = (await this.ctx.jobs?.media?.resolve(uses)) ?? [];
    return {
      media: Object.fromEntries(pinned.map((file) => [file.ref, file.pinned])),
      sha256: Object.fromEntries(pinned.map((file) => [file.pinned, file.sha256])),
    };
  }

  private async getRun(runId: string): Promise<WorkflowRun> {
    const run = await this.own.workflowRun(this.me, runId);
    if (!run) throw new WorkflowError("Workflow run not found", "not_found");
    return run;
  }

  /** Read a run, advancing it first: collect a finished step and start the next. */
  async status(runId: string) {
    return runView(await this.refresh(await this.getRun(runId)));
  }

  /** The record of a run for keeping (workflow-views.ts); does not move it on. */
  async record(runId: string) {
    const runner = this.runner();
    const stored = await this.getRun(runId);
    const scheduler = new GraphScheduler(this.ctx, this.own, runner);
    const run = stored.graph ? await scheduler.reconcile(stored) : structuredClone(stored);
    if (!run.graph) {
      // A list keeps its outputs only; the rest is in the job for as long as that is kept.
      for (const step of run.steps) {
        if (!step.jobId) continue;
        const job = await runner.inspect(step.jobId).catch(() => undefined);
        if (!job || !isTerminal(job.view.status)) continue;
        Object.assign(step, jobFacts(job.view, false), {
          files: filesOf(step.outputs ?? [], job.view),
        });
      }
      const charges = await scheduler.charges(run);
      for (const step of run.steps) Object.assign(step, charges.get(step.id));
    }
    const { library, media, keys } = this.ctx.jobs ?? {};
    let trace: Map<string, RunDetails> | null = null;
    if (library && media?.mayRead) {
      const runs = await library.trace(run.id);
      const found = new Map(runs.map((r) => [r.id, r]));
      for (const { reusedFrom } of run.steps) {
        const origin = reusedFrom && !found.has(reusedFrom) ? await library.run(reusedFrom) : null;
        if (origin) found.set(origin.id, origin);
      }
      trace = found;
    }
    return runRecord(run, trace, scrubList(keys ?? {}, null));
  }

  /** Move a run on, unless it was idle for too long, and once it has finished, settle what was left open. */
  private async refresh(initial: WorkflowRun): Promise<WorkflowRun> {
    let run = initial;
    const cutoff = this.now() - RUN_IDLE_EXPIRY_MS;
    if (!isFinished(run) && run.updatedAt < cutoff) {
      await this.expire(run.id, cutoff);
      run = await this.getRun(run.id);
    }
    if (!isFinished(run)) return this.advance(run, this.runner());
    if (!run.graph || !this.ctx.jobs) return run;
    const scheduler = new GraphScheduler(this.ctx, this.own, this.runner());
    return scheduler.releaseHold(await scheduler.reconcile(run));
  }

  async cancel(runId: string) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const run = await this.getRun(runId);
      if (isFinished(run)) return runView(run);
      const jobs = jobsInFlight(run);
      stopSteps(run);
      run.status = "canceled";
      run.updatedAt = this.now();
      run.lease = undefined;
      const saved = await this.own.saveWorkflowRun(this.me, run);
      if (!saved) continue;
      const runner = this.runner();
      await Promise.all(jobs.map((jobId) => runner.cancel(jobId).catch(() => undefined)));
      return runView(await new GraphScheduler(this.ctx, this.own, runner).releaseHold(saved));
    }
    throw new WorkflowError("the run kept changing; retry", "conflict");
  }

  /**
   * Fail every running run not updated for RUN_IDLE_EXPIRY_MS and cancel its
   * job, if it has one. Runs are not advanced first: an abandoned run must not
   * start a new paid step without anyone watching it.
   */
  private async expireIdleRuns(): Promise<void> {
    const cutoff = this.now() - RUN_IDLE_EXPIRY_MS;
    const idle = (await this.own.workflowRuns(this.me)).filter(
      // Index entries written before updatedAt was kept fall back to createdAt; the full run decides.
      (r) => r.status === "running" && (r.updatedAt ?? r.createdAt) < cutoff,
    );
    for (const summary of idle) await this.expire(summary.id, cutoff);
  }

  private async expire(runId: string, cutoff: number): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const run = await this.own.workflowRun(this.me, runId);
      if (!run || isFinished(run) || run.updatedAt >= cutoff) return;
      const step = currentStep(run) ?? run.steps.find((s) => s.status === "pending");
      const jobs = jobsInFlight(run);
      const hours = Math.round(RUN_IDLE_EXPIRY_MS / 3_600_000);
      stopSteps(run);
      run.status = "failed";
      run.error = `expired: the run did not advance for ${hours} hours (a run advances only when read) while step "${step?.id}" was current, so it was stopped to free its active-run slot; ${jobs.length > 0 ? "a job of it may have been paid for, so check your usage before you start it again" : "start it again"}`;
      run.updatedAt = this.now();
      run.lease = undefined;
      const saved = await this.own.saveWorkflowRun(this.me, run);
      if (!saved) continue;
      if (this.ctx.jobs) {
        const runner = new JobRunner(this.ctx.jobs);
        await Promise.all(jobs.map((jobId) => runner.cancel(jobId).catch(() => undefined)));
        await new GraphScheduler(this.ctx, this.own, runner).releaseHold(saved);
      }
      return;
    }
  }

  async list() {
    await this.expireIdleRuns();
    const [runs, auths] = await Promise.all([
      this.own.workflowRuns(this.me),
      this.own.workflowAuthorizations(this.me),
    ]);
    return { runs: runs.map(runSummary), authorizations: auths.map(authorizationView) };
  }

  /** Move a run on as far as it goes now. */
  private advance(run: WorkflowRun, runner: JobRunner, quote?: GraphQuote): Promise<WorkflowRun> {
    return run.graph
      ? new GraphScheduler(this.ctx, this.own, runner).advance(run, quote)
      : new ListRunner(this.ctx, this.own, runner).advance(run);
  }
}
