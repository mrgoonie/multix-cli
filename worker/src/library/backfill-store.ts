/**
 * Progress of a scan of the bucket: the one that adds files stored before the
 * library existed, or the one that looks for files the bucket lost. One scan
 * of each kind runs at a time; its position is the last key seen, so it
 * continues after an error, a restart or a pause where it stopped.
 */

import type { SqlPort, SqlRow } from "../usage/sql-port.js";
import { retryDelay } from "./capture-queue.js";
import type { Backfill, BackfillConflict, BackfillState } from "./library-types.js";
import { newId } from "./names.js";

const MAX_CONFLICT_SAMPLES = 50;
/** A scan that keeps failing pauses after this many tries in a row, until it is resumed. */
const MAX_ATTEMPTS = 8;
const KEPT_RUNS = 20;

interface BackfillRow extends SqlRow {
  id: string;
  binding_id: string;
  dry_run: number;
  state: BackfillState;
  prefixes_json: string;
  prefix_index: number;
  last_key: string | null;
  scanned: number;
  added: number;
  existing: number;
  excluded: number;
  missing: number;
  conflicts: number;
  conflicts_json: string;
  attempts: number;
  due_at: number | null;
  error: string | null;
  started_at: number;
  updated_at: number;
}

export interface BackfillPage {
  scanned: number;
  added: number;
  existing: number;
  excluded: number;
  missing?: number;
  conflicts: BackfillConflict[];
  /** Null when the current directory is finished. */
  lastKey: string | null;
}

export interface BackfillStep {
  id: string;
  bindingId: string;
  dryRun: boolean;
  /** The folder to read next; undefined when every folder was read. */
  prefix: string | undefined;
  lastKey: string | null;
}

export type ScanKind = "backfill" | "check";
const ID_PREFIX: Record<ScanKind, string> = { backfill: "bf", check: "chk" };

export class BackfillStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
    private readonly kind: ScanKind = "backfill",
  ) {}

  private latestRow(): BackfillRow | undefined {
    return this.sql.exec<BackfillRow>(
      "SELECT * FROM backfills WHERE kind = ? ORDER BY started_at DESC, rowid DESC LIMIT 1",
      this.kind,
    )[0];
  }

  latest(): Backfill | null {
    const row = this.latestRow();
    if (!row) return null;
    return {
      id: row.id,
      bindingId: row.binding_id,
      dryRun: row.dry_run === 1,
      state: row.state,
      prefixes: JSON.parse(row.prefixes_json) as string[],
      scanned: row.scanned,
      added: row.added,
      existing: row.existing,
      excluded: row.excluded,
      missing: row.missing,
      conflicts: row.conflicts,
      conflictSamples: JSON.parse(row.conflicts_json) as BackfillConflict[],
      error: row.error,
      startedAt: row.started_at,
      updatedAt: row.updated_at,
    };
  }

  /** Start a scan, or return the unfinished one of the same bucket and kind, resumed. */
  start(bindingId: string, prefixes: readonly string[], dryRun: boolean): Backfill {
    const at = this.now();
    const open = this.latestRow();
    const same =
      open &&
      open.state !== "done" &&
      open.binding_id === bindingId &&
      (open.dry_run === 1) === dryRun &&
      open.prefixes_json === JSON.stringify(prefixes);
    if (same) {
      this.sql.exec(
        "UPDATE backfills SET state = 'running', attempts = 0, due_at = ?, updated_at = ? WHERE id = ?",
        at,
        at,
        open.id,
      );
    } else {
      this.sql.transaction(() => {
        this.sql.exec(
          "UPDATE backfills SET state = 'paused', due_at = NULL, error = 'replaced', updated_at = ? WHERE state = 'running' AND kind = ?",
          at,
          this.kind,
        );
        this.sql.exec(
          `INSERT INTO backfills (id, kind, binding_id, dry_run, state, prefixes_json, due_at, started_at, updated_at)
           VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
          newId(ID_PREFIX[this.kind]),
          this.kind,
          bindingId,
          dryRun ? 1 : 0,
          JSON.stringify(prefixes),
          at,
          at,
          at,
        );
        this.sql.exec(
          `DELETE FROM backfills WHERE kind = ?1 AND rowid NOT IN
             (SELECT rowid FROM backfills WHERE kind = ?1 ORDER BY started_at DESC, rowid DESC LIMIT ?2)`,
          this.kind,
          KEPT_RUNS,
        );
      });
    }
    return this.latest() as Backfill;
  }

  /** The next page to read, when a scan is due. */
  due(): BackfillStep | undefined {
    const row = this.latestRow();
    if (!row || row.state !== "running" || row.due_at === null || row.due_at > this.now()) {
      return undefined;
    }
    return {
      id: row.id,
      bindingId: row.binding_id,
      dryRun: row.dry_run === 1,
      prefix: (JSON.parse(row.prefixes_json) as string[])[row.prefix_index],
      lastKey: row.last_key,
    };
  }

  /** Add one page to the totals and move on; the caller writes the page's assets in the same transaction. */
  advance(id: string, page: BackfillPage): void {
    const row = this.latestRow();
    if (!row || row.id !== id || row.state !== "running") return;
    const at = this.now();
    const samples = JSON.parse(row.conflicts_json) as BackfillConflict[];
    samples.push(...page.conflicts.slice(0, MAX_CONFLICT_SAMPLES - samples.length));
    const nextIndex = page.lastKey === null ? row.prefix_index + 1 : row.prefix_index;
    const done = nextIndex >= (JSON.parse(row.prefixes_json) as string[]).length;
    this.sql.exec(
      `UPDATE backfills SET scanned = scanned + ?, added = added + ?, existing = existing + ?,
         excluded = excluded + ?, missing = missing + ?, conflicts = conflicts + ?, conflicts_json = ?, last_key = ?,
         prefix_index = ?, attempts = 0, error = NULL, state = ?, due_at = ?, updated_at = ?
       WHERE id = ?`,
      page.scanned,
      page.added,
      page.existing,
      page.excluded,
      page.missing ?? 0,
      page.conflicts.length,
      JSON.stringify(samples),
      page.lastKey,
      nextIndex,
      done ? "done" : "running",
      done ? null : at,
      at,
      id,
    );
  }

  /** Try the same page again later; pause after too many failures, or at once when `final`. */
  fail(id: string, error: string, final = false): void {
    const row = this.latestRow();
    if (!row || row.id !== id || row.state !== "running") return;
    const at = this.now();
    const pause = final || row.attempts + 1 >= MAX_ATTEMPTS;
    this.sql.exec(
      "UPDATE backfills SET attempts = attempts + 1, error = ?, state = ?, due_at = ?, updated_at = ? WHERE id = ?",
      error,
      pause ? "paused" : "running",
      pause ? null : at + retryDelay(row.attempts),
      at,
      id,
    );
  }

  nextDue(): number | null {
    const row = this.latestRow();
    return row?.state === "running" ? row.due_at : null;
  }
}
