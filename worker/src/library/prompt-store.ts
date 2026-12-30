/**
 * Prompt library rows in the account's database (no storage bucket needed).
 * The recipe is one JSON document; facets are read from it, so nothing has to
 * be kept in step. Input is checked before it gets here (prompts/recipe-input.ts).
 */

import type { PromptFilter, PromptRecipe } from "../../../src/prompts/types.js";
import type { SqlPort, SqlRow, SqlValue } from "../usage/sql-port.js";
import { searchable } from "./media-kind.js";

export const MAX_PROMPTS = 5000;
/** Durable Object SQLite refuses an expression tree deeper than 100 terms. */
const MAX_QUERY_WORDS = 32;

export interface PromptRow extends SqlRow {
  id: string;
  recipe_json: string;
  examples_json: string;
  created_at: number;
  updated_at: number;
}

export interface PromptPage {
  rows: PromptRow[];
  total: number;
}

const COLUMNS = "id, recipe_json, examples_json, created_at, updated_at";

/** Filters on one value of the recipe. */
const SCALARS = {
  kind: "json_extract(recipe_json, '$.kind')",
  modality: "json_extract(recipe_json, '$.modality')",
  platform: "lower(json_extract(recipe_json, '$.source.platform'))",
} as const;
/** Filters on a value being in a list of the recipe. */
const LISTS = {
  style: "$.facets.styles",
  use_case: "$.facets.use_cases",
  technique: "$.facets.techniques",
  mood: "$.facets.moods",
  tag: "$.tags",
} as const;

export function promptSearchText(recipe: PromptRecipe): string {
  const { facets, source } = recipe;
  return searchable(
    [
      recipe.title,
      recipe.summary,
      ...Object.values(recipe.style).flat(),
      ...recipe.prompts.map((p) => p.prompt),
      recipe.source_prompt ?? "",
      ...recipe.tags,
      ...facets.styles,
      ...facets.use_cases,
      ...facets.techniques,
      ...facets.moods,
      source.author ?? "",
    ].join(" "),
  );
}

/** The conditions of a filter on the `prompts` table. */
export function promptConditions(filter: PromptFilter): { where: string[]; params: SqlValue[] } {
  const where: string[] = [];
  const params: SqlValue[] = [];
  for (const [name, column] of Object.entries(SCALARS)) {
    const value = filter[name as keyof typeof SCALARS];
    if (value === undefined) continue;
    where.push(`${column} = ?`);
    params.push(value);
  }
  for (const [name, path] of Object.entries(LISTS)) {
    const value = filter[name as keyof typeof LISTS];
    if (value === undefined) continue;
    where.push(`EXISTS (SELECT 1 FROM json_each(recipe_json, '${path}') WHERE value = ?)`);
    params.push(value);
  }
  // The same rule as the local library (src/prompts/filter.ts).
  if (filter.model !== undefined) {
    where.push(`(EXISTS (SELECT 1 FROM json_each(recipe_json, '$.models') WHERE value = ?)
      OR EXISTS (SELECT 1 FROM json_each(recipe_json, '$.prompts')
        WHERE json_extract(value, '$.target') = ?))`);
    params.push(filter.model, filter.model);
  }
  const words = searchable(filter.q ?? "")
    .split(" ")
    .filter(Boolean);
  for (const word of words.slice(0, MAX_QUERY_WORDS)) {
    where.push("instr(search_text, ?) > 0");
    params.push(word);
  }
  return { where, params };
}

export class PromptStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  get(id: string): PromptRow | null {
    return this.sql.exec<PromptRow>(`SELECT ${COLUMNS} FROM prompts WHERE id = ?`, id)[0] ?? null;
  }

  /** `limit`: the account is full. An id that exists already is returned unchanged. */
  create(
    id: string,
    recipe: PromptRecipe,
    examples: string[],
  ): { row: PromptRow; created: boolean } | "limit" {
    return this.sql.transaction(() => {
      const existing = this.get(id);
      if (existing) return { row: existing, created: false };
      const [{ n = 0 } = {}] = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM prompts");
      if (n >= MAX_PROMPTS) return "limit";
      const at = this.now();
      this.sql.exec(
        `INSERT INTO prompts (${COLUMNS}, search_text) VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        JSON.stringify(recipe),
        JSON.stringify(examples),
        at,
        at,
        promptSearchText(recipe),
      );
      return { row: this.get(id) as PromptRow, created: true };
    });
  }

  /** `changed`: the row is no longer the one `seen` was read from, so nothing was written. */
  update(
    id: string,
    recipe: PromptRecipe,
    examples: string[],
    seen: Pick<PromptRow, "recipe_json" | "examples_json">,
  ): PromptRow | "changed" | null {
    const current = this.get(id);
    if (!current) return null;
    if (current.recipe_json !== seen.recipe_json || current.examples_json !== seen.examples_json) {
      return "changed";
    }
    this.sql.exec(
      "UPDATE prompts SET recipe_json = ?, examples_json = ?, search_text = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(recipe),
      JSON.stringify(examples),
      promptSearchText(recipe),
      // Always later than before: an AI job tells by it that the entry changed.
      Math.max(this.now(), current.updated_at + 1),
      id,
    );
    // Numbers made from the old recipe would find it for what it no longer says.
    if (current.recipe_json !== JSON.stringify(recipe)) this.forgetEmbedding(id);
    return this.get(id);
  }

  remove(id: string): boolean {
    const found = this.get(id) !== null;
    if (found) {
      this.sql.exec("DELETE FROM prompts WHERE id = ?", id);
      this.forgetEmbedding(id);
    }
    return found;
  }

  private forgetEmbedding(id: string): void {
    this.sql.exec("DELETE FROM prompt_embeddings WHERE prompt_id = ?", id);
  }

  /** Newest change first. `filter.limit` and `filter.offset` are set by the caller. */
  search(filter: PromptFilter): PromptPage {
    const { where, params } = promptConditions(filter);
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const [{ n = 0 } = {}] = this.sql.exec<{ n: number }>(
      `SELECT count(*) AS n FROM prompts ${clause}`,
      ...params,
    );
    const rows = this.sql.exec<PromptRow>(
      `SELECT ${COLUMNS} FROM prompts ${clause} ORDER BY updated_at DESC, id LIMIT ? OFFSET ?`,
      ...params,
      filter.limit ?? 20,
      filter.offset ?? 0,
    );
    return { rows, total: n };
  }
}
