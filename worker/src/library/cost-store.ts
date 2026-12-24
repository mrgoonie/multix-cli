/**
 * What the library itself contributes to costs: which files a run made and
 * read, how many bytes are kept for how long, when files were last used, and
 * the limits people set. Money is never stored here; it stays in the ledger.
 */

import type { SqlPort, SqlRow, SqlValue } from "../usage/sql-port.js";
import type {
  AlertMetric,
  AlertProblem,
  CostAlert,
  CostFile,
  CostFiles,
  CostGroup,
  StorageRow,
  StorageUse,
  StoredRuns,
  UnusedFile,
  UnusedFiles,
} from "./cost-types.js";
import { MAX_COST_ALERTS } from "./cost-types.js";
import type { MediaKind } from "./library-types.js";
import { RUN_OF } from "./lineage-reader.js";
import { nameKey, newId } from "./names.js";
import { SHARED_FILES } from "./share-store.js";

const MAX_STORED_RUNS = 10_000;
/** Groups listed by size when nobody asked for them by name. */
const TOP_STORAGE_ROWS = 100;
/** A link that was handed out may still be used this long without anybody recording it. */
export const LINK_LIFETIME_MS = 7 * 86_400_000;

interface FileRow extends SqlRow {
  run: string;
  asset_id: string;
  version: number;
  name: string;
  kind: string;
  project_id: string | null;
}

interface AlertRow extends SqlRow {
  id: string;
  name: string;
  metric: string;
  project_id: string | null;
  days: number;
  threshold: number;
  created_at: number;
  crossed_at: number | null;
}

const FILE = "v.asset_id, v.version, a.name, a.kind, a.project_id";
const toFile = (row: FileRow): CostFile => ({
  assetId: row.asset_id,
  version: row.version,
  name: row.name,
  kind: row.kind as MediaKind,
  projectId: row.project_id,
});

const GROUP_KEY: Record<CostGroup, string> = {
  asset: "a.id",
  project: "a.project_id",
  media_type: "a.kind",
  provider: "v.provider",
  model: "v.model",
};

const toAlert = (row: AlertRow): CostAlert => ({
  id: row.id,
  name: row.name,
  metric: row.metric as AlertMetric,
  projectId: row.project_id,
  days: row.days,
  threshold: row.threshold,
  createdAt: row.created_at,
  crossedAt: row.crossed_at,
});

export class CostStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
  ) {
    // Before this moment a missing use may only mean that nobody was looking.
    sql.exec(
      "INSERT OR IGNORE INTO library_meta (key, value) VALUES ('uses_since', ?)",
      String(now()),
    );
  }

  /** Files in the trash count too: they were paid for. */
  files(runIds: string[], labels: string[]): CostFiles {
    const ids = JSON.stringify(runIds);
    const made = this.sql.exec<FileRow>(
      `SELECT ${RUN_OF} AS run, ${FILE} FROM asset_versions v JOIN assets a ON a.id = v.asset_id
       WHERE v.run_id IN (SELECT value FROM json_each(?))
          OR (v.run_id IS NULL AND v.job_id IN (SELECT value FROM json_each(?)))
       ORDER BY v.asset_id, v.version`,
      ids,
      ids,
    );
    const read = this.sql.exec<FileRow>(
      `SELECT i.run_id AS run, ${FILE} FROM run_inputs i
       JOIN asset_versions v ON v.asset_id = i.asset_id AND v.version = i.version
       JOIN assets a ON a.id = v.asset_id
       WHERE i.run_id IN (SELECT value FROM json_each(?))
       UNION SELECT c.run_id, ${FILE} FROM ai_charges c
       JOIN asset_versions v ON v.asset_id = c.asset_id AND v.version = c.version
       JOIN assets a ON a.id = v.asset_id
       WHERE c.run_id IN (SELECT value FROM json_each(?)) ORDER BY 2, 3`,
      ids,
      ids,
    );
    const runs = new Map(
      runIds.map((runId) => [runId, { runId, made: [] as CostFile[], read: [] as CostFile[] }]),
    );
    for (const row of made) runs.get(row.run)?.made.push(toFile(row));
    for (const row of read) runs.get(row.run)?.read.push(toFile(row));
    return {
      runs: [...runs.values()].filter((r) => r.made.length + r.read.length > 0),
      labels: this.projectsOf(labels),
    };
  }

  private projectsOf(labels: string[]): Record<string, string> {
    const known = new Map(
      this.sql
        .exec<{ label_key: string; project_id: string }>(
          "SELECT label_key, project_id FROM project_labels WHERE label_key IN (SELECT value FROM json_each(?))",
          JSON.stringify(labels.map(nameKey)),
        )
        .map((row) => [row.label_key, row.project_id]),
    );
    return Object.fromEntries(
      labels.flatMap((label) => {
        const id = known.get(nameKey(label));
        return id ? [[label, id]] : [];
      }),
    );
  }

  storedRuns(from: number, to: number): StoredRuns {
    const rows = this.sql.exec<{ run: string | null; files: number }>(
      `SELECT ${RUN_OF} AS run, count(*) AS files FROM asset_versions v
       WHERE v.stored_at >= ? AND v.stored_at < ? GROUP BY 1 ORDER BY 1 LIMIT ?`,
      from,
      to,
      MAX_STORED_RUNS + 1,
    );
    return {
      runs: rows
        .slice(0, MAX_STORED_RUNS)
        .flatMap(({ run, files }) => (run === null ? [] : [{ runId: run, files: Number(files) }])),
      withoutRun: Number(rows.find(({ run }) => run === null)?.files ?? 0),
      truncated: rows.length > MAX_STORED_RUNS,
    };
  }

  /**
   * Every version is one object and counts from when it was stored until it was
   * found gone; files in the trash still take up space.
   */
  storage(
    group: CostGroup,
    from: number,
    to: number,
    keys: string[] = [],
    projectId: string | null = null,
  ): StorageUse {
    const select = (key: string) => `SELECT ${key} AS key, v.binding_id,
        count(DISTINCT v.asset_id) FILTER (WHERE v.missing_at IS NULL) AS files,
        total(v.bytes) FILTER (WHERE v.missing_at IS NULL) AS bytes,
        total(CAST(v.bytes AS REAL) *
          max(0, min(ifnull(v.missing_at, ?), ?) - max(v.stored_at, ?))) AS byte_ms
      FROM asset_versions v JOIN assets a ON a.id = v.asset_id
      WHERE v.stored_at < ? AND a.project_id IS ifnull(?, a.project_id)`;
    const params: SqlValue[] = [to, to, from, to, projectId];
    interface Row extends SqlRow {
      key: string | null;
      binding_id: string;
      files: number;
      bytes: number;
      byte_ms: number;
    }
    const toRow = (row: Row): StorageRow => ({
      key: row.key,
      bindingId: row.binding_id,
      files: Number(row.files),
      bytes: Number(row.bytes),
      byteMs: Number(row.byte_ms),
    });
    const key = GROUP_KEY[group];
    const listed = this.sql.exec<Row>(
      `${select(key)} GROUP BY 1, 2 ORDER BY byte_ms DESC, key LIMIT ?`,
      ...params,
      TOP_STORAGE_ROWS,
    );
    const asked = this.sql.exec<Row>(
      `${select(key)} AND ${key} IN (SELECT value FROM json_each(?)) GROUP BY 1, 2`,
      ...params,
      JSON.stringify(keys),
    );
    const rows = new Map([...listed, ...asked].map((r) => [`${r.binding_id} ${r.key}`, toRow(r)]));
    return {
      totals: this.sql.exec<Row>(`${select("NULL")} GROUP BY 2`, ...params).map(toRow),
      rows: [...rows.values()],
      bindings: this.sql
        .exec<{ id: string; endpoint: string; bucket: string; usd: number | null }>(
          `SELECT b.id, b.endpoint, b.bucket, r.usd_per_gb_month AS usd
           FROM bindings b LEFT JOIN storage_rates r ON r.binding_id = b.id`,
        )
        .map(({ usd, ...binding }) => ({ ...binding, usdPerGbMonth: usd })),
    };
  }

  /** What a gigabyte costs in a bucket per month; null: use the list price, if one is known. */
  setStorageRate(bindingId: string, usd: number | null): void {
    if (usd === null) {
      this.sql.exec("DELETE FROM storage_rates WHERE binding_id = ?", bindingId);
      return;
    }
    this.sql.exec(
      "INSERT OR REPLACE INTO storage_rates (binding_id, usd_per_gb_month, set_at) VALUES (?, ?, ?)",
      bindingId,
      usd,
      this.now(),
    );
  }

  /**
   * Files nobody opened, downloaded or gave to a run for `days`, and that no
   * public link shows. A file only
   * counts as unused when its whole time was watched; otherwise nobody knows.
   */
  unused(
    days: number,
    storage: { bindingId: string; public: boolean } | null,
    options: { projectId?: string | null; limit: number },
  ): UnusedFiles {
    const watchedSince = Number(
      this.sql.exec<{ value: string }>("SELECT value FROM library_meta WHERE key = 'uses_since'")[0]
        ?.value,
    );
    const start = this.now() - days * 86_400_000;
    // A link handed out before may have been used once more until it ran out.
    const quietSince = start - LINK_LIFETIME_MS;
    const files = `WITH kept AS (
      SELECT a.id, a.name, a.kind, a.project_id, max(v.stored_at, a.indexed_at) AS there_since,
        a.created_at, v.binding_id,
        (SELECT total(w.bytes) FROM asset_versions w WHERE w.asset_id = a.id AND w.missing_at IS NULL) AS bytes,
        (SELECT count(*) FROM asset_versions w WHERE w.asset_id = a.id AND w.missing_at IS NULL) AS versions,
        max(ifnull((SELECT max(u.used_at) FROM asset_uses u WHERE u.asset_id = a.id), 0),
          ifnull((SELECT max(r.created_at) FROM run_inputs i JOIN runs r ON r.id = i.run_id
            WHERE i.asset_id = a.id), 0)) AS used_at
      FROM assets a JOIN asset_versions v ON v.asset_id = a.id AND v.version = a.current_version
      WHERE a.trashed_at IS NULL AND v.missing_at IS NULL AND a.project_id IS ifnull(?, a.project_id)
    ), judged AS (
      SELECT *, CASE
        WHEN used_at >= ? THEN 'in_use'
        WHEN id IN (${SHARED_FILES}) THEN 'in_use'
        WHEN there_since > ? OR used_at > ? THEN 'too_new'
        WHEN binding_id IS NOT ? THEN 'disconnected'
        WHEN ? THEN 'public'
        WHEN ? > ? THEN 'not_watched'
        ELSE 'unused' END AS state FROM kept)`;
    const params: SqlValue[] = [
      options.projectId ?? null,
      start,
      this.now(),
      this.now(),
      quietSince,
      quietSince,
      storage?.bindingId ?? null,
      storage?.public ? 1 : 0,
      watchedSince,
      start,
    ];
    const counts = new Map(
      this.sql
        .exec<{ state: string; files: number; bytes: number }>(
          `${files} SELECT state, count(*) AS files, total(bytes) AS bytes FROM judged GROUP BY state`,
          ...params,
        )
        .map((row) => [row.state, { files: Number(row.files), bytes: Number(row.bytes) }]),
    );
    const of = (state: string) => counts.get(state)?.files ?? 0;
    interface Row extends SqlRow {
      id: string;
      name: string;
      kind: string;
      project_id: string | null;
      binding_id: string;
      bytes: number;
      versions: number;
      created_at: number;
      used_at: number;
    }
    return {
      watchedSince,
      files: this.sql
        .exec<Row>(
          `${files} SELECT * FROM judged WHERE state = 'unused' ORDER BY bytes DESC, id LIMIT ?`,
          ...params,
          options.limit,
        )
        .map(
          (row): UnusedFile => ({
            assetId: row.id,
            name: row.name,
            kind: row.kind as MediaKind,
            projectId: row.project_id,
            bindingId: row.binding_id,
            bytes: Number(row.bytes),
            versions: Number(row.versions),
            createdAt: row.created_at,
            lastUsedAt: row.used_at || null,
          }),
        ),
      unused: counts.get("unused") ?? { files: 0, bytes: 0 },
      inUse: of("in_use"),
      notKnown: {
        too_new: of("too_new"),
        not_watched: of("not_watched"),
        public: of("public"),
        disconnected: of("disconnected"),
      },
    };
  }

  alerts(): CostAlert[] {
    return this.sql
      .exec<AlertRow>("SELECT * FROM cost_alerts ORDER BY created_at, rowid")
      .map(toAlert);
  }

  saveAlert(
    id: string | null,
    alert: Omit<CostAlert, "id" | "createdAt" | "crossedAt">,
  ): CostAlert | { problem: AlertProblem } {
    const known = this.alerts();
    const before = known.find((a) => a.id === id);
    if (id !== null && !before) return { problem: "alert_not_found" };
    if (id === null && known.length >= MAX_COST_ALERTS) return { problem: "limit_reached" };
    const { projectId } = alert;
    if (projectId && !this.sql.exec("SELECT 1 FROM projects WHERE id = ?", projectId).length) {
      return { problem: "project_not_found" };
    }
    // A changed limit is looked at afresh.
    const saved: CostAlert = {
      ...alert,
      id: id ?? newId("alr"),
      createdAt: before?.createdAt ?? this.now(),
      crossedAt: null,
    };
    this.sql.exec(
      `INSERT OR REPLACE INTO cost_alerts
         (id, name, metric, project_id, days, threshold, created_at, crossed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      saved.id,
      saved.name,
      saved.metric,
      saved.projectId,
      saved.days,
      saved.threshold,
      saved.createdAt,
    );
    return saved;
  }

  removeAlert(id: string): boolean {
    const known = this.sql.exec("SELECT 1 FROM cost_alerts WHERE id = ?", id).length > 0;
    this.sql.exec("DELETE FROM cost_alerts WHERE id = ?", id);
    return known;
  }

  /** Remember whether a limit is passed; true when that is new. */
  noteAlert(id: string, crossed: boolean): boolean {
    const before = this.alerts().find((alert) => alert.id === id);
    if (!before || crossed === (before.crossedAt !== null)) return false;
    this.sql.exec(
      "UPDATE cost_alerts SET crossed_at = ? WHERE id = ?",
      crossed ? this.now() : null,
      id,
    );
    return crossed;
  }
}
