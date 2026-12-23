/**
 * Runs and what they read and made, over the library's own database, so an
 * edge to another account's file cannot be written: its id is not here.
 *
 * What a run asked for and read is written once, before the run starts, and
 * never changes; its end only adds the status, outputs and cost.
 */

import { v } from "../usage/sql-port.js";
import type { Asset } from "./library-types.js";
import { LineageReader, RUN_OF, type RunRow, lastPart } from "./lineage-reader.js";
import type {
  LineageProblem,
  ReuseMatch,
  ReuseMiss,
  ReuseStats,
  RunInput,
  RunRegistration,
  RunReport,
} from "./lineage-types.js";

/** Earlier runs with the same fingerprint that are looked at before giving up. */
const REUSE_CANDIDATES = 5;
const MAX_RECEIPTS = 20;

const extension = (name: string): string => /\.([a-z0-9]{1,10})$/i.exec(name)?.[1] ?? "";

export class LineageStore extends LineageReader {
  /**
   * Record a run before it starts. Recording it again with the same inputs
   * changes nothing; with others it is refused, as is a file that is not in
   * this library or that this very run made, directly or further up.
   */
  record(run: RunRegistration): LineageProblem | null {
    return this.sql.transaction(() => {
      const inputs = run.inputs.map((input) => this.resolved(input));
      for (const { file } of inputs) {
        if (file && !this.index.getVersion(file.assetId, file.version)) return "not_found";
      }
      if (this.dependsOn(inputs, run.id)) return "lineage_cycle";
      if (this.row(run.id)) return this.sameInputs(run.id, inputs) ? null : "lineage_conflict";
      let rerunPosition: number | null = null;
      if (run.rerun) {
        const { assetId, version, runId } = run.rerun;
        if (!this.index.getVersion(assetId, version)) return "not_found";
        rerunPosition = this.positionOf(runId, assetId, version);
      }
      this.sql.exec(
        `INSERT INTO runs (id, command, provider, model, project, trace_id, step, request_json,
           fingerprint, rerun_of, rerun_asset, rerun_position, reuse, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        run.id,
        run.command,
        v(run.provider),
        v(run.model),
        v(run.project),
        v(run.traceId),
        v(run.step),
        run.request ? JSON.stringify(run.request) : null,
        v(run.fingerprint),
        run.rerun?.runId ?? null,
        run.rerun?.assetId ?? null,
        rerunPosition,
        v(run.reuse),
        this.index.now(),
      );
      this.insertInputs(run.id, inputs);
      return null;
    });
  }

  private insertInputs(id: string, inputs: RunInput[]): void {
    for (const [position, { input, file, output, url }] of inputs.entries()) {
      this.sql.exec(
        `INSERT INTO run_inputs (run_id, position, input, asset_id, version, source_run, source_name, url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        position,
        input,
        file?.assetId ?? null,
        file?.version ?? null,
        output?.runId ?? null,
        output?.name ?? null,
        url ?? null,
      );
    }
  }

  /** An output that is indexed already is a file. */
  private resolved(input: RunInput): RunInput {
    if (!input.output) return input;
    const { runId, name } = input.output;
    const row = this.files(runId).find((f) => lastPart(f.object_key) === name);
    return row ? { ...input, file: { assetId: row.asset_id, version: row.version } } : input;
  }

  private sameInputs(id: string, inputs: RunInput[]): boolean {
    const known = this.inputRows(id);
    return (
      known.length === inputs.length &&
      known.every((row, i) => {
        const { input, file, output, url } = inputs[i] as RunInput;
        if (row.input !== input) return false;
        if (row.asset_id !== null) {
          return row.asset_id === file?.assetId && row.version === file.version;
        }
        return (
          !file &&
          row.source_run === (output?.runId ?? null) &&
          row.source_name === (output?.name ?? null) &&
          row.url === (url ?? null)
        );
      })
    );
  }

  /** Whether one of these files, or anything it was made from, came out of this run. */
  private dependsOn(inputs: RunInput[], runId: string): boolean {
    if (inputs.some((i) => i.output?.runId === runId)) return true;
    const files = inputs.flatMap((i) => (i.file ? [[i.file.assetId, i.file.version]] : []));
    if (files.length === 0) return false;
    return (
      this.sql.exec(
        `WITH RECURSIVE up (asset_id, version) AS (
           SELECT value ->> 0, value ->> 1 FROM json_each(?)
           UNION
           SELECT i.asset_id, i.version FROM up
             JOIN asset_versions v ON v.asset_id = up.asset_id AND v.version = up.version
             JOIN run_inputs i ON i.run_id = ${RUN_OF} WHERE i.asset_id IS NOT NULL
         )
         SELECT 1 FROM up JOIN asset_versions v ON v.asset_id = up.asset_id AND v.version = up.version
         WHERE ${RUN_OF} = ? LIMIT 1`,
        JSON.stringify(files),
        runId,
      ).length > 0
    );
  }

  /** The end of a run; the first report counts. A run nobody recorded stays unknown. */
  complete(report: RunReport): void {
    this.sql.exec(
      `UPDATE runs SET status = ?, outputs_json = ?, receipts_json = ?, cost_usd = ?,
         cost_estimated = ?, provider = coalesce(?, provider), model = coalesce(?, model),
         finished_at = ? WHERE id = ? AND status IS NULL`,
      report.status,
      JSON.stringify(report.outputs.map(({ name, state }) => ({ name, state }))),
      JSON.stringify((report.receipts ?? []).slice(0, MAX_RECEIPTS)),
      v(report.costUsd),
      v(report.costEstimated),
      v(report.provider),
      v(report.model),
      this.index.now(),
      report.id,
    );
  }

  /** Runs that were given this output by address now read the indexed file. */
  outputIndexed(runId: string, name: string, assetId: string, version: number): void {
    this.sql.exec(
      `UPDATE run_inputs SET asset_id = ?, version = ?
       WHERE source_run = ? AND source_name = ? AND asset_id IS NULL`,
      assetId,
      version,
      runId,
      name,
    );
  }

  /**
   * The file that an output of a rerun becomes a new version of: the output at
   * the same place as the original, if it is the same type of file.
   */
  rerunTarget(runId: string, name: string, names: string[]): string | null {
    const run = this.row(runId);
    if (!run?.rerun_asset || names[run.rerun_position ?? 0] !== name) return null;
    const asset = this.index.get(run.rerun_asset);
    if (!asset) return null;
    const original = extension(asset.originalName ?? asset.name);
    if (extension(name).toLowerCase() !== original.toLowerCase()) return null;
    const known = this.sql.exec(
      "SELECT 1 FROM asset_versions WHERE asset_id = ? AND job_id = ?",
      asset.id,
      runId,
    );
    return known.length === 0 ? asset.id : null;
  }

  private positionOf(runId: string | null, assetId: string, version: number): number | null {
    if (!runId) return null;
    const at = this.outputs(runId, this.row(runId)?.outputs_json ?? null).findIndex(
      ({ file }) => file?.assetId === assetId && file.version === version,
    );
    return at < 0 ? null : at;
  }

  /** The newest successful run with this fingerprint whose files are all still there. */
  reusable(fingerprint: string, bindingId: string): ReuseMatch {
    let miss: ReuseMiss = "no_match";
    const rows = this.sql.exec<RunRow>(
      `SELECT * FROM runs WHERE fingerprint = ? AND status = 'succeeded' AND reused_from IS NULL
       ORDER BY created_at DESC, id LIMIT ?`,
      fingerprint,
      REUSE_CANDIDATES,
    );
    for (const row of rows) {
      const files: Asset[] = [];
      const outputs = this.outputs(row.id, row.outputs_json);
      for (const { file, state } of outputs) {
        const asset =
          file && state === "stored" && this.index.getVersion(file.assetId, file.version);
        if (asset && asset.missingAt === null) files.push(asset);
      }
      if (outputs.length === 0 || files.length < outputs.length) {
        miss = "output_missing";
      } else if (files.some((f) => f.bindingId !== bindingId)) {
        miss = "storage_disconnected";
      } else {
        return {
          runId: row.id,
          costUsd: row.cost_usd,
          costEstimated: row.cost_estimated === null ? null : row.cost_estimated === 1,
          outputs: files,
        };
      }
    }
    return { miss };
  }

  /** Note that a request was answered with the result of an earlier run; nothing was started. */
  recordReuse(run: RunRegistration, from: string): LineageProblem | null {
    return this.sql.transaction(() => {
      if (this.row(run.id)?.reused_from === from) return null;
      const problem = this.record({ ...run, reuse: undefined });
      if (problem) return problem;
      const at = this.index.now();
      this.sql.exec(
        `UPDATE runs SET reused_from = ?, reuse = 'hit', status = 'succeeded', cost_usd = 0,
           cost_estimated = 0, finished_at = ? WHERE id = ?`,
        from,
        at,
        run.id,
      );
      return null;
    });
  }

  reuseStats(): ReuseStats {
    const row = this.sql.exec<{ requests: number; hits: number }>(
      `SELECT count(*) AS requests, count(*) FILTER (WHERE reuse = 'hit') AS hits
       FROM runs WHERE reuse IS NOT NULL`,
    )[0];
    return { requests: Number(row?.requests ?? 0), hits: Number(row?.hits ?? 0) };
  }
}
