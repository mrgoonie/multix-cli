/**
 * The fallback gate (runtime-neutral): after one attempt of a routed run,
 * may the next route be tried? Only when it is proven that the attempt bought
 * nothing: no request that could start paid work was sent, or the provider
 * refused every one. A timeout, a lost answer, a job that was accepted and then
 * failed, or a charge multix cannot read all stop the run: trying elsewhere
 * could pay twice. The gate never decides on a guess; a missing receipt stops.
 */

import type { CompactReceipt } from "../budget/cost-receipt.js";
import { PROVIDER_CONFORMANCE } from "./provider-conformance.js";
import type { RoutePlan, RouteProvider } from "./route-types.js";

export const DEFAULT_ATTEMPTS = 2;
export const MAX_ATTEMPTS = 3;
/** Server and CLI switch; unset or anything but "true" keeps fallback off. */
export const FALLBACK_FLAG = "MULTIX_ROUTE_FALLBACK";

export const fallbackEnabled = (value: string | undefined): boolean =>
  value?.trim().toLowerCase() === "true";

export type AttemptState = "succeeded" | "failed" | "running";

export interface RouteAttempt {
  attempt: number;
  offering: string;
  provider: RouteProvider;
  model: string;
  state: AttemptState;
  /** Where the run is recorded: a job id on a server, a history id in the CLI. */
  run_id?: string;
  /** Provider ids the attempt saw (a request or prediction id). */
  provider_ids?: string[];
  error?: { code: string; message?: string; http_status?: number };
  receipt?: Pick<CompactReceipt, "operation_id" | "role" | "status"> &
    Partial<Pick<CompactReceipt, "actual_usd" | "actual_source">>;
  /** The most this attempt was allowed to cost. */
  cap_usd?: number;
}

export interface AttemptVerdict {
  /** none: proven $0. known: a charge with an amount. unresolved: may have cost money. */
  charge: "none" | "known" | "unresolved";
  /** USD that counts toward the total cap; null when unresolved. */
  committed_usd: number | null;
  may_fall_back: boolean;
  reason: string;
}

/**
 * Failures another route can answer. Not here on purpose: CONTENT_BLOCKED (a
 * refused prompt is not shopped around), BUDGET_* and CANCELLED (the caller's
 * own stop), and every code that says the outcome is not known.
 */
const RETRYABLE_ELSEWHERE: ReadonlySet<string> = new Set([
  "MISSING_KEY",
  "INVALID_KEY",
  "CONFIG_ERROR",
  "QUOTA_EXCEEDED",
  "RATE_LIMITED",
  "MODEL_NOT_FOUND",
  "NOT_FOUND",
  "PROVIDER_REJECTED",
]);

/**
 * Failures that leave a submit in doubt, but prove nothing more than a
 * provider out of reach when no submit was sent.
 */
const RETRYABLE_UNSENT: ReadonlySet<string> = new Set([
  "NETWORK_ERROR",
  "PROVIDER_UNAVAILABLE",
  "TIMEOUT",
]);

/** What one finished attempt proved about money, and whether the next route may run. */
export function judgeAttempt(attempt: RouteAttempt): AttemptVerdict {
  const receipt = attempt.receipt;
  const source = receipt?.actual_source;
  const settled = receipt?.status === "settled";
  // A failed run whose requests only read (a model list, a schema) submitted nothing.
  const unsent =
    (settled && source === "no_request") ||
    (attempt.state === "failed" &&
      receipt?.role === "observation" &&
      receipt.actual_usd === undefined);
  const nothing = unsent || (settled && source === "refused");
  const amount =
    !nothing && (settled || receipt?.status === "computed") && receipt?.actual_usd !== undefined
      ? receipt.actual_usd
      : undefined;
  const charge: AttemptVerdict["charge"] = nothing
    ? "none"
    : amount !== undefined
      ? "known"
      : "unresolved";
  const committed = nothing ? 0 : (amount ?? null);
  const stop = (reason: string): AttemptVerdict => ({
    charge,
    committed_usd: committed,
    may_fall_back: false,
    reason,
  });
  if (attempt.state === "succeeded") return stop("The run succeeded.");
  if (attempt.state === "running") {
    return stop("The run is still going; read it to its end before starting anything else.");
  }
  if (charge === "unresolved") {
    return stop(
      "The provider may have accepted or charged this run. Check its job or usage page before trying another provider.",
    );
  }
  if (charge === "known") {
    return stop("The provider charged this failed run; multix does not buy it a second time.");
  }
  const code = attempt.error?.code ?? "UNKNOWN";
  if (!RETRYABLE_ELSEWHERE.has(code) && !(unsent && RETRYABLE_UNSENT.has(code))) {
    return stop(`${code} is not a reason to try another provider.`);
  }
  if (source === "refused") {
    const conformance = PROVIDER_CONFORMANCE[attempt.provider];
    const status = attempt.error?.http_status;
    const final =
      conformance.fallback_from &&
      status !== undefined &&
      conformance.refusal_statuses.includes(status);
    if (!final) {
      return stop(
        `${attempt.provider} does not document ${status ? `HTTP ${status}` : "a refusal without a status"} as a final answer.`,
      );
    }
  }
  return {
    charge,
    committed_usd: committed,
    may_fall_back: true,
    reason:
      source === "refused"
        ? "The provider refused the request, so nothing was bought."
        : "Nothing was submitted to the provider.",
  };
}

export interface FallbackLimits {
  max_cost_usd: number;
  max_attempts: number;
}

export type NextStep =
  | { run: true; offering: string; attempt: number; remaining_usd: number }
  | { run: false; reason: string };

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** What every attempt so far committed; null as soon as one is unresolved. */
export function committedUsd(attempts: readonly RouteAttempt[]): number | null {
  let total = 0;
  for (const a of attempts) {
    const { committed_usd } = judgeAttempt(a);
    if (committed_usd === null) return null;
    total += committed_usd;
  }
  return round(total);
}

/** The next route after the attempts made so far, or why the run ends here. */
export function nextStep(
  plan: Pick<RoutePlan, "order" | "candidates" | "cost_policy">,
  attempts: readonly RouteAttempt[],
  limits: FallbackLimits,
): NextStep {
  const last = attempts[attempts.length - 1];
  if (last) {
    const verdict = judgeAttempt(last);
    if (!verdict.may_fall_back) return { run: false, reason: verdict.reason };
  }
  if (attempts.length >= limits.max_attempts) {
    return { run: false, reason: `The limit of ${limits.max_attempts} attempts is reached.` };
  }
  const committed = committedUsd(attempts);
  if (committed === null) {
    return { run: false, reason: "An earlier attempt has no known cost, so no budget remains." };
  }
  const remaining = round(limits.max_cost_usd - committed);
  const tried = new Set(attempts.map((a) => a.offering));
  for (const offering of plan.order) {
    if (tried.has(offering)) continue;
    const price = plan.candidates.find((c) => c.offering === offering)?.price;
    const fits =
      price?.usd != null &&
      price.usd <= remaining &&
      (price.upper_bound === "proven" ||
        (price.upper_bound === "estimated" && plan.cost_policy === "estimate"));
    if (fits)
      return { run: true, offering, attempt: attempts.length + 1, remaining_usd: remaining };
  }
  return { run: false, reason: "No other approved route fits the remaining budget." };
}

export interface RoutingOutcome {
  schema: "multix.route-run/v1";
  policy: string;
  fallback: boolean;
  max_attempts: number;
  attempts: Array<RouteAttempt & { verdict: AttemptVerdict }>;
  committed_usd: number | null;
  stopped: string;
}

export function routingOutcome(
  plan: Pick<RoutePlan, "policy">,
  attempts: readonly RouteAttempt[],
  opts: { fallback: boolean; max_attempts: number; stopped: string },
): RoutingOutcome {
  return {
    schema: "multix.route-run/v1",
    policy: plan.policy,
    fallback: opts.fallback,
    max_attempts: opts.max_attempts,
    attempts: attempts.map((a) => ({ ...a, verdict: judgeAttempt(a) })),
    committed_usd: committedUsd(attempts),
    stopped: opts.stopped,
  };
}
