/**
 * The numbers of the account's files for a search by meaning, in the account's
 * own database. They are made from data of the library and can be made again,
 * so they go when the owner turns AI or the search off, picks another model,
 * allows less content or leaves a project out.
 */

import type { PromptFilter } from "../../../src/prompts/types.js";
import type { SqlPort, SqlValue } from "../usage/sql-port.js";
import { type AiSettings, settingsFor } from "./ai-types.js";
import { assetConditions } from "./asset-filter.js";
import { FROM_ASSETS } from "./asset-row.js";
import { identityOf, likeness, textMark, unpackVector } from "./embedding.js";
import type { AssetFilter } from "./library-types.js";
import { promptConditions } from "./prompt-store.js";

/** Files one search compares at most, the newest first. */
export const MAX_COMPARED = 5_000;
const PAGE = 500;
/** Searches whose numbers are kept, so that repeating one costs nothing. */
const MAX_SEARCHES = 300;

export interface Scored {
  id: string;
  score: number;
}

export interface Closest {
  /** The closest files, best first. */
  best: Scored[];
  /** The files that were asked for by name, in no order. */
  apart: Scored[];
  compared: number;
  /** More files match than are compared. */
  more: boolean;
}

/** The numbers that count under these settings; null when a search by meaning is not allowed. */
export function identityFor(settings: AiSettings): string | null {
  if (!settings.enabled || !settings.semanticSearch) return null;
  const { provider, model } = settingsFor(settings, "embed");
  return identityOf(provider, model);
}

export class EmbeddingStore {
  constructor(
    readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  save(
    file: { assetId: string; version: number },
    made: { identity: string; text: string; vector: string; runId: string },
  ): void {
    // The file may be gone by the time the answer is here.
    this.sql.exec(
      `INSERT OR REPLACE INTO asset_embeddings
         (asset_id, version, identity, text_mark, vector, run_id, created_at)
       SELECT id, ?, ?, ?, ?, ?, ? FROM assets WHERE id = ?`,
      file.version,
      made.identity,
      textMark(made.text),
      made.vector,
      made.runId,
      this.now(),
      file.assetId,
    );
  }

  /** Whether the numbers of this version were made by this model from this very text. */
  isCurrent(assetId: string, version: number, identity: string, text: string): boolean {
    return (
      this.sql.exec(
        "SELECT 1 FROM asset_embeddings WHERE asset_id = ? AND version = ? AND identity = ? AND text_mark = ?",
        assetId,
        version,
        identity,
        textMark(text),
      ).length > 0
    );
  }

  /** Those of the version a file shows now. */
  of(assetId: string, identity: string): Float32Array | null {
    const row = this.sql.exec<{ vector: string }>(
      `SELECT e.vector ${FROM_ASSETS} JOIN asset_embeddings e ON e.asset_id = a.id AND e.version = v.version
       WHERE a.id = ? AND e.identity = ? AND a.trashed_at IS NULL`,
      assetId,
      identity,
    )[0];
    return row ? unpackVector(row.vector) : null;
  }

  savePrompt(
    prompt: { id: string; version: number },
    made: { identity: string; text: string; vector: string; runId: string },
  ): void {
    // Only while the entry is the one that was sent (`version` is its updated_at).
    this.sql.exec(
      `INSERT OR REPLACE INTO prompt_embeddings
         (prompt_id, identity, text_mark, vector, run_id, created_at)
       SELECT id, ?, ?, ?, ?, ? FROM prompts WHERE id = ? AND updated_at = ?`,
      made.identity,
      textMark(made.text),
      made.vector,
      made.runId,
      this.now(),
      prompt.id,
      prompt.version,
    );
  }

  isPromptCurrent(id: string, identity: string, text: string): boolean {
    return (
      this.sql.exec(
        "SELECT 1 FROM prompt_embeddings WHERE prompt_id = ? AND identity = ? AND text_mark = ?",
        id,
        identity,
        textMark(text),
      ).length > 0
    );
  }

  private promptsWhere(filter: PromptFilter, identity: string) {
    const { where, params } = promptConditions(filter);
    return {
      from: "prompts p JOIN prompt_embeddings e ON e.prompt_id = p.id",
      where: ["e.identity = ?", ...where].join(" AND "),
      params: [identity, ...params] as SqlValue[],
    };
  }

  /** How many prompts can be found by meaning. */
  countPrompts(identity: string, filter: PromptFilter = {}): number {
    const { from, where, params } = this.promptsWhere(filter, identity);
    const row = this.sql.exec<{ n: number }>(
      `SELECT count(*) AS n FROM ${from} WHERE ${where}`,
      ...params,
    )[0];
    return Number(row?.n ?? 0);
  }

  /** As `closest`, over the prompts that match the filter. */
  closestPrompts(
    to: Float32Array,
    identity: string,
    filter: PromptFilter,
    limit: number,
    apart: ReadonlySet<string> = new Set(),
  ): Closest {
    const { from, where, params } = this.promptsWhere(filter, identity);
    return this.scan(
      to,
      `SELECT p.id, e.vector FROM ${from} WHERE ${where} ORDER BY p.updated_at DESC, p.id`,
      params,
      limit,
      apart,
      () => this.countPrompts(identity, filter),
    );
  }

  /** Drop what the settings no longer allow or cannot use. */
  prune(settings: AiSettings): void {
    if (!settings.enabled || !settings.semanticSearch) {
      this.clear();
      return;
    }
    const { provider, model } = settingsFor(settings, "embed");
    const identity = identityOf(provider, model);
    this.sql.exec("DELETE FROM asset_embeddings WHERE identity != ?", identity);
    this.sql.exec("DELETE FROM search_embeddings WHERE identity != ?", identity);
    this.sql.exec("DELETE FROM prompt_embeddings WHERE identity != ?", identity);
    if (settings.excludedProjects.length === 0) return;
    this.sql.exec(
      `DELETE FROM asset_embeddings WHERE asset_id IN
         (SELECT id FROM assets WHERE project_id IN (SELECT value FROM json_each(?)))`,
      JSON.stringify(settings.excludedProjects),
    );
  }

  clear(): void {
    this.sql.exec("DELETE FROM asset_embeddings");
    this.sql.exec("DELETE FROM search_embeddings");
    this.sql.exec("DELETE FROM prompt_embeddings");
  }

  /** How many files can be found by meaning. */
  count(identity: string, filters: AssetFilter[] = [{}]): number {
    const { where, params } = this.conditions(filters, identity);
    const row = this.sql.exec<{ n: number }>(
      `SELECT count(*) AS n ${FROM_ASSETS} JOIN asset_embeddings e ON e.asset_id = a.id AND e.version = v.version
       WHERE ${where}`,
      ...params,
    )[0];
    return Number(row?.n ?? 0);
  }

  private conditions(filters: AssetFilter[], identity: string) {
    // The same conditions as the file list has: nothing in the trash, only this account's rows.
    const found = filters.map(assetConditions);
    return {
      where: ["e.identity = ?", ...found.flatMap((c) => c.where)].join(" AND "),
      params: [identity, ...found.flatMap((c) => c.params)],
    };
  }

  /** The files that match every filter and are closest to `to`. */
  closest(
    to: Float32Array,
    identity: string,
    filters: AssetFilter[],
    limit: number,
    /** These are told apart, whatever their place. */
    apart: ReadonlySet<string> = new Set(),
  ): Closest {
    const { where, params } = this.conditions(filters, identity);
    return this.scan(
      to,
      `SELECT a.id, e.vector ${FROM_ASSETS} JOIN asset_embeddings e ON e.asset_id = a.id AND e.version = v.version
       WHERE ${where} ORDER BY a.created_at DESC, a.id DESC`,
      params,
      limit,
      apart,
      () => this.count(identity, filters),
    );
  }

  private scan(
    to: Float32Array,
    select: string,
    params: SqlValue[],
    limit: number,
    apart: ReadonlySet<string>,
    total: () => number,
  ): Closest {
    const best: Scored[] = [];
    const named: Scored[] = [];
    let compared = 0;
    for (let offset = 0; offset < MAX_COMPARED; offset += PAGE) {
      const page = this.sql.exec<{ id: string; vector: string }>(
        `${select} LIMIT ? OFFSET ?`,
        ...params,
        PAGE,
        offset,
      );
      compared += page.length;
      for (const { id, vector } of page) {
        const score = likeness(to, vector);
        (apart.has(id) ? named : best).push({ id, score });
      }
      best.sort((x, y) => y.score - x.score);
      best.length = Math.min(best.length, limit);
      if (page.length < PAGE) return { best, apart: named, compared, more: false };
    }
    return { best, apart: named, compared, more: total() > compared };
  }

  /** The numbers of an earlier search. It is kept by a hash, never by its words. */
  search(text: string, identity: string): Float32Array | null {
    const mark = textMark(`${identity}\n${text}`);
    const row = this.sql.exec<{ vector: string }>(
      "SELECT vector FROM search_embeddings WHERE mark = ?",
      mark,
    )[0];
    if (!row) return null;
    this.sql.exec("UPDATE search_embeddings SET used_at = ? WHERE mark = ?", this.now(), mark);
    return unpackVector(row.vector);
  }

  saveSearch(text: string, identity: string, vector: string): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO search_embeddings (mark, identity, vector, used_at) VALUES (?, ?, ?, ?)",
      textMark(`${identity}\n${text}`),
      identity,
      vector,
      this.now(),
    );
    this.sql.exec(
      `DELETE FROM search_embeddings WHERE mark IN
         (SELECT mark FROM search_embeddings ORDER BY used_at DESC, rowid DESC LIMIT -1 OFFSET ?)`,
      MAX_SEARCHES,
    );
  }
}
