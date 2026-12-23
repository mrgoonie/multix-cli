/**
 * What the files of the library cost: the ledger's receipts divided between
 * files (cost-allocation.ts) next to an estimate for the space they take up.
 * It only reads and never prices a run itself, so its totals are those of the usage page.
 */

import type { CostReceipt } from "../usage/cost-receipts.js";
import type { AccountLibraryStub } from "./account-library.js";
import { type CostPart, CostSum, type CostView, sumOf, workOf } from "./cost-allocation.js";
import { type CostInput, parseCostQuery } from "./cost-input.js";
import type { CostReader, Costs } from "./cost-reader.js";
import { COST_WORK, type CostGroup, type StorageRow } from "./cost-types.js";
import { LibraryError } from "./library-errors.js";
import { type Asset, MEDIA_REF_PREFIX } from "./library-types.js";
import { MAX_LINEAGE_DEPTH } from "./lineage-reader.js";
import { storageRates, storageView } from "./storage-cost.js";

const MAX_PRICES = 20;
const iso = (time: number): string => new Date(time).toISOString();

export class LibraryCosts {
  constructor(
    private readonly index: AccountLibraryStub,
    private readonly reader: CostReader,
    private readonly find: (id: unknown, version?: unknown) => Promise<Asset>,
    private readonly now: () => number,
  ) {}

  /** Costs of a period, by file, project, media type, provider or model. */
  async report(input: CostInput = {}) {
    const query = parseCostQuery(input, this.now());
    const { from, to, by, limit } = query;
    const { ledger } = this.reader;
    const [costs, stored, projects] = await Promise.all([
      this.reader.period(from, to),
      this.index.costStoredRuns(from, to),
      this.index.projects(),
    ]);
    const names = new Map(projects.map(({ id, name }) => [id, name]));
    const project = query.project;
    if (project && !names.has(project)) {
      throw new LibraryError("project_not_found", "Project not found");
    }
    const parts = costs.parts.filter((part) => !project || costs.projectOf(part) === project);
    const groups = new Map<string | null, Group>();
    const loose = { not_in_library: new CostSum(), no_output: new CostSum() };
    for (const part of parts) {
      if (part.gap) loose[part.gap].add(part);
      const key = groupKey(by, part, costs);
      if (key === undefined) continue;
      const group = groups.get(key) ?? newGroup();
      group.sum.add(part);
      if (part.file) {
        group.files.add(part.file.assetId);
        group.sample = part.file;
      }
      groups.set(key, group);
    }
    const keys = [...groups].flatMap(([key, { sum }]) =>
      key !== null && sum.matters ? [key] : [],
    );
    const [use, coverage] = await Promise.all([
      this.index.costStorage(by, from, to, keys, project ?? null),
      ledger.costCoverage(stored.runs.map(({ runId }) => runId)),
    ]);
    const rates = storageRates(use);
    const storageOf = new Map<string | null, StorageRow[]>();
    for (const row of use.rows) storageOf.set(row.key, [...(storageOf.get(row.key) ?? []), row]);
    const rows = [...new Set([...groups.keys(), ...storageOf.keys()])]
      .map((key) => ({
        key,
        group: groups.get(key) ?? newGroup(),
        space: storageOf.get(key) ?? [],
      }))
      .filter(({ group, space }) => group.sum.matters || space.length > 0)
      .sort(
        (a, b) =>
          b.group.sum.nanos - a.group.sum.nanos ||
          b.group.sum.unknownRuns - a.group.sum.unknownRuns ||
          bytesOf(b.space) - bytesOf(a.space) ||
          String(a.key).localeCompare(String(b.key)),
      );
    const shown = rows.slice(0, limit);
    const rest = rows.slice(limit);
    const kept = new Set(shown.map(({ key }) => key));
    const files = by === "asset" ? await this.filesNamed(shown.map(({ key }) => key)) : new Map();
    const missing = new Set(coverage.missing);
    const lost = stored.runs.filter(({ runId }) => missing.has(runId));
    return {
      currency: "USD" as const,
      period: { from: iso(from), to: iso(to) },
      by,
      project: project ?? null,
      totals: { ...sumOf(parts).view(), storage: storageView(use.totals, rates) },
      work: COST_WORK.map((work) => ({
        work,
        ...sumOf(parts.filter((part) => part.work === work)).view(),
      })).filter(({ runs }) => runs > 0),
      rows: shown.map(({ key, group, space }) => {
        const file = group.sample ?? files.get(key ?? "");
        return {
          key,
          name: by === "asset" ? (file?.name ?? null) : by === "project" ? nameOf(key, names) : key,
          ...(by === "asset"
            ? {
                ref: `${MEDIA_REF_PREFIX}${key}`,
                kind: file?.kind ?? null,
                project_id: file?.projectId ?? null,
              }
            : {}),
          /** Files of the group that something was spent on in the period. */
          files: group.files.size,
          ...group.sum.view(),
          storage: storageView(space, rates),
        };
      }),
      /** Groups beyond `limit`, so that everything still adds up to `totals`. */
      rest:
        rest.length === 0
          ? null
          : {
              groups: rest.length,
              ...sumOf(
                parts.filter((part) => {
                  const key = groupKey(by, part, costs);
                  return key !== undefined && !kept.has(key);
                }),
              ).view(),
            },
      /** Money that belongs to no file of the library. */
      without_file: {
        not_in_library: loose.not_in_library.view(),
        no_output: loose.no_output.view(),
      },
      prices: pricesOf(costs.receipts, parts),
      storage_rates: [...rates.values()],
      coverage: {
        /** `partial`: some files of the period were made by runs the ledger has no receipt of, or the report is cut off. */
        history: costs.truncated || stored.truncated || lost.length > 0 ? "partial" : "complete",
        ledger_since: coverage.since === null ? null : iso(coverage.since),
        files_without_receipt: lost.reduce((n, { files }) => n + files, 0),
        files_without_run: stored.withoutRun,
        truncated: costs.truncated || stored.truncated,
      },
    };
  }

  private async filesNamed(keys: (string | null)[]): Promise<Map<string, NamedFile>> {
    const assets = await Promise.all(keys.map((key) => (key ? this.index.get(key) : null)));
    return new Map(
      assets.flatMap((a) =>
        a ? [[a.id, { name: a.name, kind: a.kind, projectId: a.projectId }] as const] : [],
      ),
    );
  }

  /** What one version of a file cost to make, with everything it was made from. */
  async ofFile(id: unknown, input: { version?: unknown } = {}) {
    const file = await this.find(id, input.version);
    const graph = await this.index.lineage(file.id, file.version, MAX_LINEAGE_DEPTH);
    const runs = graph?.runs ?? [];
    const before = runs.filter((run) => run.distance < 0);
    const readers = runs.filter((run) => run.distance === 1);
    const costs = await this.reader.ofRuns(
      [...before, ...readers]
        .map((run) => run.reusedFrom ?? run.id)
        .concat(await this.index.aiRunsOf(file.id, file.version)),
    );
    const own = `${file.id}@${file.version}`;
    const sources = new Set(
      before
        .flatMap((run) => run.inputs)
        .flatMap(({ file: read }) => (read ? [`${read.assetId}@${read.version}`] : [])),
    );
    const known = new Set(costs.receipts.map((receipt) => receipt.id));
    const partsOf = (wanted: (key: string, part: CostPart) => boolean) =>
      costs.parts.filter(
        (part) => part.file && wanted(`${part.file.assetId}@${part.file.version}`, part),
      );
    const described = (part: CostPart) => workOf(part.receipt.task) === "enrichment";
    const made = partsOf(
      (key, part) => key === own && !(described(part) && part.receipt.id !== file.runId),
    );
    const source = partsOf((key, part) => sources.has(key) && !described(part));
    const run = file.runId === null ? undefined : before.find(({ id }) => id === file.runId);
    const total = sumOf([...made, ...source]).view();
    // A run nobody has a receipt of is unknown, whatever the others add up to.
    const lost = before.filter((r) => !known.has(r.reusedFrom ?? r.id)).length;
    return {
      currency: "USD" as const,
      id: file.id,
      version: file.version,
      name: file.name,
      /** This file's part of the run that made it. */
      own: withLost(sumOf(made).view(), run !== undefined && !known.has(run.id)),
      run: run
        ? {
            id: run.id,
            files: run.outputs.length,
            /** Cost the library noted when the run ended, for all its files. */
            noted_usd: file.costUsd,
          }
        : null,
      /** The parts of the files it was made from, each file version counted once. */
      sources: { files: sources.size, ...sumOf(source).view() },
      /** What it took to make it. Files that share a source both contain it: do not add these up. */
      total: withLost(total, lost > 0),
      /** Describing it afterwards, by a run or by an AI model for the library; not part of `total`. */
      enrichment: sumOf(partsOf((key, part) => key === own && !made.includes(part))).view(),
      runs_without_receipt: lost,
      truncated: graph?.truncated ?? false,
      prices: pricesOf(costs.receipts, [...made, ...source]),
    };
  }
}

type NamedFile = { name: string; kind: Asset["kind"]; projectId: string | null };
interface Group {
  sum: CostSum;
  files: Set<string>;
  sample: NamedFile | null;
}
const newGroup = (): Group => ({ sum: new CostSum(), files: new Set(), sample: null });

/** Undefined: the part belongs to no such group. Null: a group without a name, such as no project. */
function groupKey(by: CostGroup, part: CostPart, costs: Costs): string | null | undefined {
  const { file, receipt } = part;
  switch (by) {
    case "asset":
      return file?.assetId;
    case "media_type":
      return file?.kind;
    case "project":
      return costs.projectOf(part);
    case "provider":
      return receipt.provider;
    case "model":
      return receipt.model;
  }
}

const bytesOf = (rows: StorageRow[]) => rows.reduce((n, row) => n + row.bytes, 0);
const nameOf = (id: string | null, names: Map<string, string>) =>
  id === null ? null : (names.get(id) ?? null);

/** The cost of a run without a receipt is not known, even though no part says so. */
function withLost(view: CostView, lost: boolean): CostView {
  if (!lost) return view;
  const nothing = view.runs === 0;
  return {
    ...view,
    known_usd: nothing ? null : view.known_usd,
    status: nothing ? "unknown" : "partial",
  };
}

/** Where the amounts come from: providers and bills, or the price lists estimates used. */
function pricesOf(receipts: CostReceipt[], parts: CostPart[]) {
  const used = new Set(parts.map((part) => part.receipt.id));
  const prices = new Map<
    string,
    {
      kind: "settled" | "estimated";
      source: string | null;
      version: string | null;
      date: string | null;
      runs: number;
    }
  >();
  for (const { id, rate, settledUsd, billed } of receipts) {
    if (!used.has(id) || (rate === null && settledUsd === null)) continue;
    const entry = {
      kind: rate ? ("estimated" as const) : ("settled" as const),
      source: rate ? rate.source : billed ? "bill" : "provider",
      version: rate?.version ?? null,
      date: rate?.date ?? null,
    };
    const key = JSON.stringify(entry);
    const before = prices.get(key);
    prices.set(key, { ...entry, runs: (before?.runs ?? 0) + 1 });
  }
  return [...prices.values()].sort((a, b) => b.runs - a.runs).slice(0, MAX_PRICES);
}

export type CostReport = Awaited<ReturnType<LibraryCosts["report"]>>;
export type FileCosts = Awaited<ReturnType<LibraryCosts["ofFile"]>>;
