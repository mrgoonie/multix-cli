/** Checks and cleans filters, changes to files and folder names sent by a client. */

import { ALIAS_MAX_CHARS, handleOf } from "../../../src/media-library/media-reference.js";
import { bad, flag, isEmpty, oneOf, text, wholeNumber } from "./input-checks.js";
import {
  ASSET_SOURCES,
  type AssetChange,
  type AssetFilter,
  COLLECTION_ID_RE,
  COLORS,
  FOLDER_ID_RE,
  KNOWLEDGE,
  MAX_RATING,
  MEDIA_KINDS,
  PROJECT_ID_RE,
  REVIEW_STATES,
} from "./library-types.js";
import { cleanFileName } from "./upload-input.js";

const MAX_FILTER_CHARS = 128;
const MAX_QUERY_CHARS = 200;
const MAX_TAG_CHARS = 40;
export const MAX_DESCRIPTION_CHARS = 1_000;
const MAX_TAGS_GIVEN = 30;
const MAX_GROUP_NAME_CHARS = 80;
/** Collections one edit may add files to, or take them out of. */
const MAX_COLLECTIONS_GIVEN = 20;
const MAX_USD = 1_000_000;
/** Clears a value, or finds files without one. */
export const NONE = "none";

export const FILTER_FIELDS = [
  "q",
  "kind",
  "source",
  "provider",
  "model",
  "project",
  "job_id",
  "favorite",
  "min_rating",
  "color",
  "review",
  "tags",
  "folder_id",
  "collection_id",
  "cost",
  "min_cost_usd",
  "max_cost_usd",
  "used",
  "from",
  "to",
] as const;
export type FilterInput = Partial<Record<(typeof FILTER_FIELDS)[number], unknown>>;

export const CHANGE_FIELDS = [
  "name",
  "description",
  "favorite",
  "rating",
  "color",
  "review",
  "folder_id",
  "tags",
  "add_tags",
  "remove_tags",
  "project_id",
  "alias",
  "add_to_collections",
  "remove_from_collections",
  "version",
] as const;
export type ChangeInput = Partial<Record<(typeof CHANGE_FIELDS)[number], unknown>>;

/** Lower case, single spaces, no leading "#": `#Summer  Sale` and `summer sale` are one tag. */
export function cleanTag(raw: unknown): string {
  const tag =
    typeof raw === "string"
      ? raw.normalize("NFC").replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim().replace(/^#+ */, "")
      : "";
  if (tag === "" || tag.includes(",") || [...tag].length > MAX_TAG_CHARS) {
    bad(`A tag is 1 to ${MAX_TAG_CHARS} characters without commas`);
  }
  return tag.toLowerCase();
}

/** A list, or text with commas (a query parameter or a form field). */
function tagList(value: unknown, name: string): string[] {
  const list = typeof value === "string" ? value.split(",").filter((t) => t.trim()) : value;
  if (!Array.isArray(list) || list.length > MAX_TAGS_GIVEN) {
    bad(`${name} must be a list of at most ${MAX_TAGS_GIVEN} tags`);
  }
  return [...new Set((list as unknown[]).map(cleanTag))];
}

const idOf =
  (pattern: RegExp, name: string) =>
  (value: unknown): string =>
    typeof value === "string" && pattern.test(value) ? value : bad(`${name}: this is not an id`);
export const parseFolderId = idOf(FOLDER_ID_RE, "folder_id");
export const parseProjectId = idOf(PROJECT_ID_RE, "project_id");
export const parseCollectionId = idOf(COLLECTION_ID_RE, "collection_id");

function collectionList(value: unknown, name: string): string[] {
  const list = typeof value === "string" ? value.split(",").filter(Boolean) : value;
  if (!Array.isArray(list) || list.length > MAX_COLLECTIONS_GIVEN) {
    bad(`${name} must be a list of at most ${MAX_COLLECTIONS_GIVEN} collection ids`);
  }
  return [...new Set((list as unknown[]).map(parseCollectionId))];
}

function dollars(value: unknown, name: string): number | undefined {
  if (isEmpty(value)) return undefined;
  const n =
    typeof value === "string" && /^\d{1,7}(\.\d{1,9})?$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !(n >= 0 && n <= MAX_USD)) {
    bad(`${name} must be an amount in USD, such as 0.25`);
  }
  return n as number;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** A day (UTC) or an exact time. A day as the end includes that whole day. */
function time(value: unknown, name: string, end = false): number | undefined {
  if (isEmpty(value)) return undefined;
  const raw = String(value);
  const at = DAY_RE.test(raw) || TIME_RE.test(raw) ? Date.parse(raw) : Number.NaN;
  // Date.parse turns 2026-02-31 into March; refuse it instead.
  const real =
    Number.isFinite(at) && (!DAY_RE.test(raw) || new Date(at).toISOString().startsWith(raw));
  if (!real)
    bad(`${name} must be a date such as 2026-01-31, or a time such as 2026-01-31T09:00:00Z`);
  return end && DAY_RE.test(raw) ? at + 86_400_000 : at;
}

export function parseFilter(input: FilterInput): AssetFilter {
  const folder = isEmpty(input.folder_id)
    ? undefined
    : input.folder_id === NONE
      ? NONE
      : parseFolderId(input.folder_id);
  const filter: AssetFilter = {
    query: text(input.q, "q", MAX_QUERY_CHARS),
    kind: oneOf(input.kind, "kind", MEDIA_KINDS),
    source: oneOf(input.source, "source", ASSET_SOURCES),
    provider: text(input.provider, "provider", MAX_FILTER_CHARS),
    model: text(input.model, "model", MAX_FILTER_CHARS),
    project: text(input.project, "project", MAX_FILTER_CHARS),
    jobId: text(input.job_id, "job_id", MAX_FILTER_CHARS),
    favorite: isEmpty(input.favorite) ? undefined : flag(input.favorite, "favorite"),
    minRating: isEmpty(input.min_rating)
      ? undefined
      : wholeNumber(input.min_rating, "min_rating", 1, MAX_RATING),
    color: oneOf(input.color, "color", COLORS),
    review: oneOf(input.review, "review", [...REVIEW_STATES, NONE]),
    tags: isEmpty(input.tags) ? undefined : tagList(input.tags, "tags"),
    folderId: folder,
    collectionId: isEmpty(input.collection_id) ? undefined : parseCollectionId(input.collection_id),
    cost: oneOf(input.cost, "cost", KNOWLEDGE),
    minCostUsd: dollars(input.min_cost_usd, "min_cost_usd"),
    maxCostUsd: dollars(input.max_cost_usd, "max_cost_usd"),
    used: oneOf(input.used, "used", KNOWLEDGE),
    from: time(input.from, "from"),
    to: time(input.to, "to", true),
  };
  if (filter.from !== undefined && filter.to !== undefined && filter.from >= filter.to) {
    bad("from must be before to");
  }
  const { minCostUsd: min, maxCostUsd: max } = filter;
  if (min !== undefined && max !== undefined && min > max) {
    bad("min_cost_usd must not be more than max_cost_usd");
  }
  return filter;
}

/** The filter of a smart collection, checked, and kept in the words of the API. */
export function smartFilter(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    bad("filter must be an object with the filters of the file list");
  }
  const input = value as FilterInput;
  for (const name of Object.keys(input)) {
    if (!(FILTER_FIELDS as readonly string[]).includes(name)) bad(`Unknown filter "${name}"`);
  }
  if (!isEmpty(input.collection_id)) bad("A smart collection cannot use another collection");
  const parsed = parseFilter(input);
  /** One spelling for values that clients may send as text, so equal filters are equal. */
  const canonical: FilterInput = {
    favorite: parsed.favorite,
    min_rating: parsed.minRating,
    tags: parsed.tags,
    min_cost_usd: parsed.minCostUsd,
    max_cost_usd: parsed.maxCostUsd,
  };
  const given = FILTER_FIELDS.filter((name) => !isEmpty(input[name]));
  if (given.length === 0) bad("filter needs at least one filter");
  return Object.fromEntries(given.map((name) => [name, canonical[name] ?? input[name]]));
}

/** Names are cleaned like the names of uploaded files. */
function fileName(value: unknown): string {
  return cleanFileName(value) ?? bad("name must be a file name");
}

const cleared = (value: unknown): boolean => value === null || value === NONE;

/** Written the way references spell it, so "Hero Shot" is stored as `hero-shot`. */
function aliasOf(value: unknown): string {
  const alias = typeof value === "string" ? handleOf(value) : "";
  if (alias === "" || [...alias].length > ALIAS_MAX_CHARS) {
    bad(`alias must be 1 to ${ALIAS_MAX_CHARS} letters, digits, ".", "_" or "-"`);
  }
  return alias;
}

/** One paragraph; empty or null takes it away. */
function descriptionOf(value: unknown): string | null {
  const raw = value === null ? "" : value;
  if (typeof raw !== "string") bad("description must be text");
  const words = (raw as string)
    .normalize("NFC")
    .replace(/[\p{C}\s]+/gu, " ")
    .trim();
  if ([...words].length > MAX_DESCRIPTION_CHARS) {
    bad(`description must be at most ${MAX_DESCRIPTION_CHARS} characters`);
  }
  return words || null;
}

export function parseChange(input: ChangeInput): AssetChange {
  for (const field of Object.keys(input)) {
    if (!CHANGE_FIELDS.includes(field as (typeof CHANGE_FIELDS)[number])) {
      bad(`Unknown change "${field}". Use: ${CHANGE_FIELDS.join(", ")}`);
    }
  }
  const { name, favorite, rating, color, review, folder_id, tags, add_tags, remove_tags } = input;
  const { project_id, alias, add_to_collections, remove_from_collections } = input;
  const change: AssetChange = {};
  if (name !== undefined) change.name = fileName(name);
  if (input.description !== undefined) change.description = descriptionOf(input.description);
  if (favorite !== undefined) change.favorite = flag(favorite, "favorite");
  if (rating !== undefined) {
    change.rating = cleared(rating) ? null : wholeNumber(rating, "rating", 0, MAX_RATING) || null;
  }
  if (color !== undefined) {
    change.color = cleared(color) ? null : (oneOf(color, "color", COLORS) ?? bad("color is empty"));
  }
  if (review !== undefined) {
    change.review = cleared(review)
      ? null
      : (oneOf(review, "review", REVIEW_STATES) ?? bad("review is empty"));
  }
  if (folder_id !== undefined)
    change.folderId = cleared(folder_id) ? null : parseFolderId(folder_id);
  if (tags !== undefined) change.tags = tagList(tags, "tags");
  if (add_tags !== undefined) change.addTags = tagList(add_tags, "add_tags");
  if (remove_tags !== undefined) change.removeTags = tagList(remove_tags, "remove_tags");
  if (project_id !== undefined) {
    change.projectId = cleared(project_id) ? null : parseProjectId(project_id);
  }
  if (alias !== undefined) change.alias = cleared(alias) || alias === "" ? null : aliasOf(alias);
  if (add_to_collections !== undefined) {
    change.addToCollections = collectionList(add_to_collections, "add_to_collections");
  }
  if (remove_from_collections !== undefined) {
    change.removeFromCollections = collectionList(
      remove_from_collections,
      "remove_from_collections",
    );
  }
  if (input.version !== undefined) {
    change.version = wholeNumber(input.version, "version", 1, 1_000_000_000);
  }
  if (Object.keys(change).length === 0) bad(`Nothing to change. Use: ${CHANGE_FIELDS.join(", ")}`);
  return change;
}

/** Name of a folder, project or collection. */
export function groupName(value: unknown): string {
  const name =
    typeof value === "string"
      ? value.normalize("NFC").replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim()
      : "";
  if (name === "" || name.includes("/") || [...name].length > MAX_GROUP_NAME_CHARS) {
    bad(`A name is 1 to ${MAX_GROUP_NAME_CHARS} characters without "/"`);
  }
  return name;
}

/** Id of an existing folder; `null` for the top level. */
export function parentFolder(value: unknown): string | null {
  return value === undefined || value === "" || cleared(value) ? null : parseFolderId(value);
}
