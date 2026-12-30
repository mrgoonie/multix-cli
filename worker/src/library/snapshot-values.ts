/**
 * What the values in a backup may be. SQLite stores any value in any column,
 * and everything that reads the library trusts what is there, so a wrong one
 * has to be refused before it gets in: afterwards no command repairs it.
 */

import { VERDICTS } from "../../../src/video-analysis/analysis-document.js";
import { parseRecipe } from "../prompts/recipe-input.js";
import { type SnapshotPart, corrupt } from "./backup-format.js";
import { COLORS, REVIEW_STATES } from "./library-types.js";
import { SNAPSHOT_TABLES } from "./snapshot-tables.js";

/** Columns with a number, by name: a name means the same in every table. */
const WHOLE = new Set([
  "version",
  "current_version",
  "bytes",
  "favorite",
  "rating",
  "smart",
  "removed",
  "format",
  "position",
  "rerun_position",
  "cost_estimated",
  "trash_days",
  "draft_days",
  "days",
]);
const DECIMAL = new Set([
  "duration_s",
  "cost_usd",
  "usd_per_gb_month",
  "threshold",
  "start_s",
  "end_s",
]);
const TIME_RE = /_at$/;
const DAYS_RE = /^(?:.*_)?days$/;
const ID_RE = /^(?:.*_)?id$/;
const ID_VALUE_RE = /^[\w.:-]{1,200}$/;
/** Later than anything here is, and early enough to add days to it. */
const MAX_TIME = Date.UTC(9999, 11, 31);
const MAX_DAYS = 36_500;

type Check = (value: unknown) => boolean;
const isText: Check = (value) => typeof value === "string";
const listOf =
  (item: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(item);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isScalar: Check = (value) =>
  ["string", "number", "boolean"].includes(typeof value) || listOf(isText)(value);
const isSettings: Check = (value) => isRecord(value) && Object.values(value).every(isScalar);

/** Columns with JSON, or with one of a few words. */
const CHECKS: Record<string, Check> = {
  color: (value) => (COLORS as readonly unknown[]).includes(value),
  review: (value) => (REVIEW_STATES as readonly unknown[]).includes(value),
  filter_json: parsed(isRecord),
  verdict: (value) => (VERDICTS as readonly unknown[]).includes(value),
  generation_json: parsed(isRecord),
  analyzer_json: parsed(isRecord),
  segment_json: parsed(
    (segment) => isRecord(segment) && listOf(isText)(segment.tags) && Array.isArray(segment.issues),
  ),
  outputs_json: parsed(listOf((file) => isRecord(file) && isText(file.name) && isText(file.state))),
  receipts_json: parsed(listOf(isText)),
  examples_json: parsed(listOf(isText)),
  recipe_json: parsed((recipe) => {
    parseRecipe(recipe);
    return true;
  }),
  request_json: parsed(
    (run) =>
      isRecord(run) &&
      listOf(isText)(run.args) &&
      isSettings(run.options) &&
      isSettings(run.applied) &&
      listOf(isText)(run.redacted),
  ),
};

function parsed(check: Check): Check {
  return (value) => {
    try {
      return check(JSON.parse(String(value)));
    } catch {
      return false;
    }
  };
}

export type ColumnType = "INTEGER" | "REAL" | "TEXT";

export function columnType(name: string): ColumnType {
  if (DECIMAL.has(name)) return "REAL";
  return WHOLE.has(name) || TIME_RE.test(name) ? "INTEGER" : "TEXT";
}

function isValid(name: string, value: unknown): boolean {
  if (value === null) return true;
  const type = columnType(name);
  if (type === "TEXT") {
    if (typeof value !== "string") return false;
    return ID_RE.test(name) ? ID_VALUE_RE.test(value) : (CHECKS[name]?.(value) ?? true);
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return false;
  if (type === "REAL") return true;
  const max = TIME_RE.test(name) ? MAX_TIME : DAYS_RE.test(name) ? MAX_DAYS : undefined;
  return Number.isSafeInteger(value) && value <= (max ?? value);
}

/** Throws `backup_corrupt` for a part with a value that its column cannot have. */
export function checkValues({ table, columns, rows }: SnapshotPart): void {
  const known = new Set(SNAPSHOT_TABLES[table]?.columns);
  const bad = (name: string) => corrupt(`${table}.${name} has a value that cannot be there`);
  for (const row of rows) {
    columns.forEach((name, at) => {
      if (known.has(name) && !isValid(name, row[at] ?? null)) throw bad(name);
    });
  }
}
