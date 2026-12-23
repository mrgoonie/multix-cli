/**
 * What each routed provider's API guarantees about a submitted request
 * (runtime-neutral). This is the evidence behind the fallback gate: a second
 * provider may be tried only after a refusal the first one documents (or
 * proves by its status) as "nothing was accepted". Read from the provider's
 * own documentation on `checked`. `null` means the provider documents nothing.
 */

import type { RouteProvider } from "./route-types.js";

export interface ProviderConformance {
  provider: RouteProvider;
  /** A documented key that makes a repeated submit safe; null = none documented. */
  idempotency: string | null;
  status: string;
  cancellation: string;
  /** What the provider says about charging failed work. */
  failed_charge: string;
  /** Statuses of the submit request itself after which no job exists; any other one stops the run. */
  refusal_statuses: readonly number[];
  /** What a submit without a clear answer may have done. */
  ambiguous: string;
  /** Whether a definitive refusal here may lead to a try on another route. */
  fallback_from: boolean;
  sources: readonly string[];
  checked: string;
}

export const PROVIDER_CONFORMANCE: Readonly<Record<RouteProvider, ProviderConformance>> = {
  fal: {
    provider: "fal",
    idempotency: null,
    status: "Queue status and result by request_id",
    cancellation: "Queued requests are removed; one in progress may still complete",
    failed_charge:
      "HTTP 5xx is never charged; an HTTP 422 on the result may be charged when a runner spent GPU time",
    refusal_statuses: [400, 401, 403, 404, 422, 429],
    ambiguous: "A submit without an answer may be queued, and fal retries queued requests itself",
    fallback_from: true,
    sources: [
      "https://fal.ai/docs/documentation/model-apis/faq.md",
      "https://fal.ai/docs/documentation/model-apis/inference/queue.md",
      "https://fal.ai/docs/documentation/model-apis/inference/reliability.md",
    ],
    checked: "2026-12-23",
  },
  atlas: {
    provider: "atlas",
    idempotency: null,
    status: "Prediction status and result by id",
    cancellation: "None documented",
    failed_charge: "Failed tasks are not charged; the reserved amount is released",
    refusal_statuses: [400, 401, 402, 403, 404, 429, 451],
    ambiguous:
      "A submit that timed out may have been accepted; Atlas warns that a blind retry can bill a second job",
    fallback_from: true,
    sources: [
      "https://www.atlascloud.ai/docs/errors",
      "https://www.atlascloud.ai/docs/billing/refunds",
      "https://www.atlascloud.ai/docs/predictions",
    ],
    checked: "2026-12-23",
  },
  wavespeed: {
    provider: "wavespeed",
    idempotency: null,
    status: "Prediction status and result by id; recent predictions can be listed",
    cancellation: "Predictions can end as cancelled; a charge after a cancel is not documented",
    failed_charge: "Failed requests and system errors are refunded automatically",
    refusal_statuses: [400, 401, 403, 404, 429],
    ambiguous:
      "A 5xx answer or a dropped connection may have created and billed a task; WaveSpeedAI says not to resubmit automatically",
    fallback_from: true,
    sources: [
      "https://wavespeed.ai/docs/errors-retries-timeouts.md",
      "https://wavespeed.ai/docs/refund-policy.md",
    ],
    checked: "2026-12-23",
  },
};
