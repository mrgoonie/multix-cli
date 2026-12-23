/**
 * Divides what runs cost between the files they made, without adding or
 * losing anything: the parts of a run always add up to the run.
 *
 * Runs of one provider job (submit, status, download, another attempt) are
 * one operation, so its files carry the cost of all its attempts, once. Each
 * reported output gets an equal part. A file used again, as an input or as a
 * reused result, is not made again and gets nothing more. A run that only
 * describes files, and stores none, is divided between the files it read.
 */

import type { CostReceipt, OperationRun } from "../usage/cost-receipts.js";
import type { CostFile, CostWork, RunFiles } from "./cost-types.js";

/** Whole billionths of a USD, so that parts are exact. */
const NANO = 1e9;
const nano = (usd: number | null): number => Math.round((usd ?? 0) * NANO);
export const usd = (value: number): number => value / NANO;

/**
 * Why a part belongs to no file: `not_in_library`: an output that is not
 * there, such as one that was too large or stayed on a machine. `no_output`:
 * the run made no file, or failed.
 */
export type CostGap = "not_in_library" | "no_output";

export interface CostPart {
  receipt: CostReceipt;
  /** Null for a part that belongs to no file. */
  file: CostFile | null;
  gap: CostGap | null;
  work: CostWork;
  settled: number;
  estimated: number;
  adjusted: number;
}

const WORK_OF_TASK: Record<string, CostWork> = {
  "image-edit": "editing",
  "video-edit": "editing",
  lipsync: "editing",
  upscale: "editing",
  analysis: "enrichment",
  transcription: "enrichment",
  document: "enrichment",
};
export const workOf = (task: string | null): CostWork =>
  task === null ? "other" : (WORK_OF_TASK[task] ?? "generation");

/** `total` in `count` whole parts that add up to it. */
export function split(total: number, count: number): number[] {
  const sign = total < 0 ? -1 : 1;
  const size = Math.abs(total);
  const base = Math.floor(size / count);
  const rest = size - base * count;
  return Array.from({ length: count }, (_, i) => {
    const part = base + (i < rest ? 1 : 0);
    return part === 0 ? 0 : sign * part;
  });
}

const versionKey = (file: CostFile): string => `${file.assetId}@${file.version}`;
const distinct = (files: CostFile[]): CostFile[] => [
  ...new Map(files.map((file) => [versionKey(file), file])).values(),
];

export function allocate(
  receipts: CostReceipt[],
  runs: OperationRun[],
  files: RunFiles[],
): CostPart[] {
  const filesOf = new Map(files.map((run) => [run.runId, run]));
  const operations = new Map<string, OperationRun[]>();
  const seen = new Set<string>();
  for (const run of runs) {
    // Pages of receipts repeat the runs of an operation they share.
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    operations.set(run.operationId, [...(operations.get(run.operationId) ?? []), run]);
  }
  const targets = new Map<string, { file: CostFile | null; gap: CostGap | null }[]>();
  const targetsOf = (receipt: CostReceipt, work: CostWork) => {
    const key = receipt.operationId ?? receipt.id;
    const known = targets.get(key);
    if (known) return known;
    const members = operations.get(key) ?? [];
    const made = distinct(members.flatMap(({ id }) => filesOf.get(id)?.made ?? []));
    // Several runs of one job report the same outputs.
    const reported = Math.max(0, ...members.map(({ outputs }) => outputs));
    const read = distinct(members.flatMap(({ id }) => filesOf.get(id)?.read ?? []));
    const list: { file: CostFile | null; gap: CostGap | null }[] = made.map((file) => ({
      file,
      gap: null,
    }));
    for (let i = made.length; i < reported; i++) list.push({ file: null, gap: "not_in_library" });
    if (list.length === 0 && work === "enrichment") {
      list.push(...read.map((file) => ({ file, gap: null })));
    }
    if (list.length === 0) list.push({ file: null, gap: "no_output" });
    targets.set(key, list);
    return list;
  };
  return receipts.flatMap((receipt) => {
    const work = workOf(receipt.task);
    const list = targetsOf(receipt, work);
    const settled = split(nano(receipt.settledUsd), list.length);
    const estimated = split(nano(receipt.estimatedUsd), list.length);
    const adjusted = split(nano(receipt.adjustmentUsd), list.length);
    return list.map(
      ({ file, gap }, i): CostPart => ({
        receipt,
        file,
        gap,
        work,
        settled: settled[i] as number,
        estimated: estimated[i] as number,
        adjusted: adjusted[i] as number,
      }),
    );
  });
}

/**
 * `settled`: the provider reported it or somebody entered the bill;
 * `estimated`: worked out from prices; `mixed`: both; `partial`: some of the
 * runs have no known cost; `unknown`: none has; `none`: there are no runs.
 */
export const COST_STATES = ["settled", "estimated", "mixed", "partial", "unknown", "none"] as const;
export type CostState = (typeof COST_STATES)[number];

/** Adds parts up. A cost nobody knows is counted as a run, never as an amount. */
export class CostSum {
  private settled = 0;
  private estimated = 0;
  private adjusted = 0;
  private readonly runs = new Set<string>();
  private readonly priced = new Set<string>();
  private readonly settledRuns = new Set<string>();
  private readonly estimatedRuns = new Set<string>();
  private readonly unknown = new Set<string>();
  private readonly pending = new Set<string>();
  private readonly uncertain = new Set<string>();
  private readonly retries = new Set<string>();

  add({ receipt, settled, estimated, adjusted }: CostPart): void {
    const { id } = receipt;
    this.settled += settled;
    this.estimated += estimated;
    this.adjusted += adjusted;
    this.runs.add(id);
    if (receipt.unknown) this.unknown.add(id);
    else if (receipt.pending) this.pending.add(id);
    else {
      this.priced.add(id);
      if (receipt.estimatedUsd !== null) this.estimatedRuns.add(id);
      else if (receipt.settledUsd !== null) this.settledRuns.add(id);
    }
    if (receipt.uncertain) this.uncertain.add(id);
    if (receipt.retry) this.retries.add(id);
  }

  get nanos(): number {
    return this.settled + this.estimated + this.adjusted;
  }

  /** There is something to tell: money, or a cost that is not known. */
  get matters(): boolean {
    return (
      this.settled !== 0 ||
      this.estimated !== 0 ||
      this.adjusted !== 0 ||
      this.unknown.size + this.pending.size > 0
    );
  }

  get unknownRuns(): number {
    return this.unknown.size;
  }

  private state(): CostState {
    if (this.runs.size === 0) return "none";
    if (this.unknown.size + this.pending.size > 0) {
      return this.priced.size > 0 ? "partial" : "unknown";
    }
    if (this.estimatedRuns.size === 0) return "settled";
    return this.settledRuns.size === 0 ? "estimated" : "mixed";
  }

  view() {
    const status = this.state();
    return {
      /** Settled, estimated and adjustments together; null: no run has a known cost. */
      known_usd: status === "unknown" && this.adjusted === 0 ? null : usd(this.nanos),
      settled_usd: usd(this.settled),
      estimated_usd: usd(this.estimated),
      adjustments_usd: usd(this.adjusted),
      status,
      runs: this.runs.size,
      /** Runs that may have cost something nobody knows. */
      unknown_runs: this.unknown.size,
      pending_runs: this.pending.size,
      uncertain_runs: this.uncertain.size,
      /** Further attempts at the same provider job; their cost is included. */
      retries: this.retries.size,
    };
  }
}

export type CostView = ReturnType<CostSum["view"]>;

export function sumOf(parts: CostPart[]): CostSum {
  const sum = new CostSum();
  for (const part of parts) sum.add(part);
  return sum;
}
