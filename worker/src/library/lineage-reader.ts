/**
 * Reads runs and the graph they form with the files they read and made. A run
 * from before runs were recorded is known by its files only.
 */

import type { SqlPort, SqlRow } from "../usage/sql-port.js";
import type { LibraryIndex } from "./library-index.js";
import type { MediaKind } from "./library-types.js";
import type {
  FileNode,
  Lineage,
  LineageRun,
  RecordedRequest,
  RunDetails,
  RunInputView,
  RunOutputView,
} from "./lineage-types.js";

export const DEFAULT_LINEAGE_DEPTH = 5;
export const MAX_LINEAGE_DEPTH = 10;
/** Runs in one graph; `truncated` says that there are more. */
const MAX_LINEAGE_RUNS = 100;
export const MAX_USES = 100;
export interface RunRow extends SqlRow {
  id: string;
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  trace_id: string | null;
  step: string | null;
  request_json: string | null;
  status: string | null;
  outputs_json: string | null;
  receipts_json: string | null;
  cost_usd: number | null;
  cost_estimated: number | null;
  rerun_of: string | null;
  rerun_asset: string | null;
  rerun_position: number | null;
  reused_from: string | null;
  reuse: string | null;
  created_at: number;
  finished_at: number | null;
}

interface InputRow extends SqlRow {
  position: number;
  input: string;
  asset_id: string | null;
  version: number | null;
  source_run: string | null;
  source_name: string | null;
  url: string | null;
}

interface FileRow extends SqlRow {
  asset_id: string;
  version: number;
  name: string;
  kind: string;
  current_version: number;
  object_key: string;
}

/** The run a version of a file belongs to. */
export const RUN_OF = "ifnull(v.run_id, v.job_id)";
const FILE_COLUMNS = "v.asset_id, v.version, v.object_key, a.name, a.kind, a.current_version";
const FILES = "FROM asset_versions v JOIN assets a ON a.id = v.asset_id AND a.trashed_at IS NULL";

export const lastPart = (key: string): string => key.slice(key.lastIndexOf("/") + 1);
const node = (row: FileRow): FileNode => ({
  assetId: row.asset_id,
  version: row.version,
  name: row.name,
  kind: row.kind as MediaKind,
  current: row.version === row.current_version,
});

export class LineageReader {
  protected readonly sql: SqlPort;

  constructor(protected readonly index: LibraryIndex) {
    this.sql = index.sql;
  }

  protected row(id: string): RunRow | undefined {
    return this.sql.exec<RunRow>("SELECT * FROM runs WHERE id = ?", id)[0];
  }

  protected inputRows(id: string): InputRow[] {
    return this.sql.exec<InputRow>(
      "SELECT * FROM run_inputs WHERE run_id = ? ORDER BY position",
      id,
    );
  }

  protected files(runId: string): FileRow[] {
    return this.sql.exec<FileRow>(
      `SELECT ${FILE_COLUMNS} ${FILES}
       WHERE (v.run_id = ? OR (v.run_id IS NULL AND v.job_id = ?)) ORDER BY v.object_key`,
      runId,
      runId,
    );
  }

  protected outputs(runId: string, reported: string | null): RunOutputView[] {
    const files = this.files(runId);
    const listed = JSON.parse(reported ?? "[]") as { name: string; state: string }[];
    const outputs = listed.map(({ name, state }, position): RunOutputView => {
      const at = files.findIndex((f) => lastPart(f.object_key) === name);
      const [file] = at < 0 ? [] : files.splice(at, 1);
      return { position, name, state, file: file ? node(file) : null };
    });
    for (const file of files) {
      const position = outputs.length;
      outputs.push({
        position,
        name: lastPart(file.object_key),
        state: "stored",
        file: node(file),
      });
    }
    return outputs;
  }

  private inputs(runId: string): RunInputView[] {
    return this.inputRows(runId).map((row) => {
      const file =
        row.asset_id === null
          ? undefined
          : this.sql.exec<FileRow>(
              `SELECT ${FILE_COLUMNS} ${FILES} WHERE v.asset_id = ? AND v.version = ?`,
              row.asset_id,
              row.version,
            )[0];
      return {
        position: row.position,
        input: row.input,
        file: file ? node(file) : null,
        source: row.source_run ? { runId: row.source_run, name: row.source_name ?? "" } : null,
        url: row.url,
      };
    });
  }

  /** A run by id. One from before runs were recorded is known by its files only: `request` is null. */
  run(id: string): RunDetails | null {
    const row = this.row(id);
    if (!row) return this.unrecorded(id);
    return {
      id,
      command: row.command,
      provider: row.provider,
      model: row.model,
      project: row.project,
      traceId: row.trace_id,
      step: row.step,
      request: row.request_json ? (JSON.parse(row.request_json) as RecordedRequest) : null,
      status: row.status,
      receipts: JSON.parse(row.receipts_json ?? "[]") as string[],
      costUsd: row.cost_usd,
      costEstimated: row.cost_estimated === null ? null : row.cost_estimated === 1,
      rerunOf: row.rerun_of,
      reusedFrom: row.reused_from,
      reuse: row.reuse as RunDetails["reuse"],
      createdAt: row.created_at,
      finishedAt: row.finished_at,
      inputs: this.inputs(id),
      outputs: this.outputs(row.reused_from ?? id, this.reported(row)),
    };
  }

  private reported(row: RunRow): string | null {
    return (row.reused_from ? this.row(row.reused_from)?.outputs_json : row.outputs_json) ?? null;
  }

  private unrecorded(id: string): RunDetails | null {
    const outputs = this.outputs(id, null);
    const first = outputs[0]?.file;
    const asset = first && this.index.getVersion(first.assetId, first.version);
    if (!asset) return null;
    return {
      id,
      command: asset.command,
      provider: asset.provider,
      model: asset.model,
      project: asset.project,
      traceId: asset.traceId,
      step: null,
      request: null,
      status: null,
      receipts: [],
      costUsd: asset.costUsd,
      costEstimated: asset.costEstimated,
      rerunOf: null,
      reusedFrom: null,
      reuse: null,
      createdAt: asset.createdAt,
      finishedAt: null,
      inputs: [],
      outputs,
    };
  }

  /** Id of the run that made this version of a file. */
  runOf(assetId: string, version: number): string | null {
    return (
      this.sql.exec<{ run: string | null }>(
        `SELECT ${RUN_OF} AS run FROM asset_versions v WHERE v.asset_id = ? AND v.version = ?`,
        assetId,
        version,
      )[0]?.run ?? null
    );
  }

  /** Runs that read a file, newest first; `version` null: any version of it. */
  private readers(assetId: string, version: number | null, limit: number): string[] {
    return this.sql
      .exec<{ id: string }>(
        `SELECT DISTINCT r.id, r.created_at FROM run_inputs i JOIN runs r ON r.id = i.run_id
         WHERE i.asset_id = ? AND i.version = ifnull(?, i.version)
         ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
        assetId,
        version,
        limit,
      )
      .map((row) => row.id);
  }

  uses(assetId: string, version: number | null, limit: number): RunDetails[] {
    return this.readers(assetId, version, limit)
      .map((id) => this.run(id))
      .filter((run) => run !== null);
  }

  /** Everything this version was made from, and everything made from it. */
  graph(assetId: string, version: number | null, depth = DEFAULT_LINEAGE_DEPTH): Lineage | null {
    const file =
      version === null ? this.index.get(assetId) : this.index.getVersion(assetId, version);
    if (!file) return null;
    const runs = new Map<string, LineageRun>();
    let truncated = false;
    for (const direction of [-1, 1] as const) {
      let files: Pick<FileNode, "assetId" | "version">[] = [{ assetId, version: file.version }];
      for (let step = 1; files.length > 0; step++) {
        const ids = new Set(
          files.flatMap((f) => {
            if (direction === 1) return this.readers(f.assetId, f.version, MAX_LINEAGE_RUNS + 1);
            const made = this.runOf(f.assetId, f.version);
            return made ? [made] : [];
          }),
        );
        files = [];
        for (const id of ids) {
          if (runs.has(id)) continue;
          if (step > depth || runs.size >= MAX_LINEAGE_RUNS) {
            truncated = true;
            continue;
          }
          const run = this.run(id);
          if (!run) continue;
          runs.set(id, { ...run, distance: direction * step });
          // A reused result was made by the earlier run, not by this one.
          if (direction === 1 && run.reusedFrom) continue;
          for (const { file: next } of direction === 1 ? run.outputs : run.inputs) {
            if (next) files.push(next);
          }
        }
      }
    }
    return { file, runs: [...runs.values()].sort((a, b) => a.distance - b.distance), truncated };
  }

  /** Runs of one chain, such as a workflow run, oldest first. */
  trace(traceId: string): RunDetails[] {
    return this.sql
      .exec<{ id: string }>(
        "SELECT id FROM runs WHERE trace_id = ? ORDER BY created_at, id LIMIT ?",
        traceId,
        MAX_LINEAGE_RUNS,
      )
      .map(({ id }) => this.run(id))
      .filter((run) => run !== null);
  }
}
