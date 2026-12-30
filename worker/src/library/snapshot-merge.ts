/**
 * Puts the rows of a checked backup into the library. Ids never change, and
 * what the library already has always wins: a row is added when its id is not
 * there, and left alone when it is. So the same backup can be restored again
 * at any time, and an old one never undoes what people did since.
 */

import { parseQaRun } from "../../../src/video-qa/validation.js";
import type { SqlPort, SqlRow, SqlValue } from "../usage/sql-port.js";
import { type SnapshotPart, corrupt } from "./backup-format.js";
import type { RestoreConflict, RestoreReport, TableReport } from "./backup-types.js";
import { MAX_COST_ALERTS } from "./cost-types.js";
import { searchable } from "./media-kind.js";
import { nameKey } from "./names.js";
import { MAX_PROMPTS } from "./prompt-store.js";
import { insertQa } from "./qa-store.js";
import { SNAPSHOT_TABLES } from "./snapshot-tables.js";

const SAMPLES = 50;
/** Tables whose rows belong to a row of another table, by its id: they come and stay with it. */
const FOLLOWS: Record<string, { column: string; table: string }> = {
  collection_filters: { column: "collection_id", table: "collections" },
  asset_tags: { column: "asset_id", table: "assets" },
  asset_descriptions: { column: "asset_id", table: "assets" },
  ai_tags: { column: "asset_id", table: "assets" },
  asset_uses: { column: "asset_id", table: "assets" },
  asset_analyses: { column: "asset_id", table: "assets" },
  asset_segments: { column: "asset_id", table: "assets" },
  asset_qa_runs: { column: "asset_id", table: "assets" },
  run_inputs: { column: "run_id", table: "runs" },
};
/** Tables with a name nobody else may have. */
const NAMED = ["projects", "folders", "collections"];

export interface MergeOptions {
  /** The bucket each bucket of the backup is now; the same id when it did not move. */
  bindings: ReadonlyMap<string, string>;
  connected: string;
  now: number;
}

type Row = Record<string, SqlValue>;

function sample<T>(list: T[], item: T): void {
  if (list.length < SAMPLES) list.push(item);
}

const same = (a: SqlRow, b: Row): boolean =>
  Object.keys(b).every((name) => name === "crossed_at" || a[name] === b[name]);

/** Whether two rows are the same stored file, wherever its bucket is. */
const sameContent = (a: SqlRow, b: Row): boolean =>
  a.object_key === b.object_key &&
  a.bytes === b.bytes &&
  (a.sha256 === b.sha256 || a.sha256 === null || b.sha256 === null);

export class SnapshotMerge {
  readonly report: RestoreReport = {
    tables: {},
    renamed: [],
    aliases_dropped: [],
    conflicts: [],
    conflict_count: 0,
    moved: 0,
    disconnected: 0,
  };
  /** Restored versions in the connected bucket. */
  readonly files: { assetId: string; version: number }[] = [];
  /** Ids this restore added, by table. */
  private readonly added = new Map<string, Set<string>>();
  private settled = false;

  constructor(
    private readonly sql: SqlPort,
    private readonly options: MergeOptions,
  ) {
    for (const table of Object.keys(SNAPSHOT_TABLES)) {
      this.report.tables[table] = { in_backup: 0, added: 0, unchanged: 0, kept: 0 };
    }
  }

  /** The parts have to come in the order of SNAPSHOT_TABLES, with values checkValues accepts. */
  add(part: SnapshotPart): void {
    const known = SNAPSHOT_TABLES[part.table]?.columns;
    if (!known || !Array.isArray(part.rows)) throw corrupt("it has a table nobody knows");
    if (part.table !== "assets" && part.table !== "asset_versions") this.settleAssets();
    const at = known.flatMap((name): [string, number][] => {
      const index = part.columns.indexOf(name);
      return index < 0 ? [] : [[name, index]];
    });
    for (const values of part.rows) {
      const row = Object.fromEntries(at.map(([name, index]) => [name, values[index] ?? null]));
      this.count(part.table).in_backup++;
      this.count(part.table)[this.merge(part.table, row)]++;
    }
  }

  private count(table: string): TableReport {
    return this.report.tables[table] as TableReport;
  }

  private merge(table: string, row: Row): "added" | "unchanged" | "kept" {
    if (table === "bindings") return this.binding(row);
    if (table === "asset_versions") return this.version(row);
    if (table === "storage_rates" && this.moved(row.binding_id)) return "kept";
    if (table === "cost_alerts") {
      // The new server has to find out by itself that the limit is passed.
      row.crossed_at = null;
      const [{ n = 0 } = {}] = this.sql.exec<{ n: number }>(
        "SELECT count(*) AS n FROM cost_alerts",
      );
      if (n >= MAX_COST_ALERTS && !this.existing(table, row)) return "kept";
    }
    if (table === "prompts") {
      const [{ n = 0 } = {}] = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM prompts");
      if (n >= MAX_PROMPTS && !this.existing(table, row)) return "kept";
    }
    const owner = FOLLOWS[table];
    if (owner && !this.isNew(owner.table, row[owner.column])) {
      return this.existing(table, row) ? "unchanged" : "kept";
    }
    if (table === "collection_assets" && !this.joins(row)) {
      return this.existing(table, row) ? "unchanged" : "kept";
    }
    const existing = this.existing(table, row);
    if (existing) return same(existing, row) ? "unchanged" : "kept";
    if (table === "asset_qa_runs") {
      // Derive the index again from the validated payload instead of trusting backup columns.
      let run: ReturnType<typeof parseQaRun>;
      try {
        run = parseQaRun(JSON.parse(String(row.run_json)));
      } catch {
        throw corrupt("an invalid video QA run");
      }
      if (run.key !== row.run_key) throw corrupt("a video QA key does not match its run");
      return insertQa(this.sql, String(row.asset_id), Number(row.version), run, true)
        ? "added"
        : "kept";
    }
    if (NAMED.includes(table)) this.freeName(table, row);
    if (table === "assets") this.freeAlias(row);
    this.insert(table, row);
    if (table === "asset_analyses") {
      this.sql.exec(
        `INSERT OR REPLACE INTO analysis_pending (asset_id, version)
         SELECT ?, ? FROM library_meta WHERE key = 'd1_video_qa'`,
        row.asset_id ?? null,
        row.version ?? null,
      );
    }
    if (typeof row.id === "string") this.remember(table, row.id);
    return "added";
  }

  /** A file goes back into a collection when one of the two is new here; else people took it out. */
  private joins({ asset_id: asset, collection_id: collection }: Row): boolean {
    const news = this.isNew("assets", asset) || this.isNew("collections", collection);
    return news && this.has("assets", asset) && this.has("collections", collection);
  }

  private binding(row: Row): "added" | "unchanged" {
    if (this.moved(row.id) || this.existing("bindings", row)) return "unchanged";
    this.insert("bindings", row);
    return "added";
  }

  private moved(id: SqlValue | undefined): boolean {
    return this.options.bindings.get(String(id)) !== id;
  }

  private version(row: Row): "added" | "unchanged" | "kept" {
    const from = String(row.binding_id);
    const to = this.options.bindings.get(from) ?? from;
    const [assetId, version] = [String(row.asset_id), Number(row.version)];
    const existing = this.existing("asset_versions", row);
    const conflict = (reason: RestoreConflict["reason"]) => {
      this.report.conflict_count++;
      sample(this.report.conflicts, { asset_id: assetId, version, reason });
      return "kept" as const;
    };
    if (existing && !sameContent(existing, row)) return conflict("other_content");
    if (existing && (existing.binding_id !== from || to === from)) {
      this.track(assetId, version, String(existing.binding_id));
      return "unchanged";
    }
    const taken = this.sql.exec(
      "SELECT 1 AS n FROM asset_versions WHERE binding_id = ? AND object_key = ?",
      to,
      row.object_key ?? null,
    );
    if (taken.length > 0) return conflict("object_in_use");
    // Nobody has seen the file in its new bucket yet.
    const missing = to === from ? (row.missing_at ?? null) : this.options.now;
    this.track(assetId, version, to);
    if (existing) {
      this.sql.exec(
        "UPDATE asset_versions SET binding_id = ?, missing_at = ? WHERE asset_id = ? AND version = ?",
        to,
        missing,
        assetId,
        version,
      );
      this.report.moved++;
      return "unchanged";
    }
    // Deleted for good after the backup, and wanted back: storing it is no longer refused.
    this.sql.exec(
      "DELETE FROM purged_objects WHERE binding_id = ? AND object_key = ?",
      to,
      row.object_key ?? null,
    );
    this.insert("asset_versions", { ...row, binding_id: to, missing_at: missing });
    return "added";
  }

  private track(assetId: string, version: number, binding: string): void {
    if (binding === this.options.connected) this.files.push({ assetId, version });
    else this.report.disconnected++;
  }

  /** After the last part. */
  finish(): RestoreReport {
    this.settleAssets();
    return this.report;
  }

  /** Once all versions are read: a file none of whose versions could be added is not one. */
  private settleAssets(): void {
    const added = this.added.get("assets");
    if (!added || this.settled) return;
    this.settled = true;
    for (const id of added) {
      const versions = this.sql.exec<{ version: number }>(
        "SELECT version FROM asset_versions WHERE asset_id = ? ORDER BY version DESC",
        id,
      );
      if (versions.length === 0) {
        this.sql.exec("DELETE FROM assets WHERE id = ?", id);
        added.delete(id);
        this.count("assets").added--;
        this.count("assets").kept++;
        continue;
      }
      this.sql.exec(
        `UPDATE assets SET current_version = ? WHERE id = ? AND NOT EXISTS
           (SELECT 1 FROM asset_versions v WHERE v.asset_id = assets.id AND v.version = assets.current_version)`,
        versions[0]?.version ?? null,
        id,
      );
    }
  }
  private freeName(table: string, row: Row): void {
    const from = String(row.name);
    const place = table === "folders" ? "AND ifnull(parent_id, '') = ifnull(?, '')" : "";
    const params = table === "folders" ? [row.parent_id ?? null] : [];
    for (let n = 2; ; n++) {
      const taken = this.sql.exec(
        `SELECT 1 AS n FROM ${table} WHERE name_key = ? ${place}`,
        row.name_key ?? null,
        ...params,
      );
      if (taken.length === 0) break;
      row.name = `${from} (${n})`;
      row.name_key = nameKey(row.name);
      if (table === "projects") row.search_text = searchable(row.name);
    }
    if (row.name !== from) {
      sample(this.report.renamed, { id: String(row.id), from, to: String(row.name) });
    }
  }

  private freeAlias(row: Row): void {
    // A file in the trash keeps its alias; the trash settles it when the file comes back.
    if (!row.alias || row.trashed_at) return;
    const taken = this.sql.exec(
      "SELECT 1 AS n FROM assets WHERE project_id = ? AND alias = ? AND trashed_at IS NULL",
      row.project_id ?? null,
      row.alias,
    );
    if (taken.length === 0) return;
    sample(this.report.aliases_dropped, {
      asset_id: String(row.id),
      alias: String(row.alias),
    });
    row.alias = null;
  }

  private remember(table: string, id: string): void {
    const ids = this.added.get(table) ?? new Set();
    ids.add(id);
    this.added.set(table, ids);
  }

  private isNew(table: string, id: SqlValue | undefined): boolean {
    return this.added.get(table)?.has(String(id)) ?? false;
  }

  private has(table: string, id: SqlValue | undefined): boolean {
    return this.sql.exec(`SELECT 1 AS n FROM ${table} WHERE id = ?`, id ?? null).length > 0;
  }

  private existing(table: string, row: Row): SqlRow | undefined {
    const key = KEYS[table] ?? ["id"];
    return this.sql.exec(
      `SELECT * FROM ${table} WHERE ${key.map((name) => `${name} = ?`).join(" AND ")}`,
      ...key.map((name) => row[name] ?? null),
    )[0];
  }

  private insert(table: string, row: Row): void {
    const names = Object.keys(row);
    try {
      this.sql.exec(
        `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
        ...names.map((name) => row[name] ?? null),
      );
    } catch (error) {
      // A value that has to be there is not, or one that is there once comes twice.
      if (!/constraint failed/i.test(String(error))) throw error;
      throw corrupt(`a row of ${table} does not fit in the library`);
    }
  }
}

/** Primary keys of the tables that have no `id`. */
const KEYS: Record<string, string[]> = {
  project_labels: ["label_key"],
  collection_filters: ["collection_id", "version"],
  asset_versions: ["asset_id", "version"],
  asset_tags: ["asset_id", "tag"],
  asset_descriptions: ["asset_id"],
  ai_tags: ["asset_id", "tag"],
  asset_uses: ["asset_id", "kind"],
  asset_analyses: ["asset_id", "version"],
  asset_segments: ["asset_id", "version", "position"],
  asset_qa_runs: ["asset_id", "version", "run_key"],
  collection_assets: ["collection_id", "asset_id"],
  run_inputs: ["run_id", "position"],
  library_policies: ["scope"],
  storage_rates: ["binding_id"],
};
