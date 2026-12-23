/**
 * Collections: files gathered from anywhere, each in as many collections as
 * people like. Only ids are kept, so a file in two collections is still one
 * object. A smart collection has a filter instead of members; every change of
 * the filter is a new version, and the files that match are found when it is
 * read, so a new file joins by itself.
 */

import type { SqlPort } from "../usage/sql-port.js";
import type {
  AssetFilter,
  Collection,
  CollectionDetails,
  CollectionProblem,
  SavedFilter,
} from "./library-types.js";
import { nameKey, newId } from "./names.js";
import { type FilterInput, parseFilter } from "./organise-input.js";

export const MAX_COLLECTIONS = 500;
/** Format of `filter_json`: the filter fields of the API (FILTER_FIELDS). */
const FILTER_FORMAT = 1;
const MAX_VERSIONS_LISTED = 20;

export type CollectionResult = { collection: Collection } | { problem: CollectionProblem };

interface CollectionRow {
  [column: string]: string | number | null;
  id: string;
  name: string;
  smart: number;
  created_at: number;
  files: number;
}

interface FilterRow {
  [column: string]: string | number | null;
  version: number;
  format: number;
  filter_json: string;
  created_at: number;
}

const SELECT = `SELECT c.*, (SELECT count(*) FROM collection_assets m JOIN assets a ON a.id = m.asset_id
    WHERE m.collection_id = c.id AND a.trashed_at IS NULL) AS files FROM collections c`;

const toFilter = (row: FilterRow): SavedFilter => ({
  version: row.version,
  filter: JSON.parse(row.filter_json) as Record<string, unknown>,
  createdAt: row.created_at,
});

/** The filter to run. It is checked again, so what is stored can only ever become bound values. */
export const savedFilter = ({ filter }: SavedFilter): AssetFilter =>
  parseFilter(filter as FilterInput);

/** Tells whether the folder and the project a filter names are still there. */
type FindProblem = (filter: AssetFilter) => Collection["problem"];

export class CollectionStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
    private readonly findProblem: FindProblem,
  ) {}

  private filters(id: string, limit: number): SavedFilter[] {
    return this.sql
      .exec<FilterRow>(
        "SELECT * FROM collection_filters WHERE collection_id = ? ORDER BY version DESC LIMIT ?",
        id,
        limit,
      )
      .map(toFilter);
  }

  private toCollection(row: CollectionRow): Collection {
    const smart = row.smart === 1;
    const filter = smart ? (this.filters(row.id, 1)[0] ?? null) : null;
    return {
      id: row.id,
      name: row.name,
      filter,
      files: smart ? null : Number(row.files),
      problem: filter && this.findProblem(savedFilter(filter)),
      createdAt: row.created_at,
    };
  }

  list(): Collection[] {
    return this.sql
      .exec<CollectionRow>(`${SELECT} ORDER BY c.name_key`)
      .map((row) => this.toCollection(row));
  }

  get(id: string): Collection | null {
    const row = this.sql.exec<CollectionRow>(`${SELECT} WHERE c.id = ?`, id)[0];
    return row ? this.toCollection(row) : null;
  }

  details(id: string, count: (filter: AssetFilter) => number): CollectionDetails | null {
    const collection = this.get(id);
    if (!collection) return null;
    const { filter } = collection;
    return {
      ...collection,
      files: filter ? count(savedFilter(filter)) : collection.files,
      versions: filter ? this.filters(id, MAX_VERSIONS_LISTED) : [],
    };
  }

  private taken(name: string, except = ""): boolean {
    return (
      this.sql.exec(
        "SELECT id FROM collections WHERE name_key = ? AND id <> ?",
        nameKey(name),
        except,
      ).length > 0
    );
  }

  private addFilter(id: string, version: number, filter: Record<string, unknown>): void {
    this.sql.exec(
      "INSERT INTO collection_filters (collection_id, version, format, filter_json, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      version,
      FILTER_FORMAT,
      JSON.stringify(filter),
      this.now(),
    );
  }

  /** `filter` is a checked filter as organise-input.ts returns it; with one the collection is smart. */
  create(name: string, filter: Record<string, unknown> | null): CollectionResult {
    if (this.taken(name)) return { problem: "name_taken" };
    const total = Number(this.sql.exec("SELECT count(*) AS n FROM collections")[0]?.n);
    if (total >= MAX_COLLECTIONS) return { problem: "limit_reached" };
    const id = newId("col");
    const at = this.now();
    this.sql.transaction(() => {
      this.sql.exec(
        "INSERT INTO collections (id, name, name_key, smart, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        name,
        nameKey(name),
        filter ? 1 : 0,
        at,
        at,
      );
      if (filter) this.addFilter(id, 1, filter);
    });
    return { collection: this.get(id) as Collection };
  }

  update(
    id: string,
    change: { name?: string; filter?: Record<string, unknown> },
  ): CollectionResult {
    const collection = this.get(id);
    if (!collection) return { problem: "collection_not_found" };
    const name = change.name ?? collection.name;
    if (this.taken(name, id)) return { problem: "name_taken" };
    const { filter: before } = collection;
    if (change.filter && !before) return { problem: "wrong_collection_kind" };
    this.sql.transaction(() => {
      this.sql.exec(
        "UPDATE collections SET name = ?, name_key = ?, updated_at = ? WHERE id = ?",
        name,
        nameKey(name),
        this.now(),
        id,
      );
      if (change.filter && before) {
        const same = JSON.stringify(before.filter) === JSON.stringify(change.filter);
        if (!same) this.addFilter(id, before.version + 1, change.filter);
      }
    });
    return { collection: this.get(id) as Collection };
  }

  /** Remove a collection; its files stay in the library. */
  remove(id: string): CollectionResult {
    const collection = this.get(id);
    if (!collection) return { problem: "collection_not_found" };
    this.sql.transaction(() => {
      this.sql.exec("DELETE FROM collections WHERE id = ?", id);
      this.sql.exec("DELETE FROM collection_assets WHERE collection_id = ?", id);
      this.sql.exec("DELETE FROM collection_filters WHERE collection_id = ?", id);
    });
    return { collection };
  }
}
