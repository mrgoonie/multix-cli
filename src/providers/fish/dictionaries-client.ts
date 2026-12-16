/**
 * Fish Audio pronunciation dictionaries (runtime-neutral: no `node:*`
 * imports; the caller passes the key and `fetch`).
 *
 * GET /v1/pronunciation-dictionaries lists the key's team dictionaries,
 * GET /{id} reads one, GET /{id}/versions lists published versions and
 * GET /{id}/versions/{version} reads one with its rules. POST creates a
 * dictionary, and POST /{id}/versions publishes an immutable version guarded
 * by `expected_latest_version_id`: a stale guard is a 409 conflict. POSTs are
 * sent once, never retried; a conflict is reported, never re-sent with a
 * fresher guard, because that would drop the other writer's rules.
 * Docs: https://docs.fish.audio/developer-guide/core-features/fine-grained-control/pronunciation-dictionaries
 */

import { HttpError, ProviderError, ValidationError } from "../../core/errors.js";
import { type FetchLike, fetchJson } from "../../core/fetch-json.js";
import { readCappedBytes } from "../../core/response-read.js";
import { FISH_API_BASE } from "./models.js";
import { fishHeaders, fishUnknownState, postFishOnce } from "./tts-client.js";
import {
  MAX_DICTIONARY_ITEMS,
  type PronunciationItem,
  validateDictionaries,
} from "./tts-request.js";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_DICTIONARY_NAME_CHARS = 128;
export const MAX_DICTIONARY_DESCRIPTION_CHARS = 1024;
export const MAX_DICTIONARY_PAGE_SIZE = 100;
const PATH = "/v1/pronunciation-dictionaries";
/** Records are small JSON; a version holds at most 5000 short rules. */
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;

/** Check a dictionary or version id before it goes into a URL path. */
export function fishDictionaryId(id: string, what = "dictionary"): string {
  const v = id.trim();
  if (!ID.test(v)) throw new ValidationError(`"${id}" is not a Fish Audio ${what} id`);
  return v;
}

export interface FishDictionary {
  id: string;
  name: string;
  description: string;
  /** Null until the first version is published. */
  latest_version_id: string | null;
  item_count: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface FishDictionaryVersion {
  id: string;
  dictionary_id: string;
  description: string;
  version_number: number | null;
  item_count: number;
  added_count: number;
  removed_count: number;
  changed_count: number;
  created_at: string | null;
  /** Present when the version was read on its own (or just published). */
  items?: PronunciationItem[];
}

export interface FishPage<T> {
  items: T[];
  has_more: boolean;
  next_cursor: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const int = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isInteger(v) ? v : fallback;

export function parseFishDictionary(raw: unknown): FishDictionary | undefined {
  const m = raw as Record<string, unknown> | null;
  const id = str(m?.id);
  if (!m || !id) return undefined;
  return {
    id,
    name: typeof m.name === "string" ? m.name : "",
    description: typeof m.description === "string" ? m.description : "",
    latest_version_id: str(m.latest_version_id),
    item_count: int(m.item_count, 0),
    created_at: str(m.created_at),
    updated_at: str(m.updated_at),
  };
}

export function parseFishDictionaryVersion(raw: unknown): FishDictionaryVersion | undefined {
  const m = raw as Record<string, unknown> | null;
  const id = str(m?.id);
  if (!m || !id) return undefined;
  const items = Array.isArray(m.items)
    ? m.items.flatMap((r): PronunciationItem[] => {
        const rule = r as Record<string, unknown> | null;
        if (!rule || typeof rule.key !== "string" || typeof rule.value !== "string") return [];
        return [
          {
            key: rule.key,
            value: rule.value,
            type: rule.type === "alias" ? "alias" : "phoneme",
            case_sensitive: rule.case_sensitive === true,
          },
        ];
      })
    : undefined;
  return {
    id,
    dictionary_id: str(m.dictionary_id) ?? "",
    description: typeof m.description === "string" ? m.description : "",
    version_number: typeof m.version_number === "number" ? m.version_number : null,
    item_count: int(m.item_count, items?.length ?? 0),
    added_count: int(m.added_count, 0),
    removed_count: int(m.removed_count, 0),
    changed_count: int(m.changed_count, 0),
    created_at: str(m.created_at),
    ...(items ? { items } : {}),
  };
}

interface Common {
  apiKey: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

interface PageQuery extends Common {
  pageSize?: number;
  cursor?: string;
}

function pageParams(opts: PageQuery): URLSearchParams {
  const params = new URLSearchParams();
  const size = opts.pageSize ?? 30;
  if (!Number.isInteger(size) || size < 1 || size > MAX_DICTIONARY_PAGE_SIZE) {
    throw new ValidationError(`--page-size must be 1 to ${MAX_DICTIONARY_PAGE_SIZE}`);
  }
  params.set("page_size", String(size));
  if (opts.cursor) params.set("cursor", opts.cursor);
  return params;
}

async function getJson(opts: Common, path: string): Promise<Record<string, unknown> | null> {
  return fetchJson<Record<string, unknown> | null>({
    url: `${opts.baseUrl ?? FISH_API_BASE}${path}`,
    headers: fishHeaders(opts.apiKey),
    timeoutMs: 30_000,
    maxBytes: MAX_ANSWER_BYTES,
    fetch: opts.fetch,
  });
}

function page<T>(
  body: Record<string, unknown> | null,
  field: string,
  parse: (raw: unknown) => T | undefined,
): FishPage<T> {
  const list = body?.[field];
  if (!Array.isArray(list)) {
    throw new ProviderError(`Fish Audio dictionary answer has no ${field} array`, "fish");
  }
  return {
    items: list.map(parse).filter((v): v is T => v !== undefined),
    has_more: body?.has_more === true,
    next_cursor: str(body?.next_cursor),
  };
}

export async function listFishDictionaries(opts: PageQuery): Promise<FishPage<FishDictionary>> {
  const body = await getJson(opts, `${PATH}?${pageParams(opts)}`);
  return page(body, "dictionaries", parseFishDictionary);
}

export async function getFishDictionary(opts: Common & { id: string }): Promise<FishDictionary> {
  const id = fishDictionaryId(opts.id);
  const dict = parseFishDictionary(await getJson(opts, `${PATH}/${id}`));
  if (!dict) throw new ProviderError(`Fish Audio returned no dictionary for ${id}`, "fish");
  return dict;
}

export async function listFishDictionaryVersions(
  opts: PageQuery & { id: string },
): Promise<FishPage<FishDictionaryVersion>> {
  const id = fishDictionaryId(opts.id);
  const body = await getJson(opts, `${PATH}/${id}/versions?${pageParams(opts)}`);
  return page(body, "versions", parseFishDictionaryVersion);
}

export async function getFishDictionaryVersion(
  opts: Common & { id: string; version: string },
): Promise<FishDictionaryVersion> {
  const id = fishDictionaryId(opts.id);
  const version = fishDictionaryId(opts.version, "dictionary version");
  const parsed = parseFishDictionaryVersion(
    await getJson(opts, `${PATH}/${id}/versions/${version}`),
  );
  if (!parsed) throw new ProviderError(`Fish Audio returned no version ${version}`, "fish");
  return parsed;
}

async function postOnce(
  opts: Common,
  path: string,
  body: Record<string, unknown>,
  what: string,
  consequence: string,
): Promise<unknown> {
  const url = `${opts.baseUrl ?? FISH_API_BASE}${path}`;
  const response = await postFishOnce({
    url,
    what,
    headers: { ...fishHeaders(opts.apiKey), "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
    consequence,
    creates: true,
    fetch: opts.fetch,
  });
  // Fish accepted the request, so the record probably exists: an unreadable
  // answer is an unknown state, not a reason to send again.
  try {
    const bytes = await readCappedBytes(response, MAX_ANSWER_BYTES, 60_000, url);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw fishUnknownState(what, `unreadable answer: ${reason}`, err, consequence);
  }
}

export function checkDictionaryText(
  value: string,
  flag: string,
  max: number,
  required: boolean,
): string {
  if (required && value.trim().length === 0) throw new ValidationError(`${flag} is required`);
  if (value.length > max) throw new ValidationError(`${flag} must be at most ${max} characters`);
  return value;
}

export async function createFishDictionary(
  opts: Common & { name: string; description?: string },
): Promise<FishDictionary> {
  const name = checkDictionaryText(opts.name, "--name", MAX_DICTIONARY_NAME_CHARS, true);
  const description = checkDictionaryText(
    opts.description ?? "",
    "--description",
    MAX_DICTIONARY_DESCRIPTION_CHARS,
    false,
  );
  const consequence =
    "so a dictionary may have been created: check `multix fish dictionaries list` before sending it again";
  const raw = await postOnce(
    opts,
    PATH,
    { name, ...(description ? { description } : {}) },
    "dictionary create",
    consequence,
  );
  const dict = parseFishDictionary(raw);
  if (!dict) {
    throw fishUnknownState("dictionary create", "the answer has no id", undefined, consequence);
  }
  return dict;
}

/**
 * The rules of a new version: a bare items array or `{"items": [...]}`,
 * checked like an inline dictionary (key and value limits, no phoneme
 * markers, alias key characters), plus unique keys, which Fish requires
 * within a version.
 */
export function versionRulesFromJson(parsed: unknown): PronunciationItem[] {
  const items =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { items?: unknown }).items
      : parsed;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_DICTIONARY_ITEMS) {
    throw new ValidationError(
      `--rules-file must hold 1 to ${MAX_DICTIONARY_ITEMS} rules: [{"key","value","type"?,"case_sensitive"?}] or {"items": [...]}`,
    );
  }
  const [dict] = validateDictionaries([{ items }]);
  const rules = (dict as { items: PronunciationItem[] }).items;
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.key)) {
      throw new ValidationError(`--rules-file: key "${rule.key}" appears twice (keys are unique)`);
    }
    seen.add(rule.key);
  }
  return rules;
}

export interface PublishFishDictionaryVersionOptions extends Common {
  id: string;
  /** The latest version id the caller believes is current; null for the first version. */
  expectedLatestVersionId: string | null;
  rules: PronunciationItem[];
  description?: string;
}

/**
 * Publish a version (sent once, never retried). A 409 means another version
 * was published after `expectedLatestVersionId`: it comes back as an
 * HttpError 409 that says so, and nothing is re-sent.
 */
export async function publishFishDictionaryVersion(
  opts: PublishFishDictionaryVersionOptions,
): Promise<FishDictionaryVersion> {
  const id = fishDictionaryId(opts.id);
  const expected =
    opts.expectedLatestVersionId === null
      ? null
      : fishDictionaryId(opts.expectedLatestVersionId, "dictionary version");
  const description = checkDictionaryText(
    opts.description ?? "",
    "--description",
    MAX_DICTIONARY_DESCRIPTION_CHARS,
    false,
  );
  const consequence = `so the version may have been published: check \`multix fish dictionaries get ${id}\` (re-sending with the same --expected-latest is refused with a conflict if it was)`;
  let raw: unknown;
  try {
    raw = await postOnce(
      opts,
      `${PATH}/${id}/versions`,
      {
        expected_latest_version_id: expected,
        items: opts.rules,
        ...(description ? { description } : {}),
      },
      "dictionary publish",
      consequence,
    );
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      throw new HttpError(
        409,
        `Conflict: dictionary ${id} has a newer version than ${expected ?? "none"} (--expected-latest), so Fish refused to publish. Nothing was published. Read the latest version with \`multix fish dictionaries get ${id} --version-id <latest_version_id>\`, merge its rules into yours, and publish again with that id as --expected-latest. Fish says: ${err.snippet}`,
        err.url,
      );
    }
    throw err;
  }
  const version = parseFishDictionaryVersion(raw);
  if (!version) {
    throw fishUnknownState("dictionary publish", "the answer has no id", undefined, consequence);
  }
  return version;
}
