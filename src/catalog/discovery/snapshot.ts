/**
 * Snapshots of external listings: read at most once per TTL, keep the last
 * good copy when a read fails, and record what changed between two complete
 * reads. Generic over the listed item, so provider model lists and other
 * external feeds share one set of rules:
 *
 * - a failed read never replaces a good snapshot; the copy is served as
 *   "stale" until MAX_STALE_MS, then the source is "unavailable";
 * - a partial read (rate limit or page cap part way) updates what it saw and
 *   keeps the rest as unconfirmed; it never reports a removal;
 * - an item missing from a complete list is looked up by id when the source
 *   allows it (lists have gaps); a removal is recorded only when that says so,
 *   and an item that could not be looked up stays, unconfirmed;
 * - an empty list is a failed read, not a provider that removed everything;
 * - after a failure the source is left alone for a growing pause, or for as
 *   long as its Retry-After asked.
 *
 * Runtime-neutral: the caller passes a JsonStore (files in the CLI, KV on the
 * server) and the read function.
 */

import { HttpError } from "../../core/errors.js";
import { type Provenance, canonicalJson, contentRevision } from "./provenance.js";

export const SNAPSHOT_SCHEMA = "multix.snapshot/v1";

/** After this long without a successful read a copy confirms nothing. */
export const MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CHANGES = 500;
/** Lookups per refresh for items missing from a list; the rest wait for the next refresh. */
const MAX_LOOKUPS = 10;
const BACKOFF_BASE_MS = 2 * 60 * 1000;
const BACKOFF_MAX_MS = 60 * 60 * 1000;
/** A Retry-After longer than this is not trusted to block the source. */
const RETRY_AFTER_MAX_MS = 6 * 60 * 60 * 1000;

export interface JsonStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

/** What one read of a source returned. */
export interface SnapshotRead<T> {
  items: T[];
  /** Why the read is incomplete; absent for a complete list. */
  partial?: string;
  /** How long the source asked to be left alone, when it said so. */
  retry_after_ms?: number;
  requests: number;
  /** Entries the source lists that are out of scope, by reason. */
  excluded?: Record<string, number>;
  /** The reader's own item format changed, so differences from the last copy are not the source's. */
  reformatted?: boolean;
  /** What the reader keeps for its next read (ETags) or states about the source (its own date). */
  meta?: Record<string, string>;
}

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

export interface SnapshotChange {
  id: string;
  kind: "added" | "removed" | "changed";
  /** When the change was observed (the source may have made it earlier). */
  at: string;
  /** Snapshot revision that first contained the change. */
  revision: string;
  fields?: FieldChange[];
  /** The item as last seen, for a removal in a source that asks for it (`record_removed`). */
  item?: unknown;
}

export interface Snapshot<T> extends Provenance {
  schema: typeof SNAPSHOT_SCHEMA;
  source: string;
  items: T[];
  partial?: string;
  /** Items the last read neither confirmed nor ruled out, with when they were last seen. */
  unconfirmed?: Record<string, string>;
  /** Expected ids the list lacks and the source could not be asked about. */
  unresolved?: string[];
  excluded?: Record<string, number>;
  meta?: Record<string, string>;
  requests: number;
  duration_ms: number;
  /** Observed changes, newest first (bounded). The first snapshot is the baseline: no changes. */
  changes: SnapshotChange[];
}

interface FailureRecord {
  at: string;
  error: string;
  count: number;
  retry_at: string;
  /** The source itself asked for the pause (Retry-After), so a forced refresh honours it too. */
  asked: boolean;
  /** The reader gave up early (`brief`), so the pause binds only other brief readers. */
  brief?: true;
}

export type SnapshotState = "fresh" | "cached" | "stale" | "unavailable";

export interface SnapshotView<T> {
  state: SnapshotState;
  /** Absent when unavailable. */
  snapshot?: Snapshot<T>;
  error?: string;
  /** No read before this time. */
  retry_at?: string;
}

export interface RefreshOptions<T> {
  source: string;
  source_url: string;
  source_kind: Provenance["source_kind"];
  store: JsonStore;
  read: (previous: Snapshot<T> | undefined) => Promise<SnapshotRead<T>>;
  /** Ask the source about one id its list lacks: the item, or null when it does not serve it. */
  lookup?: (id: string) => Promise<T | null>;
  /** Ids the caller knows and wants looked up when the list lacks them. */
  expected?: readonly string[];
  ttl_ms: number;
  now?: () => number;
  /** Read again even when the copy is within its TTL. */
  refresh?: boolean;
  /** Why the source cannot be read at all (no key): a usable copy is served, no failure is recorded. */
  blocked?: string;
  /** Item fields that change without meaning (left out of revisions and changes). */
  volatile?: readonly string[];
  /** This reader gives up early: its failure does not hold back one that can wait longer. */
  brief?: boolean;
  /** Keep the last seen item in a removal's change record. */
  record_removed?: boolean;
}

export function snapshotKey(source: string): string {
  return `snapshot-${source}`;
}

function strip(item: object, skip: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(item).filter(([k, v]) => v !== undefined && !skip.includes(k)),
  );
}

/** Field-by-field difference between two versions of an item, in field name order. */
export function diffFields(from: object, to: object, skip: readonly string[] = []): FieldChange[] {
  const a = strip(from, skip);
  const b = strip(to, skip);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort()
    .filter((k) => canonicalJson(a[k] ?? null) !== canonicalJson(b[k] ?? null))
    .map((field) => ({ field, from: a[field] ?? null, to: b[field] ?? null }));
}

/** What changed between two item lists, ordered by id; independent of list order. */
export function diffItems<T extends { id: string }>(
  previous: readonly T[],
  next: readonly T[],
  meta: {
    at: string;
    revision: string;
    complete: boolean;
    volatile?: readonly string[];
    record_removed?: boolean;
  },
): SnapshotChange[] {
  const before = new Map(previous.map((i) => [i.id, i]));
  const after = new Map(next.map((i) => [i.id, i]));
  const { at, revision } = meta;
  const out: SnapshotChange[] = [];
  for (const [id, item] of after) {
    const old = before.get(id);
    if (!old) {
      out.push({ id, kind: "added", at, revision });
      continue;
    }
    const fields = diffFields(old, item, meta.volatile);
    if (fields.length) out.push({ id, kind: "changed", at, revision, fields });
  }
  if (meta.complete) {
    for (const [id, item] of before) {
      if (after.has(id)) continue;
      out.push({ id, kind: "removed", at, revision, ...(meta.record_removed ? { item } : {}) });
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function asSnapshot<T>(value: unknown, source: string): Snapshot<T> | undefined {
  const s = value as Partial<Snapshot<T>> | null | undefined;
  if (
    !s ||
    typeof s !== "object" ||
    s.schema !== SNAPSHOT_SCHEMA ||
    s.source !== source ||
    typeof s.fetched_at !== "string" ||
    Number.isNaN(Date.parse(s.fetched_at)) ||
    !Array.isArray(s.items) ||
    !Array.isArray(s.changes)
  ) {
    return undefined; // missing, corrupt or another version: no copy
  }
  return s as Snapshot<T>;
}

function asFailure(value: unknown): FailureRecord | undefined {
  const f = value as Partial<FailureRecord> | null | undefined;
  return f && typeof f === "object" && typeof f.retry_at === "string" && typeof f.error === "string"
    ? (f as FailureRecord)
    : undefined;
}

/** A failure as one safe line: status and host for HTTP errors, never a response body. */
export function errorText(e: unknown): string {
  if (e instanceof HttpError && e.status > 0) {
    const why = e.status === 429 ? " (rate limited)" : "";
    return `HTTP ${e.status}${why} from ${hostOf(e.url)}`;
  }
  return (e instanceof Error ? e.message : String(e)).slice(0, 300);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the source";
  }
}

interface Confirmed<T> extends SnapshotRead<T> {
  unresolved: ReadonlySet<string>;
}

/** Look up what a complete list lacks: earlier items first, bounded, stopping at the first failure. */
async function confirmMissing<T extends { id: string }>(
  opts: RefreshOptions<T>,
  previous: Snapshot<T> | undefined,
  read: SnapshotRead<T>,
): Promise<Confirmed<T>> {
  const unresolved = new Set<string>();
  if (read.partial || !opts.lookup) return { ...read, unresolved };
  const seen = new Set(read.items.map((i) => i.id));
  const known = [...(previous?.items ?? []).map((i) => i.id), ...(opts.expected ?? [])];
  const found: T[] = [];
  let asked = 0;
  let failed = false;
  for (const id of new Set(known)) {
    if (seen.has(id)) continue;
    if (failed || asked >= MAX_LOOKUPS) {
      unresolved.add(id);
      continue;
    }
    asked++;
    try {
      const item = await opts.lookup(id);
      if (item) found.push(item);
    } catch {
      failed = true;
      unresolved.add(id);
    }
  }
  return { ...read, items: [...read.items, ...found], requests: read.requests + asked, unresolved };
}

async function buildSnapshot<T extends { id: string }>(
  opts: RefreshOptions<T>,
  previous: Snapshot<T> | undefined,
  read: Confirmed<T>,
  at: string,
  duration_ms: number,
): Promise<Snapshot<T>> {
  const seen = new Map(read.items.map((i) => [i.id, i]));
  const unconfirmed: Record<string, string> = {};
  if (previous) {
    for (const item of previous.items) {
      if (seen.has(item.id) || !(read.partial || read.unresolved.has(item.id))) continue;
      const last = previous.unconfirmed?.[item.id] ?? previous.fetched_at;
      if (Date.parse(at) - Date.parse(last) >= MAX_STALE_MS) continue;
      unconfirmed[item.id] = last;
      seen.set(item.id, item);
    }
  }
  const items = [...seen.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const unresolved = [...read.unresolved].filter((id) => !seen.has(id)).sort();
  const revision = await contentRevision(items.map((i) => strip(i, opts.volatile ?? [])));
  const changes =
    previous && !read.reformatted
      ? diffItems(previous.items, items, {
          at,
          revision,
          complete: !read.partial,
          ...(opts.volatile ? { volatile: opts.volatile } : {}),
          ...(opts.record_removed ? { record_removed: true } : {}),
        })
      : [];
  return {
    schema: SNAPSHOT_SCHEMA,
    source: opts.source,
    source_url: opts.source_url,
    source_kind: opts.source_kind,
    fetched_at: at,
    revision,
    items,
    ...(read.partial ? { partial: read.partial } : {}),
    ...(Object.keys(unconfirmed).length ? { unconfirmed } : {}),
    ...(unresolved.length ? { unresolved } : {}),
    ...(read.excluded ? { excluded: read.excluded } : {}),
    ...(read.meta ? { meta: read.meta } : {}),
    requests: read.requests,
    duration_ms,
    changes: [...changes, ...(previous?.changes ?? [])].slice(0, MAX_CHANGES),
  };
}

/** The source as a snapshot: from the store while it is within its TTL, else read again. Never throws. */
export async function loadSnapshot<T extends { id: string }>(
  opts: RefreshOptions<T>,
): Promise<SnapshotView<T>> {
  const now = opts.now ?? Date.now;
  const key = snapshotKey(opts.source);
  const failureKey = `${key}-failure`;
  const load = (k: string) => opts.store.get(k).catch(() => undefined);
  const [storedSnapshot, storedFailure] = await Promise.all([load(key), load(failureKey)]);
  const previous = asSnapshot<T>(storedSnapshot, opts.source);
  const failure = asFailure(storedFailure);
  const age = previous ? now() - Date.parse(previous.fetched_at) : Number.NaN;
  // A copy dated in the future (clock change, edited file) counts as expired.
  const usable = previous && age >= 0 && age < MAX_STALE_MS ? previous : undefined;

  const fallback = (error: string, retry_at?: string): SnapshotView<T> => ({
    state: usable ? "stale" : "unavailable",
    ...(usable ? { snapshot: usable } : {}),
    error,
    ...(retry_at ? { retry_at } : {}),
  });

  const binds = failure && (failure.asked || !failure.brief || opts.brief);
  const paused = binds && now() < Date.parse(failure.retry_at) ? failure : undefined;
  // A partial copy asks again as soon as its pause ends, whatever the TTL.
  const current = usable && age < opts.ttl_ms && (!usable.partial || paused);
  if (current && !opts.refresh) {
    return {
      state: "cached",
      snapshot: usable,
      ...(paused ? { error: paused.error, retry_at: paused.retry_at } : {}),
    };
  }
  if (opts.blocked) return fallback(opts.blocked);
  if (paused && (!opts.refresh || paused.asked)) return fallback(paused.error, paused.retry_at);

  const recordFailure = async (error: string, retryAfterMs?: number): Promise<string> => {
    const count = (failure?.count ?? 0) + 1;
    const pause =
      retryAfterMs !== undefined
        ? Math.min(retryAfterMs, RETRY_AFTER_MAX_MS)
        : Math.min(BACKOFF_BASE_MS * 2 ** (count - 1), BACKOFF_MAX_MS);
    const record: FailureRecord = {
      at: new Date(now()).toISOString(),
      error,
      count,
      retry_at: new Date(now() + pause).toISOString(),
      asked: retryAfterMs !== undefined,
      ...(opts.brief ? { brief: true as const } : {}),
    };
    await opts.store.put(failureKey, record).catch(() => undefined);
    return record.retry_at;
  };

  const started = now();
  try {
    const listed = await opts.read(previous);
    if (listed.items.length === 0) throw new Error("the source returned an empty list");
    const read = await confirmMissing(opts, previous, listed);
    const at = new Date(now()).toISOString();
    const snapshot = await buildSnapshot(opts, previous, read, at, Math.max(0, now() - started));
    // An unwritable store only costs a read next time.
    await opts.store.put(key, snapshot).catch(() => undefined);
    if (read.partial) {
      const retry_at = await recordFailure(read.partial, read.retry_after_ms);
      return { state: "fresh", snapshot, error: read.partial, retry_at };
    }
    if (failure) await opts.store.put(failureKey, null).catch(() => undefined);
    return { state: "fresh", snapshot };
  } catch (e) {
    const error = errorText(e);
    const retryAfter = e instanceof HttpError ? e.retryAfterMs : undefined;
    return fallback(error, await recordFailure(error, retryAfter));
  }
}
