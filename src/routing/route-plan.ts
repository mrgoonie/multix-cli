/**
 * The route planner (runtime-neutral, pure): from one portable request it
 * lists every verified provider route, excludes those that cannot serve it
 * exactly, prices the rest with the shared estimator and orders the approved
 * ones under the caller's policy. It never picks another model or tier, lowers
 * a resolution, drops sound or uses a provider the caller did not approve. The
 * same inputs always give the same plan, and nothing is ever sent from here.
 */

import {
  type CommandDefaults,
  type CostPolicy,
  checkBudget,
  estimateCommand,
} from "../budget/command-cost.js";
import type { CostEstimate } from "../budget/cost-estimate.js";
import { assertFalKlingInput, klingPreviewEndpoint } from "../budget/kling-preview-cost.js";
import { MIN_OPERATIONS } from "../catalog/recommend.js";
import {
  MIN_SHARED_RATINGS,
  type SharedRating,
  summarizeShared,
} from "../catalog/shared-reviews.js";
import { BudgetError, ConfigError, type MultixError, ValidationError } from "../core/errors.js";
import {
  PORTABLE_MODELS,
  type PortableModel,
  type PortableRoute,
  isRemoteMedia,
  offeringId,
  portableModel,
  routeCommand,
} from "./route-models.js";
import {
  type ExcludedRoute,
  ROUTE_NOTE,
  ROUTE_PROVIDERS,
  ROUTE_SCHEMA,
  type RouteBody,
  type RouteCandidate,
  type RouteConfig,
  type RouteEvidence,
  type RoutePlan,
  type RoutePolicy,
  type RoutePrice,
  type RouteProvider,
  type RouteRequest,
} from "./route-types.js";

export interface PlanInput {
  request: RouteRequest;
  policy?: RoutePolicy;
  /** Providers a routed run may use, in the caller's order of preference. */
  approved?: readonly RouteProvider[];
  /** Whether the caller has the provider's key. */
  ready: (provider: RouteProvider) => boolean;
  max_cost_usd?: number;
  cost_policy?: CostPolicy;
  evidence?: readonly RouteEvidence[];
  /** Team and public ratings; pass them only when the caller asked for review signals. */
  shared?: readonly SharedRating[];
  /** A limit of the place that runs it (server caps, model allowlist): the reason, or undefined. */
  restrict?: (route: PortableRoute, config: RouteConfig) => string | undefined;
  /** Fresher price inputs than the shipped cards (the CLI's live Atlas 3D list). */
  priceDefaults?: (route: PortableRoute) => CommandDefaults;
  /** Only compare routes: the prompt and the image may be left out. */
  advisory?: boolean;
  /** Portable models (tests); defaults to the shipped ones. */
  models?: readonly PortableModel[];
  at?: Date;
}

export interface BuiltPlan {
  plan: RoutePlan;
  /** The body of each candidate, by offering. */
  bodies: ReadonlyMap<string, RouteBody>;
}

const list = (values: readonly string[]) => values.join(", ");

/** The request with every default filled in, or why no route can serve it. */
export function resolveConfig(
  model: PortableModel,
  req: RouteRequest,
  advisory = false,
): RouteConfig {
  const fail = (message: string): never => {
    throw new ValidationError(message);
  };
  if (!model.tasks.includes(req.task)) {
    fail(`${model.id} does not serve ${req.task}; it serves ${list(model.tasks)}`);
  }
  if (req.image_urls !== undefined) {
    const endpoint = klingPreviewEndpoint(model.routes.find((r) => r.from === "references")?.model);
    if (req.task !== "image-to-video" || !endpoint)
      return fail(`${model.id} does not support image_urls for ${req.task}`);
    if (req.image || req.end_image) fail("Reference images cannot be combined with exact frames");
    assertFalKlingInput(endpoint, {
      prompt: req.prompt ?? (advisory ? "@Image1" : undefined),
      image_urls: req.image_urls,
    });
    if (req.image_urls.some((url) => !/^https:\/\//i.test(url)))
      fail("image_urls needs ordered HTTPS URLs");
  } else if (req.task === "image-to-video" && !req.image && !advisory) {
    fail("image-to-video needs an image");
  }
  if (req.task === "video" && req.image) fail("An image makes this image-to-video");
  if (req.end_image && !req.image) fail("An end image needs a first image");
  if (req.task === "3d") {
    const inputs = [req.image, req.prompt?.trim()].filter(Boolean).length;
    if (inputs > 1 || (inputs === 0 && !advisory)) {
      fail(`${model.id} needs either a prompt or an image`);
    }
    if (req.end_image) fail("A 3D model takes one image");
  } else if (!req.prompt?.trim() && !advisory) {
    fail(`${model.id} needs a prompt`);
  }
  if (model.prompt_max !== undefined && (req.prompt?.length ?? 0) > model.prompt_max) {
    fail(`The prompt is longer than ${model.prompt_max} characters`);
  }
  const config: RouteConfig = {};
  if (model.duration) {
    const { min, max } = model.duration;
    const s = req.duration_s ?? model.duration.default;
    if (!Number.isInteger(s) || s < min || s > max) {
      fail(`${model.id} takes a duration of ${min} to ${max} whole seconds, not ${s}`);
    }
    config.duration_s = s;
  } else if (req.duration_s !== undefined) fail(`${model.id} has no duration`);
  if (model.resolutions) {
    const r = req.resolution?.toLowerCase() ?? model.resolutions.default;
    if (!model.resolutions.values.includes(r)) {
      fail(`${model.id} offers ${list(model.resolutions.values)}, not ${r}`);
    }
    config.resolution = r;
  } else if (req.resolution !== undefined) {
    fail(`${model.id} has no resolution setting: its tier fixes it. Leave resolution out`);
  }
  const ratio = req.aspect_ratio;
  if ((req.task === "video" || req.image_urls) && model.aspect_ratios) {
    const a = ratio ?? model.aspect_ratios.default;
    if (!model.aspect_ratios.values.includes(a)) {
      fail(`${model.id} offers ${list(model.aspect_ratios.values)}, not ${a}`);
    }
    config.aspect_ratio = a;
  } else if (ratio !== undefined) {
    fail(
      req.task === "image-to-video"
        ? "The image sets the aspect ratio; leave aspect_ratio out"
        : `${model.id} has no aspect ratio`,
    );
  }
  if (model.audio?.control === "switch") config.audio = req.audio ?? model.audio.default;
  else if (req.audio !== undefined) {
    fail(
      model.audio
        ? `${model.id} has no sound switch on any provider, so sound ${req.audio ? "on" : "off"} cannot be promised`
        : `${model.id} makes no sound`,
    );
  }
  return config;
}

function priceOf(estimate: CostEstimate): RoutePrice {
  if (estimate.status !== "estimated" || estimate.high_usd === null) {
    return {
      status: "unknown",
      usd: null,
      upper_bound: "none",
      reason: estimate.detail ?? estimate.reason ?? "no price on file",
    };
  }
  return {
    status: "priced",
    usd: estimate.high_usd,
    upper_bound: estimate.upper_bound === "proven" ? "proven" : "estimated",
    ...(estimate.rate
      ? { source: estimate.rate.source, last_checked: estimate.rate.last_checked }
      : {}),
    ...(estimate.assumptions.length ? { notes: estimate.assumptions } : {}),
  };
}

/** The estimator's defaults for a route: its model and body, uploads shown as set. */
export function estimateRoute(
  route: PortableRoute,
  body: RouteBody,
  extra: CommandDefaults = {},
): CostEstimate {
  const files = Object.fromEntries(
    Object.keys(body.files ?? {}).map((field) => [field, "<uploaded file>"]),
  );
  const input = { ...body.input, ...files };
  return estimateCommand(
    routeCommand(route.provider),
    {},
    { ...extra, model: route.model, falInput: input, atlasInput: input },
  );
}

function budgetProblem(estimate: CostEstimate, max: number, policy: CostPolicy) {
  try {
    checkBudget(estimate, max, policy);
    return undefined;
  } catch (error) {
    if (error instanceof BudgetError) return error.message;
    throw error;
  }
}

/** The policy's value for one candidate (lower is better), or why it has none. */
function score(
  c: RouteCandidate,
  policy: RoutePolicy,
  costPolicy: CostPolicy,
  priority: number,
): { value: number; reason: string } | { reason: string } {
  const e = c.evidence;
  if (policy === "priority") {
    return priority >= 0
      ? { value: priority, reason: `number ${priority + 1} in your provider order` }
      : { reason: "not in your provider order" };
  }
  if (policy === "price") {
    if (c.price.usd === null)
      return { reason: `not ranked by price: ${c.price.reason ?? "its price is unknown"}` };
    if (c.price.upper_bound !== "proven" && costPolicy !== "estimate") {
      return {
        reason: "its price is an estimate, not a verified one; cost policy estimate would rank it",
      };
    }
    return { value: c.price.usd, reason: `$${c.price.usd} for this request` };
  }
  if (e.sample !== "enough") {
    return {
      reason: `${e.operations} run${e.operations === 1 ? "" : "s"} seen; ${policy} needs at least ${MIN_OPERATIONS}`,
    };
  }
  if (policy === "latency") {
    return e.p95_s === null
      ? { reason: "no finished run has a measured time" }
      : { value: e.p95_s, reason: `p95 ${e.p95_s} s over ${e.operations} runs` };
  }
  return e.success_rate === null
    ? { reason: "no finished run to measure" }
    : {
        value: -e.success_rate,
        reason: `${e.completed} of ${e.operations} runs succeeded`,
      };
}

/** Plan one request. Throws ValidationError when no provider could take it as given. */
export function planRoutes(input: PlanInput): BuiltPlan {
  const models = input.models ?? PORTABLE_MODELS;
  const { request } = input;
  const model = portableModel(request.model, models);
  if (!model) {
    throw new ValidationError(
      `No portable model "${request.model}". Routing knows ${list(models.map((m) => m.id))}. To run one exact provider model, name it as <provider>:<model> without routing.`,
    );
  }
  const config = resolveConfig(model, request, input.advisory);
  const policy = input.policy ?? "priority";
  const costPolicy = input.cost_policy ?? "strict";
  const approved = [...new Set(input.approved ?? [])];
  const max = input.max_cost_usd;
  const excluded: ExcludedRoute[] = [];
  const candidates: RouteCandidate[] = [];
  const bodies = new Map<string, RouteBody>();
  const budgetBlocked = new Map<string, string>();

  // References cannot be dropped by a fallback to text or exact frames.
  const wanted = (r: PortableRoute) =>
    r.task === request.task &&
    (request.image_urls
      ? r.from === "references"
      : !r.from || r.from === (request.image ? "image" : "text"));
  const local = [request.image, request.end_image].some((v) => v && !isRemoteMedia(v));

  for (const route of model.routes.filter(wanted)) {
    const offering = offeringId(route);
    const reasons: string[] = [];
    if (!input.ready(route.provider)) reasons.push(`no ${route.provider} key is set`);
    if (request.region && !route.regions?.includes(request.region)) {
      reasons.push(`the provider does not state that it processes this model in ${request.region}`);
    }
    if (local && !route.uploads) {
      reasons.push(`${route.provider} takes a public URL here, not a local file`);
    }
    const limit = input.restrict?.(route, config);
    if (limit) reasons.push(limit);
    if (reasons.length) {
      excluded.push({ offering, provider: route.provider, model: route.model, reasons });
      continue;
    }
    const body = route.build(request, config);
    bodies.set(offering, body);
    // A prompt-free advisory comparison still has a fixed price per second.
    // Bind every image for this estimate only. The caller provided no prompt to check.
    const priced =
      input.advisory && request.image_urls && request.prompt === undefined
        ? {
            input: {
              ...body.input,
              prompt: request.image_urls.map((_, i) => `@Image${i + 1}`).join(" "),
            },
          }
        : body;
    const estimate = estimateRoute(route, priced, {
      ...input.priceDefaults?.(route),
      ...(input.at ? { at: input.at } : {}),
    });
    const problem = max === undefined ? undefined : budgetProblem(estimate, max, costPolicy);
    if (problem) budgetBlocked.set(offering, problem);
    const seen = input.evidence?.find((e) => e.offering === offering);
    const operations = seen?.operations ?? 0;
    const evidence: RouteCandidate["evidence"] = {
      operations,
      completed: seen?.completed ?? 0,
      success_rate: seen?.success_rate ?? null,
      p50_s: seen?.p50_s ?? null,
      p95_s: seen?.p95_s ?? null,
      cost_per_success_usd: seen?.cost_per_success_usd ?? null,
      ...(seen?.last_at ? { last_at: seen.last_at } : {}),
      sample: operations === 0 ? "none" : operations < MIN_OPERATIONS ? "low" : "enough",
    };
    const summary = input.shared
      ? summarizeShared(input.shared.filter((r) => r.offering === offering))
      : undefined;
    candidates.push({
      offering,
      provider: route.provider,
      model: route.model,
      command: routeCommand(route.provider),
      config,
      verified: { source: route.source, checked: route.checked },
      approved: approved.includes(route.provider),
      price: priceOf(estimate),
      evidence,
      ...(summary
        ? {
            reviews: {
              average: summary.accounts >= MIN_SHARED_RATINGS ? summary.average : null,
              accounts: summary.accounts,
              counted: summary.accounts >= MIN_SHARED_RATINGS,
            },
          }
        : {}),
      reasons: [],
    });
  }

  // Siblings at another tier or version: shown so nobody expects a silent swap.
  for (const other of models) {
    if (other.id === model.id || other.line !== model.line) continue;
    for (const route of other.routes.filter(wanted)) {
      excluded.push({
        offering: offeringId(route),
        provider: route.provider,
        model: route.model,
        reasons: [`a different model or tier (${other.id}); never a substitute for ${model.id}`],
      });
    }
  }

  const priorityOf = (c: RouteCandidate) => approved.indexOf(c.provider);
  const scored = candidates.map((c) => ({
    c,
    s: score(c, policy, costPolicy, priorityOf(c)),
  }));
  const sortValue = (s: ReturnType<typeof score>) =>
    "value" in s ? s.value : Number.POSITIVE_INFINITY;
  const last = Number.MAX_SAFE_INTEGER;
  scored.sort(
    (a, b) =>
      (sortValue(a.s) === sortValue(b.s) ? 0 : sortValue(a.s) - sortValue(b.s)) ||
      // Ties: the caller's order, then the cheaper known price, then the name.
      (a.c.approved ? priorityOf(a.c) : last) - (b.c.approved ? priorityOf(b.c) : last) ||
      (a.c.price.usd ?? last) - (b.c.price.usd ?? last) ||
      a.c.offering.localeCompare(b.c.offering),
  );
  const order: string[] = [];
  let rank = 0;
  for (const { c, s } of scored) {
    c.reasons.push(s.reason);
    if ("value" in s) c.rank = ++rank;
    if (!c.approved) c.reasons.push(`${c.provider} is not in your approved providers`);
    const blocked = budgetBlocked.get(c.offering);
    if (blocked) c.reasons.push(blocked);
    if (c.rank !== undefined && c.approved && !blocked) order.push(c.offering);
  }

  const selected = order[0] ?? null;
  const plan: RoutePlan = {
    schema: ROUTE_SCHEMA,
    model: model.id,
    task: request.task,
    config,
    policy,
    cost_policy: costPolicy,
    max_cost_usd: max ?? null,
    approved_providers: approved,
    candidates: scored.map(({ c }) => c),
    excluded: excluded.sort((a, b) => a.offering.localeCompare(b.offering)),
    order,
    selected,
    explanation: explain(
      scored.map(({ c }) => c),
      order,
      policy,
      approved,
    ),
    note: ROUTE_NOTE,
  };
  return { plan, bodies };
}

function explain(
  candidates: RouteCandidate[],
  order: string[],
  policy: RoutePolicy,
  approved: readonly RouteProvider[],
): string[] {
  if (candidates.length === 0) {
    return ["No provider can serve this exact request here; see excluded for each reason."];
  }
  const out = [
    `${candidates.length} provider${candidates.length === 1 ? "" : "s"} can serve this exact request.`,
  ];
  const first = candidates.find((c) => c.offering === order[0]);
  if (first) {
    out.push(`By ${policy}, ${first.offering} comes first: ${first.reasons[0]}.`);
    return out;
  }
  if (approved.length === 0) {
    out.push("No provider is approved, so nothing would run. Approve the ones you accept.");
  } else {
    out.push(`No approved provider qualifies by ${policy}; each candidate says why.`);
  }
  return out;
}

/** Provider names from a list or a comma-separated string, checked, in order. */
export function parseProviders(value: string | readonly string[] | undefined): RouteProvider[] {
  const names = (typeof value === "string" ? value.split(",") : (value ?? []))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  const unknown = names.filter((n) => !(ROUTE_PROVIDERS as readonly string[]).includes(n));
  if (unknown.length) {
    throw new ValidationError(
      `Unknown route provider ${list(unknown)}; routing knows ${list(ROUTE_PROVIDERS)}`,
    );
  }
  return [...new Set(names)] as RouteProvider[];
}

/**
 * The refusal a routed run gives when no approved route qualifies; nothing was
 * sent. A cap that stopped every approved route is a budget refusal.
 */
export function noRouteError(plan: RoutePlan): MultixError {
  const why = [
    ...plan.candidates.map((c) => `${c.offering}: ${c.reasons.join("; ")}`),
    ...plan.excluded
      .filter((e) => !e.reasons[0]?.startsWith("a different model"))
      .map((e) => `${e.offering}: ${e.reasons.join("; ")}`),
  ];
  const message = `No approved route can run ${plan.model} by ${plan.policy}. ${why.join(" | ")}`;
  const max = plan.max_cost_usd;
  const capped = plan.candidates.filter((c) => c.approved && c.rank !== undefined);
  if (max === null || capped.length === 0) return new ConfigError(message);
  const priced = capped.some(
    (c) =>
      c.price.usd !== null &&
      c.price.usd > max &&
      (c.price.upper_bound === "proven" || plan.cost_policy === "estimate"),
  );
  return new BudgetError(
    `Refusing to run: ${message}`,
    priced ? "BUDGET_EXCEEDED" : "BUDGET_UNPROVEN",
  );
}
