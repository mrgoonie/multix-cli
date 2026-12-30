/** Selecting entries of a library by a PromptFilter. Runtime-neutral. */

import { slug } from "./normalize.js";
import type { PromptEntry, PromptFilter } from "./types.js";

export const DEFAULT_PAGE = 50;

const fold = (text: string): string =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/đ/g, "d");

/** What a word search looks at. */
function haystack({ recipe }: PromptEntry): string {
  return fold(
    [
      recipe.title,
      recipe.summary,
      recipe.source.author ?? "",
      recipe.source_prompt ?? "",
      ...recipe.tags,
      ...Object.values(recipe.facets).flat(),
      ...Object.values(recipe.style).flat(),
      ...recipe.prompts.map((p) => p.prompt),
    ].join("\n"),
  );
}

export function matchesFilter(entry: PromptEntry, filter: PromptFilter): boolean {
  const { recipe } = entry;
  const facet = (values: string[], wanted?: string) => !wanted || values.includes(slug(wanted));
  if (filter.kind && recipe.kind !== filter.kind) return false;
  if (filter.modality && recipe.modality !== filter.modality) return false;
  if (!facet(recipe.facets.styles, filter.style)) return false;
  if (!facet(recipe.facets.use_cases, filter.use_case)) return false;
  if (!facet(recipe.facets.techniques, filter.technique)) return false;
  if (!facet(recipe.facets.moods, filter.mood)) return false;
  if (!facet(recipe.tags, filter.tag)) return false;
  if (
    filter.model &&
    !recipe.models.includes(filter.model) &&
    !recipe.prompts.some((p) => p.target === filter.model)
  ) {
    return false;
  }
  if (filter.platform && fold(recipe.source.platform ?? "") !== fold(filter.platform)) return false;
  if (!filter.q?.trim()) return true;
  const text = haystack(entry);
  return fold(filter.q)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
}

/** The matching page, most recently changed first, and how many match in all. */
export function filterEntries(
  entries: readonly PromptEntry[],
  filter: PromptFilter,
): { entries: PromptEntry[]; total: number } {
  const all = entries
    .filter((e) => matchesFilter(e, filter))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));
  const offset = Math.max(0, filter.offset ?? 0);
  return {
    entries: all.slice(offset, offset + Math.max(0, filter.limit ?? DEFAULT_PAGE)),
    total: all.length,
  };
}
