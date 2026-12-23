/**
 * Shapes of the usage ledger (one per account, usage/account-usage.ts):
 * usage events, budgets, activities and provider balances.
 *
 * Money is USD. A cost nobody measured is `null`, never 0: `provenance`
 * says where a number came from, `charge_state` whether the provider may
 * have charged at all.
 */

import type { HttpPhases } from "../../../src/agent/run-state.js";
import type { RunCost, RunPrice } from "./run-cost.js";

export const USAGE_SCHEMA_VERSION = 1;

/** Where a run came from: the MCP server, the REST API, a CLI history import. */
export type UsageSource = "mcp" | "rest" | "dashboard" | "cli" | "unknown";
export const USAGE_SOURCES: readonly UsageSource[] = ["mcp", "rest", "dashboard", "cli", "unknown"];

export type UsageStatus =
  | "submitted"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "canceled"
  /** Never reached a provider: budget block, no free job slot, container refused. */
  | "rejected";
export const USAGE_STATUSES: readonly UsageStatus[] = [
  "submitted",
  "succeeded",
  "failed",
  "timed_out",
  "canceled",
  "rejected",
];

/** Where a cost number comes from. */
export type CostProvenance = "provider_reported" | "estimated" | "billed" | "unknown";

/**
 * Whether the provider may have charged: `charged` (the run reached the
 * provider and finished), `uncertain` (it reached the provider but ended in
 * failure, timeout or cancel: it may or may not be billed), `no_charge` (it
 * never reached a provider), `pending` (still running).
 */
export type ChargeState = "charged" | "uncertain" | "no_charge" | "pending";

export interface UsageOutput {
  /** File name for remote jobs; extension only for CLI imports. */
  name: string;
  bytes: number;
  mime?: string;
  sha256?: string;
  durationS?: number;
  /** Stored in the account's R2 bucket (remote jobs). */
  stored?: boolean;
}

export interface UsageSpan {
  name: string;
  start: number;
  end: number;
}

export interface UsageEvent {
  id: string;
  schemaVersion: number;
  source: UsageSource;
  clientId: string | null;
  project: string | null;
  traceId: string;
  jobId: string | null;
  historyId: string | null;
  /**
   * The logical operation the run belongs to (submit, status polls and
   * downloads of one provider task share it); null when nobody knows it.
   */
  operationId: string | null;
  command: string;
  /** Task the command serves (capabilities catalogue), e.g. `speech`; null for utilities. */
  task: string | null;
  /** The one scene a `scene render` run worked on; null for every other run. */
  scene: string | null;
  provider: string;
  modelRequested: string | null;
  modelResolved: string | null;
  /** 1, or more when the operation was submitted again. */
  attempt: number;
  status: UsageStatus;
  errorCode: string | null;
  errorReason: string | null;
  startedAt: number;
  runningAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  outputCount: number | null;
  outputBytes: number | null;
  outputs: UsageOutput[];
  providerIds: string[];
  tokensInput: number | null;
  tokensOutput: number | null;
  tokensTotal: number | null;
  tokensThinking: number | null;
  characters: number | null;
  audioSeconds: number | null;
  credits: number | null;
  creditsUnit: string | null;
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  /** Price quoted before the run: expected and high end; `proven` when the high end is a ceiling. */
  quote: { expectedUsd: number; highUsd: number; proven: boolean } | null;
  /** Sum of refunds and corrections recorded against this event. */
  adjustmentUsd: number;
  currency: "USD";
  rateSource: string | null;
  rateVersion: string | null;
  rateEffective: string | null;
  provenance: CostProvenance;
  chargeState: ChargeState;
  /** True when the cost this run reported is counted on another run of the same operation. */
  countedElsewhere: boolean;
  metrics: Record<string, number>;
  spans: UsageSpan[];
  httpRequests: number | null;
  httpErrors: number | null;
  httpMs: number | null;
  createdAt: number;
  updatedAt: number;
}

/** Provider usage as the CLI measured it (src/agent/run-state.ts UsageSummary). */
export interface RunUsage {
  tokens?: { input?: number; output?: number; total?: number; thinking?: number };
  cost_usd?: number;
  credits?: number;
  metrics?: Record<string, number>;
}

/** What the Worker knows when a job is about to start. */
export interface BeginInput {
  jobId: string;
  source: UsageSource;
  clientId?: string;
  project?: string;
  /** Normalised command path, e.g. `gemini image`. */
  command: string;
  /** Command group, which names the provider (`gemini`). */
  provider: string;
  modelRequested?: string;
  /** Groups the runs of one workflow; default: the job itself. */
  traceId?: string;
  price: RunPrice;
  startedAt: number;
  /** Checked with the account's budgets, in the same step that holds the price. */
  limits?: SpendLimit[];
}

/**
 * A ceiling of the caller's own on what a set of runs may cost together, in
 * force besides the account's budgets. It refuses a run without a known price.
 */
export interface SpendLimit {
  /** Shown when a run is refused. */
  name: string;
  limitUsd: number;
  /** Runs of these commands started since `from` (epoch ms), or those of one chain. */
  covers: { commands: string[]; from: number } | { traceId: string; from: number };
}

export type BeginResult =
  | { ok: true; reservedUsd: number | null }
  | { ok: false; reason: "over_budget" | "unknown_price"; message: string; budgetId: string };

/** The final facts of a remote job, sent by its Durable Object (no URLs, no stdout). */
export interface SettleInput {
  jobId: string;
  status: "succeeded" | "failed" | "timed_out" | "canceled";
  createdAt: number;
  runningAt?: number;
  finishedAt: number;
  /** Fixed Worker/container wording, never CLI output. */
  error?: string;
  exitCode: number | null;
  outputs: Array<{ name: string; bytes: number; stored: boolean }>;
  timings?: { inputsMs: number; cliMs: number; uploadMs: number };
  run?: {
    command: string;
    provider: string;
    model?: string;
    /** The model the provider reported running, null when none; absent from an older container. */
    modelResolved?: string | null;
    ok: boolean;
    exitCode: number;
    durationMs: number;
    errorCode?: string;
    usage?: RunUsage;
    http?: { requests: number; errors: number; ms: number; phases?: HttpPhases };
    scene?: string;
    providerIds?: string[];
    /** Provider job of the run and its sends. */
    job?: { id: string; attempt: number };
    /** The CLI's cost receipt; absent from a container older than receipts. */
    cost?: RunCost;
    outputs?: Array<{
      name: string;
      bytes: number;
      mime?: string;
      sha256?: string;
      durationS?: number;
    }>;
  };
  /** Redacted stderr tail; stored only while the account has debug capture on. */
  stderrTail?: string;
}

/** One entry of `multix history sync` (CLI side: src/commands/agent/history-sync.ts). */
export interface CliImportEntry {
  id: string;
  ts: string;
  duration_ms: number;
  version?: string;
  command: string;
  provider: string;
  model?: string;
  /** The model the provider reported running, null when none; absent from an older CLI. */
  model_resolved?: string | null;
  ok: boolean;
  exit_code: number;
  error_code?: string;
  outputs?: Array<{
    ext?: string;
    bytes: number;
    mime?: string;
    sha256?: string;
    duration_s?: number;
  }>;
  usage?: RunUsage;
  http?: { requests: number; errors: number; ms: number; phases?: HttpPhases };
  scene?: string;
  provider_ids?: string[];
  /** Provider job of the run and its sends. */
  job?: { id: string; attempt: number };
  cost?: RunCost;
}

export interface ImportResult {
  accepted: number;
  duplicates: number;
  rejected: Array<{ id: string; reason: string }>;
}

export type BudgetScope = "account" | "project" | "provider" | "model" | "client" | "task";
export const BUDGET_SCOPES: readonly BudgetScope[] = [
  "account",
  "project",
  "provider",
  "model",
  "client",
  "task",
];
export type BudgetPeriod = "day" | "week" | "month" | "custom";
export const BUDGET_PERIODS: readonly BudgetPeriod[] = ["day", "week", "month", "custom"];
/** `alert` only reports; `block` also refuses new Multix jobs that would exceed the limit. */
export type BudgetMode = "alert" | "block";
/** What a blocking budget does with a job whose price is unknown before it runs. */
export type UnknownPricePolicy = "block" | "allow";

export interface BudgetInput {
  name: string;
  scope: BudgetScope;
  /** Required unless scope is `account`. */
  scopeValue?: string;
  period: BudgetPeriod;
  /** Custom window (epoch ms), required for `custom`. */
  windowStart?: number;
  windowEnd?: number;
  limitUsd: number;
  mode: BudgetMode;
  /** USD held per job whose price is unknown before it runs. */
  reserveUsd?: number;
  unknownPrice: UnknownPricePolicy;
  /** Alert thresholds in percent (default 50, 80, 100). */
  thresholds?: number[];
}

export interface Budget
  extends Required<Omit<BudgetInput, "scopeValue" | "windowStart" | "windowEnd" | "reserveUsd">> {
  id: string;
  scopeValue: string | null;
  windowStart: number | null;
  windowEnd: number | null;
  reserveUsd: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface BudgetStatus {
  budget: Budget;
  window: { start: number; end: number };
  /** Provider-reported and billed USD in the window, adjustments included. */
  actualUsd: number;
  /** Estimates for runs without a reported cost. */
  estimatedUsd: number;
  /** USD held for running jobs and for finished runs whose charge is uncertain. */
  heldUsd: number;
  /** actual + estimated + held: what the limit is compared with. */
  committedUsd: number;
  /** Runs in scope that may have cost money but have no known or estimated price. */
  unknownRuns: number;
  percent: number;
  /** Linear burn-rate projection to the end of the window; a forecast, not a bill. */
  forecastUsd: number | null;
  /** Thresholds already crossed in this window. */
  crossed: number[];
}

export interface ActivityInput {
  /** `dashboard:<userId>`, `api_key:<keyId>`, `mcp:<clientId>`, `system`. */
  actor: string;
  kind: string;
  target?: string;
  /** Safe metadata only: names, ids, counts. Never key values, prompts or URLs. */
  meta?: Record<string, string | number | boolean | null>;
}

export interface Activity extends Required<Omit<ActivityInput, "target" | "meta">> {
  seq: number;
  ts: number;
  target: string | null;
  meta: Record<string, string | number | boolean | null>;
  hash: string;
}

export type BalanceKind = "cash" | "credits" | "subscription_quota";

export interface ProviderBalance {
  provider: string;
  status: "ok" | "no_key" | "unsupported" | "forbidden" | "error";
  checkedAt: number;
  kind: BalanceKind | null;
  unit: string | null;
  remaining: number | null;
  used: number | null;
  limit: number | null;
  detail: string | null;
  /** When the amounts were read; older than checkedAt when the latest check failed. */
  observedAt: number | null;
  /** The endpoint the amounts came from, without a scheme or parameters. */
  source: string | null;
}

/** One provider's answer to a balance check. A failed check carries no amounts. */
export interface BalanceReading extends ProviderBalance {
  /** When the key that read it was saved: amounts read with different keys are never compared. */
  keySavedAt: number | null;
}

/** Balance movement next to the spend recorded in the same time, over the last 30 days. */
export interface BalanceReconciliation {
  from: number;
  to: number;
  unit: string;
  /** How much the balance went down between the compared snapshots. */
  spent: number;
  /** Spend recorded by the ledger in the same time; null when it does not record this unit. */
  recorded: number | null;
  /** spent - recorded: use of the key outside this ledger, or runs with an unknown cost. */
  unattributed: number | null;
  /** Runs in the same time that may have cost something and recorded no amount in this unit. */
  unknownRuns: number;
  /** Times left out because the balance went up (a top-up or a quota reset). */
  topUps: number;
}

export interface BalanceView extends ProviderBalance {
  reconciliation: BalanceReconciliation | null;
}

/** Filters shared by summaries, event lists and exports. */
export interface UsageFilter {
  from: number;
  to: number;
  provider?: string;
  model?: string;
  source?: UsageSource;
  project?: string;
  client?: string;
  status?: UsageStatus;
  command?: string;
  task?: string;
  scene?: string;
  /** Substring of command, model, provider or error code, or an exact run, trace, job, operation or history id. */
  q?: string;
}

export interface UsageKpis {
  jobs: number;
  succeeded: number;
  failed: number;
  rejected: number;
  successRate: number | null;
  actualUsd: number;
  estimatedUsd: number;
  adjustmentsUsd: number;
  /** actual + estimated + adjustments. */
  knownUsd: number;
  unknownCostRuns: number;
  uncertainRuns: number;
  /** Resubmissions of an operation that was already submitted. */
  retries: number;
  /** Provider credits, never added across providers; empty when none were reported. */
  credits: Array<{ provider: string; credits: number }>;
  outputs: number;
  outputBytes: number;
  /** knownUsd / outputs of succeeded runs that have a known cost. */
  costPerOutputUsd: number | null;
  costPerSucceededRunUsd: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  httpRequests: number;
  httpErrors: number;
  /** Null when no run in the period reported tokens. */
  tokensInput: number | null;
  tokensOutput: number | null;
}

export interface UsageBucket {
  key: string;
  start: number;
  jobs: number;
  succeeded: number;
  knownUsd: number;
  estimatedUsd: number;
  unknownCostRuns: number;
}

export interface UsageBreakdownRow {
  key: string;
  jobs: number;
  succeeded: number;
  knownUsd: number;
  unknownCostRuns: number;
  outputs: number;
  /** Known cost of succeeded runs per output they made; null without one. */
  costPerOutputUsd: number | null;
  avgMs: number | null;
}

/** Whether finished jobs reach the ledger: its own health, over all time. */
export interface IngestionStatus {
  /** Jobs that started and are not finished yet. */
  running: number;
  /** Jobs past their time limit whose result never arrived: their cost is unknown. */
  overdue: number;
  /** When the ledger last recorded a finished run. */
  lastRecordedAt: number | null;
  /** Longest time from a job's end to its record, over the last 7 days. */
  maxLagMs: number | null;
}

export interface UsageSummary {
  filter: UsageFilter;
  bucket: "hour" | "day" | "week";
  tzOffsetMinutes: number;
  kpis: UsageKpis;
  series: UsageBucket[];
  breakdown: Record<
    | "provider"
    | "model"
    | "task"
    | "scene"
    | "command"
    | "source"
    | "client"
    | "project"
    | "status",
    UsageBreakdownRow[]
  >;
}
