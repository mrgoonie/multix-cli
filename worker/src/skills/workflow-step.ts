/**
 * One step of a workflow run, from its manifest to a priced job: check that
 * the run is still allowed, fill in the values, pick a provider route when the
 * step asks for one, and hold it to the server's caps and the run's cost cap.
 * Lists and graphs use the same function, and so does the dry run, which
 * therefore refuses what the run would refuse.
 */

import {
  API_BUDGET_FIELDS,
  type CostPolicy,
  checkBudget,
  estimateCommand,
} from "../../../src/budget/command-cost.js";
import { ConfigError, MultixError, ValidationError } from "../../../src/core/errors.js";
import {
  DEFAULT_ATTEMPTS,
  FALLBACK_FLAG,
  type RouteAttempt,
  nextStep,
} from "../../../src/routing/route-gate.js";
import { noRouteError } from "../../../src/routing/route-plan.js";
import type { RouteBody, RouteCandidate } from "../../../src/routing/route-types.js";
import type { Limits } from "../config.js";
import { JOB_RETENTION_SECONDS } from "../jobs/job-protocol.js";
import type { JobToolsContext } from "../jobs/job-runner.js";
import { type RouteInput, planRoute, prepareRoute } from "../jobs/route-runner.js";
import { type PreparedRun, type RunRequest, prepareRun } from "../jobs/run-argv-builder.js";
import { withPinnedMedia } from "../jobs/run-media.js";
import { assertSpendGuard } from "../jobs/run-option-caps.js";
import { positionalModelDefaults, withInputNames } from "../jobs/run-price.js";
import type { SkillAuthoringStub } from "./account-skills.js";
import type { GraphStep, RouteChoice } from "./workflow-graph.js";
import {
  type InputValue,
  type OutputKinds,
  type StepOutputs,
  WORKFLOW_FILE,
  type WorkflowStep,
  renderStep,
} from "./workflow-manifest.js";
import type { WorkflowRun } from "./workflow-store.js";

/** How long one request may take to start a step's job before another may retry it. */
export const STEP_LEASE_MS = 2 * 60 * 1000;

export type WorkflowErrorReason =
  | "invalid"
  | "not_found"
  | "not_authorized"
  | "conflict"
  | "busy"
  | "unavailable";

/** A refused workflow call; the message is safe to show the caller. */
export class WorkflowError extends MultixError {
  constructor(
    message: string,
    readonly reason: WorkflowErrorReason,
  ) {
    super(message, reason.toUpperCase());
    this.name = "WorkflowError";
  }
}

export interface WorkflowContext {
  userId: string;
  registries: { getByName(accountId: string): SkillAuthoringStub };
  /** The caller's job context; runs cannot start without it. */
  jobs?: JobToolsContext;
  limits: Limits;
  now?: () => number;
}

/** Stop unless the authorization and the served skill are still the ones the run started under. */
export async function assertAuthorized(ctx: WorkflowContext, run: WorkflowRun): Promise<void> {
  const own = ctx.registries.getByName(ctx.userId);
  const auth = await own.workflowAuthorization(ctx.userId, run.ownerId, run.name);
  if (!auth || auth.id !== run.authorizationId) {
    throw new WorkflowError(
      "the authorization this run started under was revoked or replaced",
      "not_authorized",
    );
  }
  const served = await ctx.registries
    .getByName(run.ownerId)
    .served(run.ownerId, ctx.userId, run.name);
  const file = served?.revision.files.find((f) => f.path === WORKFLOW_FILE);
  if (
    !served ||
    served.skill.id !== run.skillId ||
    served.revision.revision !== run.revision ||
    file?.digest !== run.digest
  ) {
    throw new WorkflowError(
      "the skill no longer serves the authorized revision to you; review and authorize the served one, then start again",
      "not_authorized",
    );
  }
}

export const LOST_JOB_ERROR =
  "the start had no clear answer and the job's record is gone, so it may have been paid for; check your usage before you run it again";

/**
 * Whether a job without a record was started all the same, as the usage ledger
 * tells: it saw the job end, or begin longer ago than job records are kept. A
 * younger job without a record never ran, or is found under its id when it is
 * started again.
 */
export async function startedBefore(ctx: WorkflowContext, jobId: string): Promise<boolean> {
  const event = (await ctx.jobs?.usage?.event(jobId))?.event;
  if (!event || event.status === "rejected") return false;
  const age = (ctx.now ?? Date.now)() - event.startedAt;
  return event.finishedAt !== null || age >= JOB_RETENTION_SECONDS * 1000;
}

/** What a step is made from. */
export interface StepSources {
  inputs: Record<string, InputValue>;
  outputs: StepOutputs;
  kinds?: OutputKinds;
  /** Library files pinned when the run started. */
  pins?: Readonly<Record<string, string>>;
  /** Finished tries of a step that chooses among routes. */
  routes?: readonly RouteAttempt[];
  /** Changes the filled-in request before its library files are looked up. */
  adjust?: (request: RunRequest) => Promise<RunRequest>;
}

/** The price of a step before it runs. `unknown` is never counted as zero. */
export interface StepPrice {
  status: "proven" | "estimated" | "unknown";
  expectedUsd: number | null;
  highUsd: number | null;
  reason?: string;
}

export interface PreparedStep {
  prepared: PreparedRun;
  price: StepPrice;
  provider: string;
  /** Null when the command names no model. */
  model: string | null;
  route?: RouteCandidate;
}

export interface StepBudget {
  /** What the run may still cost; undefined when its authorization has no cap. */
  remaining: number | undefined;
  costPolicy: CostPolicy;
  /** A command that cannot bill needs no price. Lists keep asking for one. */
  freeCommands?: boolean;
}

/** Fill in, check and price one step. Throws what the run would be refused for; starts nothing. */
export async function prepareStep(
  { jobs, limits, now }: WorkflowContext,
  step: WorkflowStep | GraphStep,
  sources: StepSources,
  budget: StepBudget,
): Promise<PreparedStep> {
  const filled = renderStep(step, sources.inputs, sources.outputs, sources.kinds);
  if ("route" in step && step.route) {
    if (!jobs) throw new WorkflowError("Jobs are not available on this server", "unavailable");
    const choice = await chooseRoute(step.route, filled, sources.routes ?? [], budget, {
      jobs,
      limits,
      now,
    });
    const prepared = prepareRoute(choice.candidate, choice.body, limits);
    const { price } = assertFits(prepared, prepared.request, limits, budget);
    const { provider, model } = choice.candidate;
    return { prepared, price, provider, model, route: choice.candidate };
  }
  const request = await withPinnedMedia(
    sources.adjust ? await sources.adjust(filled) : filled,
    jobs?.media,
    sources.pins,
  );
  const prepared = prepareRun(request, limits);
  const { price, priced } = assertFits(prepared, request, limits, budget);
  return {
    prepared,
    price,
    provider: prepared.target?.provider ?? prepared.group,
    // Without a fixed target, the model the price is for.
    model: prepared.target?.model ?? priced,
  };
}

/** Hold a prepared job to the spend guard and to what is left of the cost cap. */
function assertFits(
  prepared: PreparedRun,
  request: RunRequest,
  limits: Limits,
  { remaining, costPolicy, freeCommands }: StepBudget,
): { price: StepPrice; priced: string | null } {
  try {
    assertSpendGuard(prepared.command, prepared.uncappedSpend, limits, remaining);
  } catch (error) {
    // A workflow takes its cost cap from the authorization, not from the call.
    if (!(error instanceof MultixError)) throw error;
    throw new WorkflowError(
      error.message.replace(
        "Pass max_cost_usd (USD, next to command):",
        "Authorize the workflow again with max_cost_usd:",
      ),
      "invalid",
    );
  }
  if (freeCommands && prepared.price.free) {
    return { price: { status: "proven", expectedUsd: 0, highUsd: 0 }, priced: null };
  }
  // Price with the step's file inputs named, so a file the estimate cannot
  // read here (fish tts --dictionary-file) leaves the price unknown.
  const estimate = estimateCommand(
    prepared.command,
    withInputNames(prepared.costOptions ?? request.options, request.inputs),
    positionalModelDefaults(prepared.command, request.args),
  );
  if (remaining !== undefined) {
    // The estimate cannot see an uncapped part, so only a proven ceiling counts then.
    const policy = prepared.uncappedSpend ? "strict" : costPolicy;
    checkBudget(estimate, remaining, policy, API_BUDGET_FIELDS);
  }
  const priced = estimate.model || null;
  const proven = estimate.upper_bound === "proven";
  const known =
    estimate.status === "estimated" &&
    estimate.high_usd !== null &&
    (proven || !prepared.uncappedSpend);
  if (!known) {
    const reason =
      estimate.status === "estimated"
        ? `an estimate cannot cover it: ${prepared.uncappedSpend}`
        : [estimate.reason, estimate.detail].filter(Boolean).join(": ");
    return { price: { status: "unknown", expectedUsd: null, highUsd: null, reason }, priced };
  }
  return {
    price: {
      status: proven ? "proven" : "estimated",
      expectedUsd: estimate.expected_usd ?? estimate.high_usd,
      highUsd: estimate.high_usd,
    },
    priced,
  };
}

/** How many routes a step may try. */
export const routeAttempts = (route: RouteChoice): number =>
  route.fallback ? (route.max_attempts ?? DEFAULT_ATTEMPTS) : 1;

/** Fallback is the operator's switch, and only a cap and the ledger make it safe. */
function assertFallback(route: RouteChoice, jobs: JobToolsContext, limits: Limits, cap?: number) {
  if (!route.fallback) return;
  if (!limits.routeFallback) {
    throw new ValidationError(
      `route.fallback is off on this server: its operator has not set ${FALLBACK_FLAG}=true`,
    );
  }
  if (cap === undefined) {
    throw new ValidationError(
      "route.fallback needs a cost cap: authorize the workflow with max_cost_usd",
    );
  }
  if (!jobs.usage) {
    throw new ValidationError(
      "route.fallback needs the usage ledger, which this server does not have",
    );
  }
}

/** The route to run now: only providers the manifest names, only within what is left of the cap. */
async function chooseRoute(
  route: RouteChoice,
  { options = {}, inputs = {} }: RunRequest,
  tried: readonly RouteAttempt[],
  { remaining, costPolicy }: StepBudget,
  deps: { jobs: JobToolsContext; limits: Limits; now?: () => number },
): Promise<{ candidate: RouteCandidate; body: RouteBody }> {
  const { jobs, limits, now } = deps;
  assertFallback(route, jobs, limits, remaining);
  const text = (value: unknown) => (value === undefined ? undefined : String(value));
  const duration = options.duration === undefined ? undefined : Number(options.duration);
  if (duration !== undefined && !(Number.isInteger(duration) && duration > 0)) {
    throw new ValidationError("options.duration of a route must be whole seconds");
  }
  if (options.audio !== undefined && typeof options.audio !== "boolean") {
    throw new ValidationError("options.audio of a route must be true or false");
  }
  const input: RouteInput = {
    task: route.task,
    model: route.model,
    prompt: text(options.prompt),
    image_url: text(inputs.image),
    end_image_url: text(inputs["end-image"]),
    duration_s: duration,
    resolution: text(options.resolution),
    aspect_ratio: text(options["aspect-ratio"]),
    audio: options.audio,
    region: text(options.region),
    policy: route.policy,
    providers: route.providers,
    max_cost_usd: remaining,
    cost_policy: costPolicy,
  };
  const { plan, bodies } = await planRoute(
    input,
    { keys: jobs.keys, limits, usage: jobs.usage, now },
    false,
  );
  let offering = plan.selected;
  if (route.fallback || tried.length > 0) {
    const next = nextStep(plan, tried, {
      max_cost_usd: remaining ?? Number.MAX_SAFE_INTEGER,
      max_attempts: routeAttempts(route),
    });
    if (!next.run && tried.length > 0) throw new ConfigError(next.reason);
    offering = next.run ? next.offering : null;
  }
  const candidate = plan.candidates.find((c) => c.offering === offering);
  const body = offering ? bodies.get(offering) : undefined;
  if (!candidate || !body) throw noRouteError(plan);
  return { candidate, body };
}
