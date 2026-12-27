/**
 * Provider routing for the server: the CLI's planner and fallback gate
 * (src/routing) over the caller's own keys, usage ledger and this server's
 * caps. A plan reads only. A routed run starts ordinary jobs through
 * JobRunner, so every attempt has its own ownership record, budget
 * reservation, receipt and ledger entry, and all attempts share one trace.
 *
 * Fallback happens only inside the call that asked for it, while it waits:
 * once the call has returned, nothing starts another attempt.
 */

import { MultixError, ValidationError } from "../../../src/core/errors.js";
import {
  DEFAULT_ATTEMPTS,
  FALLBACK_FLAG,
  type RouteAttempt,
  nextStep,
  routingOutcome,
} from "../../../src/routing/route-gate.js";
import type { PortableRoute } from "../../../src/routing/route-models.js";
import {
  type BuiltPlan,
  noRouteError,
  parseProviders,
  planRoutes,
} from "../../../src/routing/route-plan.js";
import type {
  RouteBody,
  RouteCandidate,
  RouteConfig,
  RouteEvidence,
  RoutePlan,
  RoutePolicy,
  RouteRequest,
} from "../../../src/routing/route-types.js";
import type { Limits } from "../config.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { type ReviewsContext, sharedRatings } from "../reviews/shared-review-service.js";
import { assertPublicHttpsUrl } from "../url-guard.js";
import type { AccountUsageStub } from "../usage/account-usage.js";
import { parseRunCost } from "../usage/run-cost.js";
import { hasGroupKeys } from "./catalog-view.js";
import { type JobView, isTerminal } from "./job-protocol.js";
import { DEFAULT_WAIT_SECONDS, JobRunner, type JobToolsContext } from "./job-runner.js";
import { type PreparedRun, prepareRun } from "./run-argv-builder.js";
import { assertSpendGuard } from "./run-option-caps.js";

/** The runs a plan counts as evidence: the account's own, this far back. */
export const EVIDENCE_DAYS = 90;

/** What multix_route, multix_route_run and the REST routes accept. */
export interface RouteInput {
  task: RouteRequest["task"];
  model: string;
  prompt?: string;
  image_url?: string;
  image_urls?: string[];
  end_image_url?: string;
  duration_s?: number;
  resolution?: string;
  aspect_ratio?: string;
  audio?: boolean;
  region?: string;
  policy?: RoutePolicy;
  providers?: string[];
  max_cost_usd?: number;
  cost_policy?: "strict" | "estimate";
  reviews?: boolean;
}

export interface RouteRunInput extends RouteInput {
  fallback?: boolean;
  max_attempts?: number;
  wait_seconds?: number;
  project?: string;
}

export interface RouteDeps {
  keys: ProviderKeys;
  limits: Limits;
  /** The account's own ledger; without it a plan has no evidence. */
  usage?: AccountUsageStub;
  /** Why `usage` is absent, when it is not simply missing on this server. */
  noEvidence?: string;
  reviews?: ReviewsContext;
  now?: () => number;
}

export function routeRequest(input: RouteInput): RouteRequest {
  const image = input.image_url && assertPublicHttpsUrl(input.image_url, "image_url");
  const end = input.end_image_url && assertPublicHttpsUrl(input.end_image_url, "end_image_url");
  return {
    task: input.task,
    model: input.model,
    ...(input.prompt ? { prompt: input.prompt } : {}),
    ...(image ? { image } : {}),
    ...(input.image_urls
      ? {
          image_urls: input.image_urls.map((url, i) =>
            assertPublicHttpsUrl(url, `image_urls[${i}]`),
          ),
        }
      : {}),
    ...(end ? { end_image: end } : {}),
    ...(input.duration_s !== undefined ? { duration_s: input.duration_s } : {}),
    ...(input.resolution ? { resolution: input.resolution } : {}),
    ...(input.aspect_ratio ? { aspect_ratio: input.aspect_ratio } : {}),
    ...(input.audio !== undefined ? { audio: input.audio } : {}),
    ...(input.region ? { region: input.region } : {}),
  };
}

/** Why the operator's caps exclude a route for this configuration. */
export function serverRestriction(
  route: PortableRoute,
  config: RouteConfig,
  limits: Limits,
): string | undefined {
  if (limits.uncappedSpend === "deny") return "this server refuses pass-through runs";
  if (config.duration_s !== undefined && config.duration_s > limits.maxVideoSeconds) {
    return `this server allows at most ${limits.maxVideoSeconds} seconds of video`;
  }
  if (config.resolution && !limits.allowedResolutions.includes(config.resolution)) {
    return `this server allows ${limits.allowedResolutions.join(", ")}, not ${config.resolution}`;
  }
  if (
    route.task !== "3d" &&
    limits.allowedVideoModels.length > 0 &&
    !limits.allowedVideoModels.includes(`${route.provider}:${route.model}`)
  ) {
    return "this server does not allow this video model";
  }
  return undefined;
}

/** The account's own runs of each route of the plan, from its ledger. */
async function ledgerEvidence(
  usage: AccountUsageStub,
  offerings: readonly { offering: string; provider: string; model: string }[],
  now: number,
): Promise<RouteEvidence[]> {
  const range = { from: now - EVIDENCE_DAYS * 86_400_000, to: now + 1 };
  return Promise.all(
    offerings.map(async ({ offering, provider, model }) => {
      const filter = { ...range, provider, model };
      const [{ kpis: k }, events] = await Promise.all([
        usage.digest(filter),
        usage.events(filter, null, 1),
      ]);
      const last = events.ok ? events.value.items[0]?.startedAt : undefined;
      const seconds = (ms: number | null) => (ms === null ? null : Math.round(ms / 10) / 100);
      const operations = k.succeeded + k.failed;
      return {
        offering,
        operations,
        completed: k.succeeded,
        success_rate: operations ? Math.round((k.succeeded / operations) * 1000) / 1000 : null,
        p50_s: seconds(k.p50Ms),
        p95_s: seconds(k.p95Ms),
        cost_per_success_usd: k.costPerSucceededRunUsd,
        ...(last ? { last_at: new Date(last).toISOString() } : {}),
      };
    }),
  );
}

/** Plan one request with the caller's keys, evidence and this server's caps; sends nothing. */
export async function planRoute(
  input: RouteInput,
  deps: RouteDeps,
  advisory = true,
): Promise<BuiltPlan> {
  const now = (deps.now ?? Date.now)();
  const base = {
    request: routeRequest(input),
    policy: input.policy,
    approved: parseProviders(input.providers),
    ready: (provider: string) => hasGroupKeys(provider, deps.keys),
    ...(input.max_cost_usd !== undefined ? { max_cost_usd: input.max_cost_usd } : {}),
    // The server's spend guard accepts only a proven price unless the operator turned it off.
    cost_policy:
      deps.limits.uncappedSpend === "allow" ? (input.cost_policy ?? "strict") : ("strict" as const),
    restrict: (route: PortableRoute, config: RouteConfig) =>
      serverRestriction(route, config, deps.limits),
    advisory,
    at: new Date(now),
  };
  // A first pass finds the routes that qualify, so only their evidence is read.
  const first = planRoutes(base);
  const [evidence, shared] = await Promise.all([
    deps.usage
      ? ledgerEvidence(deps.usage, first.plan.candidates, now).catch(() => undefined)
      : undefined,
    input.reviews ? sharedRatings(deps.reviews) : undefined,
  ]);
  const built =
    evidence || shared
      ? planRoutes({ ...base, ...(evidence ? { evidence } : {}), ...(shared ? { shared } : {}) })
      : first;
  if (input.cost_policy === "estimate" && base.cost_policy === "strict") {
    built.plan.explanation.push(
      "This server starts such runs only at a proven price, so cost_policy estimate has no effect here.",
    );
  }
  return built;
}

/** The plan as the tools and the REST API return it. */
export function planView(plan: RoutePlan, deps: RouteDeps): Record<string, unknown> {
  return {
    ...plan,
    evidence_source: deps.usage
      ? `your runs on this server in the last ${EVIDENCE_DAYS} days`
      : `none: ${deps.noEvidence ?? "this server has no usage ledger"}`,
    fallback_available: deps.limits.routeFallback,
  };
}

/** The job a route starts: the provider's pass-through command with the planned body. */
export function prepareRoute(
  candidate: Pick<RouteCandidate, "command" | "model">,
  body: RouteBody,
  limits: Limits,
): PreparedRun {
  return prepareRun(
    {
      command: candidate.command,
      args: [candidate.model],
      options: {
        input: JSON.stringify(body.input),
        ...(body.endpoint ? { type: body.endpoint } : {}),
      },
    },
    limits,
  );
}

/** One finished or still running job, in the fallback gate's terms. */
export function attemptFrom(
  attempt: number,
  candidate: Pick<RouteCandidate, "offering" | "provider" | "model">,
  jobId: string,
  view: Pick<JobView, "status" | "result">,
  capUsd?: number,
): RouteAttempt {
  const run = view.result?.run;
  const { status } = view;
  const receipt = parseRunCost(run?.cost);
  const code =
    status === "timed_out"
      ? "TIMEOUT"
      : status === "canceled"
        ? "CANCELLED"
        : (run?.errorCode ?? "UNKNOWN");
  const failed = isTerminal(status) && status !== "succeeded";
  return {
    attempt,
    offering: candidate.offering,
    provider: candidate.provider,
    model: candidate.model,
    state: status === "succeeded" ? "succeeded" : failed ? "failed" : "running",
    run_id: jobId,
    ...(run?.providerIds?.length ? { provider_ids: run.providerIds } : {}),
    ...(failed
      ? {
          error: {
            code,
            ...(run?.httpStatus !== undefined ? { http_status: run.httpStatus } : {}),
          },
        }
      : {}),
    ...(receipt
      ? {
          receipt: {
            operation_id: receipt.operation_id,
            role: receipt.role,
            status: receipt.status,
            ...(receipt.actual_usd !== undefined ? { actual_usd: receipt.actual_usd } : {}),
            ...(receipt.actual_source ? { actual_source: receipt.actual_source } : {}),
          },
        }
      : {}),
    ...(capUsd !== undefined ? { cap_usd: capUsd } : {}),
  };
}

function assertFallbackAllowed(input: RouteRunInput, jobs: JobToolsContext, limits: Limits): void {
  if (input.max_attempts !== undefined && !input.fallback) {
    throw new ValidationError("max_attempts needs fallback: true");
  }
  if (!input.fallback) return;
  if (!limits.routeFallback) {
    throw new ValidationError(
      `fallback is off on this server: its operator has not set ${FALLBACK_FLAG}=true`,
    );
  }
  if (input.max_cost_usd === undefined) {
    throw new ValidationError("fallback needs max_cost_usd: the cap covers every attempt");
  }
  if (!jobs.usage) {
    throw new ValidationError("fallback needs the usage ledger, which this server does not have");
  }
}

/** Start the planned route; with fallback, the next one after a proven refusal. */
export async function runRoute(
  input: RouteRunInput,
  jobs: JobToolsContext,
  deps: RouteDeps,
): Promise<Record<string, unknown>> {
  assertFallbackAllowed(input, jobs, deps.limits);
  const { plan, bodies } = await planRoute(input, deps, false);
  if (!plan.selected) throw noRouteError(plan);
  const now = jobs.now ?? Date.now;
  const deadline = now() + (input.wait_seconds ?? DEFAULT_WAIT_SECONDS) * 1000;
  const runner = new JobRunner(jobs);
  const traceId = `route-${crypto.randomUUID()}`;
  const maxAttempts = input.fallback ? (input.max_attempts ?? DEFAULT_ATTEMPTS) : 1;
  // Without a cap only one attempt can happen, so the cap never decides anything.
  const cap = input.max_cost_usd ?? Number.MAX_SAFE_INTEGER;
  const attempts: RouteAttempt[] = [];
  let job: Record<string, unknown> = {};
  let stopped = "";

  const start = async (offering: string, attempt: number, remaining?: number): Promise<void> => {
    const candidate = plan.candidates.find((c) => c.offering === offering) as RouteCandidate;
    const prepared = prepareRoute(candidate, bodies.get(offering) as RouteBody, deps.limits);
    assertSpendGuard(prepared.command, prepared.uncappedSpend, deps.limits, remaining);
    const jobId = crypto.randomUUID();
    const wait = Math.max(0, Math.ceil((deadline - now()) / 1000));
    try {
      job = await runner.run(prepared, wait, jobId, { project: input.project, traceId });
    } catch (error) {
      // A refusal before the start (budget, ledger, slots) names itself; nothing ran.
      if (error instanceof MultixError) throw error;
      // The start had no clear answer: the provider may be working on it.
      const status = "starting" as const;
      attempts.push(attemptFrom(attempt, candidate, jobId, { status }, remaining));
      job = {
        job_id: jobId,
        status,
        error: "The job start had no clear answer; read the job before trying again.",
        next: { tool: "multix_job_status", arguments: { job_id: jobId } },
      };
      return;
    }
    const view = await jobs.backend.status(jobId).catch(() => undefined);
    // The job is known from the payload even when this second read fails.
    const seen = view ?? { status: job.status as JobView["status"] };
    attempts.push(attemptFrom(attempt, candidate, jobId, seen, remaining));
  };

  if (!input.fallback) {
    await start(plan.selected, 1, input.max_cost_usd);
    stopped = "Fallback was not asked for.";
  } else {
    for (;;) {
      const step = nextStep(plan, attempts, { max_cost_usd: cap, max_attempts: maxAttempts });
      if (!step.run) {
        stopped = step.reason;
        break;
      }
      if (attempts.length > 0 && now() >= deadline) {
        stopped = "wait_seconds ran out before another route could start.";
        break;
      }
      try {
        await start(step.offering, step.attempt, step.remaining_usd);
      } catch (error) {
        if (attempts.length === 0 || !(error instanceof MultixError)) throw error;
        stopped = `${step.offering} did not start: ${error.message}`;
        break;
      }
    }
  }
  return {
    ...job,
    trace_id: traceId,
    routing: routingOutcome(plan, attempts, {
      fallback: input.fallback === true,
      max_attempts: maxAttempts,
      stopped,
    }),
    plan: planView(plan, deps),
  };
}
