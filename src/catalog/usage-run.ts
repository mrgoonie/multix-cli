/**
 * One recorded run reduced to what usage counting reads: identity, outcome,
 * operation, cost receipt and counts. This is the form a multix server keeps
 * and `multix catalog usage --remote` reads back, so the CLI and the server
 * count the same runs with the same code (usage-aggregate.ts).
 *
 * It carries no prompt, argv, path, URL, error text or key. Every string is
 * checked against a narrow pattern; anything else is dropped.
 *
 * Runtime-neutral.
 */

import type { CostReceipt, CostRole, CostStatus } from "../budget/cost-receipt.js";
import { isNoSpend } from "../budget/cost-receipt.js";
import { type LedgerRun, receiptOf } from "./usage-aggregate.js";

export const USAGE_RUNS_SCHEMA = "multix.usage-runs/v1";

export interface UsageRunCost {
  operation_id: string;
  role: CostRole;
  status: CostStatus;
  /** When the receipt was written; default: the end of the run. */
  at?: string;
  actual_usd?: number;
  actual_source?: string;
  credits?: number;
  estimate_usd?: number;
}

export interface UsageRun {
  /** History id of a CLI run (`h_…`), or the job id of a server run. */
  id: string;
  ts: string;
  duration_ms: number;
  command: string;
  provider: string;
  /** The model the provider reported running; absent when it reported none. */
  model?: string;
  ok: boolean;
  error_code?: string;
  /** Number of output files. */
  outputs: number;
  http_requests?: number;
  provider_ids?: string[];
  job?: { id: string; attempt: number };
  cost_usd?: number;
  credits?: number;
  cost?: UsageRunCost;
}

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const NAME_RE = /^[A-Za-z0-9._:/@+ -]{1,200}$/;
const CODE_RE = /^[A-Z0-9_]{1,64}$/;
const SOURCES: readonly string[] = [
  "provider_reported",
  "computed_from_usage",
  "list_price",
  "no_request",
  "refused",
];
const ROLES: readonly string[] = ["charge", "observation", "none"];
const STATUSES: readonly string[] = ["settled", "computed", "uncertain", "unknown"];
const MAX_PROVIDER_IDS = 20;
/** A run saves far fewer files; a larger count is not worth trusting. */
const MAX_OUTPUTS = 1000;
const MAX_TIME = Date.UTC(10_000, 0, 1) - 1;

const name = (v: unknown): string | undefined =>
  typeof v === "string" && NAME_RE.test(v) && !v.includes("://") ? v : undefined;
const amount = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
const count = (v: unknown): number | undefined =>
  Number.isInteger(v) && (v as number) >= 0 ? (v as number) : undefined;
/** A time Date can write as a plain ISO date (1970 to year 9999). */
const inRange = (ms: number): boolean => ms >= 0 && ms <= MAX_TIME;
const time = (v: unknown): string | undefined =>
  typeof v === "string" && inRange(Date.parse(v)) ? new Date(v).toISOString() : undefined;

function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function parseCost(value: unknown): UsageRunCost | undefined {
  if (!value || typeof value !== "object") return undefined;
  const c = value as Record<string, unknown>;
  const operation_id = name(c.operation_id);
  if (!operation_id || !ROLES.includes(String(c.role)) || !STATUSES.includes(String(c.status))) {
    return undefined;
  }
  return defined({
    operation_id,
    role: c.role as CostRole,
    status: c.status as CostStatus,
    at: time(c.at),
    actual_usd: amount(c.actual_usd),
    actual_source: SOURCES.includes(String(c.actual_source)) ? String(c.actual_source) : undefined,
    credits: amount(c.credits),
    estimate_usd: amount(c.estimate_usd),
  });
}

/** Read an untrusted run; undefined when a required field is missing or malformed. */
export function parseUsageRun(value: unknown): UsageRun | undefined {
  if (!value || typeof value !== "object") return undefined;
  const r = value as Record<string, unknown>;
  const ts = time(r.ts);
  const command = name(r.command);
  const provider = name(r.provider);
  const duration_ms = amount(r.duration_ms);
  if (typeof r.id !== "string" || !ID_RE.test(r.id) || !ts || !command || !provider) {
    return undefined;
  }
  if (duration_ms === undefined || typeof r.ok !== "boolean") return undefined;
  // The end of the run is used as a date (toLedgerRun), so it must be one.
  if (!inRange(Date.parse(ts) + duration_ms)) return undefined;
  const ids = Array.isArray(r.provider_ids)
    ? r.provider_ids.flatMap((id) => name(id) ?? []).slice(0, MAX_PROVIDER_IDS)
    : [];
  const job = r.job as Record<string, unknown> | undefined;
  const jobId = name(job?.id);
  return defined({
    id: r.id,
    ts,
    duration_ms,
    command,
    provider,
    model: name(r.model),
    ok: r.ok,
    error_code:
      typeof r.error_code === "string" && CODE_RE.test(r.error_code) ? r.error_code : undefined,
    outputs: Math.min(count(r.outputs) ?? 0, MAX_OUTPUTS),
    http_requests: count(r.http_requests),
    provider_ids: ids.length ? ids : undefined,
    job: jobId ? { id: jobId, attempt: Math.max(1, count(job?.attempt) ?? 1) } : undefined,
    cost_usd: amount(r.cost_usd),
    credits: amount(r.credits),
    cost: parseCost(r.cost),
  });
}

/** A ledger entry as a run; undefined for dry runs, estimates and malformed entries. */
export function toUsageRun(e: LedgerRun): UsageRun | undefined {
  if (e.dry_run || e.estimate_only) return undefined;
  const c = e.cost;
  return parseUsageRun({
    id: e.id,
    ts: e.ts,
    duration_ms: e.duration_ms,
    command: e.command,
    provider: e.provider,
    model: e.model_resolved,
    ok: e.ok,
    error_code: e.error?.code,
    outputs: e.outputs?.length ?? 0,
    http_requests: e.http?.requests,
    provider_ids: e.provider_ids,
    job: e.job,
    cost_usd: e.usage?.cost_usd,
    credits: e.usage?.credits,
    cost: c && {
      operation_id: c.operation_id,
      role: c.role,
      status: c.status,
      at: c.at,
      actual_usd: c.actual_usd,
      actual_source: c.actual_source,
      credits: c.provider_reported?.credits,
      estimate_usd: c.estimate?.expected_usd,
    },
  });
}

/** A run as the ledger entry it came from, with only the fields usage counting reads. */
export function toLedgerRun(r: UsageRun): LedgerRun {
  const c = r.cost;
  const usage = defined({ cost_usd: r.cost_usd, credits: r.credits });
  const cost: CostReceipt | undefined = c && {
    schema: "multix.cost/v1",
    operation_id: c.operation_id,
    role: c.role,
    status: c.status,
    currency: "USD",
    ...(c.estimate_usd !== undefined
      ? {
          estimate: {
            status: "estimated",
            low_usd: null,
            expected_usd: c.estimate_usd,
            high_usd: null,
            upper_bound: "none",
          },
        }
      : {}),
    provider_reported: { cost_usd: null, credits: c.credits ?? null },
    actual_usd: c.actual_usd ?? null,
    actual_source: (c.actual_source ?? null) as CostReceipt["actual_source"],
    variance_usd: null,
    at: c.at ?? new Date(Date.parse(r.ts) + r.duration_ms).toISOString(),
  };
  return {
    id: r.id,
    ts: r.ts,
    duration_ms: r.duration_ms,
    command: r.command,
    provider: r.provider,
    model_resolved: r.model ?? null,
    ok: r.ok,
    ...(r.job ? { job: r.job } : {}),
    ...(r.error_code ? { error: { code: r.error_code } } : {}),
    outputs: Array.from({ length: r.outputs }),
    ...(Object.keys(usage).length ? { usage } : {}),
    ...(r.http_requests !== undefined ? { http: { requests: r.http_requests } } : {}),
    ...(r.provider_ids ? { provider_ids: r.provider_ids } : {}),
    ...(cost ? { cost } : {}),
  };
}

/** From a machine's ledger, here or synced, not recorded by the server itself. */
const isMachineRun = (r: LedgerRun) => r.id.startsWith("h_");

/**
 * Ledger entries in which no machine lowers a cost a server recorded. A run
 * from a machine's ledger is that machine's word, so for an operation the
 * server submitted itself, a machine's status read may raise what the server
 * knows but never lower it; the usage ledger counts the same way.
 */
function keepServerCosts(entries: readonly LedgerRun[]): LedgerRun[] {
  const operation = (e: LedgerRun, receipt: CostReceipt) => `${e.provider}|${receipt.operation_id}`;
  interface Known {
    charge: boolean;
    read: boolean;
    credits: boolean;
    usd: number;
    /** The highest cost a machine's read claims. */
    claimed: number;
  }
  const own = new Map<string, Known>();
  for (const e of entries) {
    const receipt = isMachineRun(e) ? undefined : receiptOf(e);
    if (!receipt || isNoSpend(receipt)) continue;
    const key = operation(e, receipt);
    const op = own.get(key) ?? { charge: false, read: false, credits: false, usd: 0, claimed: 0 };
    if (receipt.role === "charge") op.charge = true;
    // A read of the server's own settles the operation, whatever its submit reported.
    if (receipt.role === "observation" && receipt.actual_usd !== null) op.read = true;
    else op.usd += receipt.actual_usd ?? 0;
    if (receipt.provider_reported.credits !== null) op.credits = true;
    own.set(key, op);
  }
  const machineRead = (e: LedgerRun) => {
    const receipt = isMachineRun(e) ? receiptOf(e) : undefined;
    const op = receipt?.role === "observation" ? own.get(operation(e, receipt)) : undefined;
    return receipt && op ? { receipt, op, usd: receipt.actual_usd ?? 0 } : undefined;
  };
  for (const e of entries) {
    const read = machineRead(e);
    if (read) read.op.claimed = Math.max(read.op.claimed, read.usd);
  }
  return entries.map((e) => {
    const read = machineRead(e);
    if (!read) return e;
    const { receipt, op, usd } = read;
    const raises = !op.read && usd > 0 && (!op.charge || (usd >= op.usd && usd === op.claimed));
    if (raises && !op.credits) return e;
    return {
      ...e,
      cost: {
        ...receipt,
        ...(raises ? {} : { status: "unknown", actual_usd: null, actual_source: null }),
        provider_reported: {
          cost_usd: raises ? receipt.provider_reported.cost_usd : null,
          credits: op.credits ? null : receipt.provider_reported.credits,
        },
      },
    };
  });
}

/** A server's runs as ledger entries, counted as its usage ledger counts them. */
export const serverLedger = (runs: readonly UsageRun[]): LedgerRun[] =>
  keepServerCosts(runs.map(toLedgerRun));

/**
 * Local ledger entries with the runs a server recorded. A run synced from this
 * ledger is the same run and is taken once, from here; other runs of the same
 * operation stay, and aggregateUsage counts that operation once by its
 * operation id. A local status read of a server job cannot lower its cost either.
 */
export function mergeRemoteRuns(
  local: readonly LedgerRun[],
  remote: readonly UsageRun[],
): { entries: LedgerRun[]; added: number; duplicates: number } {
  const seen = new Set(local.map((e) => e.id));
  const added: LedgerRun[] = [];
  for (const run of remote) {
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    added.push(toLedgerRun(run));
  }
  return {
    entries: keepServerCosts([...local, ...added]).sort(
      (a, b) => Date.parse(a.ts) - Date.parse(b.ts),
    ),
    added: added.length,
    duplicates: remote.length - added.length,
  };
}
