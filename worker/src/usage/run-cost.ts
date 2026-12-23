/**
 * What one finished run cost, decided from the CLI's own cost receipt
 * (`multix.cost/v1`, src/budget/cost-receipt.ts). Runs of an older CLI carry
 * no receipt; then the provider-reported usage and the pre-flight price are
 * all there is. A cost nobody measured stays null: an estimate is marked as
 * one, and a run that may or may not have been billed is `uncertain`.
 */

import type { CompactReceipt, CostRole, CostStatus } from "../../../src/budget/cost-receipt.js";
import type { ChargeState, CostProvenance } from "./usage-types.js";

/** The part of a cost receipt the ledger keeps; sent by the job container and `history sync`. */
export type RunCost = CompactReceipt;

/** Price of a job before it starts (jobs/run-price.ts). */
export interface RunPrice {
  /** The command cannot bill: no provider key, a free quote or a status read. */
  free: boolean;
  expectedUsd: number | null;
  /** What a budget holds for the job: the high end; null when there is no trusted price. */
  holdUsd: number | null;
  /** `proven`: the high end is a ceiling; `estimated`: the job may cost more. */
  upperBound: "proven" | "estimated" | "none";
  rateId?: string;
  rateSource?: string;
  rateDate?: string;
}

export interface CostOutcome {
  operationId: string | null;
  role: CostRole;
  charge: ChargeState;
  provenance: CostProvenance;
  reportedUsd: number | null;
  reportedCredits: number | null;
  estimatedUsd: number | null;
  rateSource: string | null;
  rateVersion: string | null;
  rateDate: string | null;
}

const ROLES: readonly CostRole[] = ["charge", "observation", "none"];
const STATUSES: readonly CostStatus[] = ["settled", "computed", "uncertain", "unknown"];
const OPERATION_ID_RE = /^[A-Za-z0-9._:/@-]{1,200}$/;
const LABEL_RE = /^[A-Za-z0-9._:/ -]{1,128}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

const usd = (n: unknown): number | null =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;

/** A label safe to store: rate ids and fixed source names; a URL keeps only origin and path. */
function label(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.split(/[?#]/)[0] ?? "";
  return LABEL_RE.test(text) ? text : null;
}

/** Read an untrusted receipt; undefined when it is missing or malformed. */
export function parseRunCost(value: unknown): RunCost | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.operation_id !== "string" || !OPERATION_ID_RE.test(raw.operation_id)) {
    return undefined;
  }
  if (!ROLES.includes(raw.role as CostRole) || !STATUSES.includes(raw.status as CostStatus)) {
    return undefined;
  }
  const out: RunCost = {
    operation_id: raw.operation_id,
    role: raw.role as CostRole,
    status: raw.status as CostStatus,
  };
  for (const key of ["actual_usd", "credits", "estimate_usd"] as const) {
    const n = usd(raw[key]);
    if (n !== null) out[key] = n;
  }
  for (const key of ["actual_source", "rate_id", "rate_source"] as const) {
    const text = label(raw[key]);
    if (text !== null) out[key] = text;
  }
  if (typeof raw.rate_checked === "string" && DATE_RE.test(raw.rate_checked)) {
    out.rate_checked = raw.rate_checked.slice(0, 10);
  }
  if (typeof raw.at === "string" && Number.isFinite(Date.parse(raw.at))) out.at = raw.at;
  return out;
}

export interface RunFacts {
  succeeded: boolean;
  /** Undefined when unknown: whether the run can have sent a provider request. */
  reachedProvider: boolean | undefined;
  /** From the run's usage summary, for a CLI that writes no receipt. */
  usageUsd: number | null;
  usageCredits: number | null;
  cost?: RunCost;
  price?: RunPrice;
}

const NO_RATE = { rateSource: null, rateVersion: null, rateDate: null };

export function costOutcome(run: RunFacts): CostOutcome {
  const { cost, price } = run;
  const base: CostOutcome = {
    operationId: cost?.operation_id ?? null,
    role: cost?.role ?? "charge",
    charge: "no_charge",
    provenance: "unknown",
    reportedUsd: null,
    reportedCredits: cost?.credits ?? run.usageCredits,
    estimatedUsd: null,
    ...NO_RATE,
  };
  // Nothing was sent, or the provider refused every request: proven not billed.
  if (cost?.actual_source === "no_request" || cost?.actual_source === "refused") {
    return { ...base, role: "none" };
  }
  const reported = (value: number, charge: ChargeState): CostOutcome => ({
    ...base,
    charge,
    provenance: "provider_reported",
    reportedUsd: value,
  });
  if (cost?.role === "none") return base;
  if (cost?.role === "observation") {
    // A status read starts no paid work; a figure it carries belongs to its operation.
    const value = cost.status === "settled" ? usd(cost.actual_usd) : null;
    return value === null ? base : reported(value, "no_charge");
  }
  const estimated = (value: number, rate: Partial<CostOutcome>): CostOutcome => ({
    ...base,
    charge: "charged",
    provenance: "estimated",
    estimatedUsd: value,
    ...rate,
  });
  if (cost?.status === "settled" && cost.actual_usd !== undefined) {
    return reported(cost.actual_usd, "charged");
  }
  if (cost?.status === "computed" && cost.actual_usd !== undefined) {
    return estimated(cost.actual_usd, {
      rateSource: cost.actual_source ?? null,
      rateVersion: cost.rate_id ?? price?.rateId ?? null,
      rateDate: cost.rate_checked ?? price?.rateDate ?? null,
    });
  }
  if (cost?.status === "uncertain") return { ...base, charge: "uncertain" };
  if (!cost) {
    if (run.usageUsd !== null) return reported(run.usageUsd, "charged");
    if (price?.free || run.reachedProvider === false) return { ...base, role: "none" };
  }
  if (!run.succeeded) return { ...base, charge: "uncertain" };
  // The provider reported nothing: fall back to the price quoted before the run, marked as such.
  if (price && price.expectedUsd !== null) {
    return estimated(price.expectedUsd, {
      rateSource: price.rateSource ?? "preflight",
      rateVersion: price.rateId ?? null,
      rateDate: price.rateDate ?? null,
    });
  }
  if (cost?.estimate_usd !== undefined) {
    return estimated(cost.estimate_usd, {
      rateSource: cost.rate_source ?? "preflight",
      rateVersion: cost.rate_id ?? null,
      rateDate: cost.rate_checked ?? null,
    });
  }
  return { ...base, charge: "charged" };
}
