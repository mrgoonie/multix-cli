/**
 * Provider discovery over snapshots: loads each adapter's listing (bounded,
 * cached, last-known-good), reads one model's schema when asked, and decides
 * what multix can run. Reads only; nothing here can submit a job or spend.
 * Runtime-neutral.
 */

import { findModelCapability, verifiedModels } from "../../capabilities/model-registry.js";
import { HttpError } from "../../core/errors.js";
import { RATE_CARDS } from "../rate-cards.js";
import { safeModelId } from "./categories.js";
import type {
  AdapterContext,
  DiscoveredView,
  DiscoveryAdapter,
  DiscoverySourceView,
  ListedModel,
  RunSupport,
  SchemaRead,
  SchemaRecord,
} from "./discovery-types.js";
import { contractOf } from "./json-schema.js";
import { contentRevision } from "./provenance.js";
import { diffSchemas } from "./schema-diff.js";
import {
  type JsonStore,
  MAX_STALE_MS,
  type Snapshot,
  type SnapshotView,
  errorText,
  loadSnapshot,
} from "./snapshot.js";

export interface DiscoveryDeps {
  adapters: readonly DiscoveryAdapter[];
  store: JsonStore;
  fetch: typeof fetch;
  ttl_ms: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Read again even when the copies are within their TTL. */
  refresh?: boolean;
}

export interface ProviderListing {
  adapter: DiscoveryAdapter;
  source: DiscoverySourceView;
  snapshot?: Snapshot<ListedModel>;
}

/** How long one provider's schema documents are left alone after a 429 without Retry-After. */
const SCHEMA_PAUSE_MS = 60 * 1000;
const SCHEMA_PAUSE_MAX_MS = 60 * 60 * 1000;

/** Listing fields that move without a change to the model itself. */
const VOLATILE = ["updated_at"] as const;

function contextOf(deps: DiscoveryDeps): AdapterContext {
  return {
    fetch: deps.fetch,
    now: deps.now ?? Date.now,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  };
}

/** Store key of one model's schema; ids are hashed because they contain slashes. */
async function schemaKey(id: string): Promise<string> {
  return `schema-${(await contentRevision(id)).replace(":", "-")}`;
}
const bulkSchemaKey = (provider: string) => `schemas-${provider}`;

function asRecord(value: unknown, id: string): SchemaRecord | undefined {
  const r = value as Partial<SchemaRecord> | null | undefined;
  return r &&
    typeof r === "object" &&
    r.id === id &&
    typeof r.fetched_at === "string" &&
    !Number.isNaN(Date.parse(r.fetched_at))
    ? (r as SchemaRecord)
    : undefined;
}

export async function schemaVersion(read: SchemaRead): Promise<string | undefined> {
  return read.input ? contentRevision(contractOf(read.input)) : undefined;
}

/** The record to keep for a schema just read, with what changed since the kept one. */
export async function schemaRecord(
  id: string,
  read: SchemaRead,
  fetched_at: string,
  kept: SchemaRecord | undefined,
): Promise<SchemaRecord> {
  const version = await schemaVersion(read);
  const drifted =
    kept?.version && kept.input && read.input && version && kept.version !== version
      ? {
          version: kept.version,
          replaced_at: fetched_at,
          diff: diffSchemas(kept.input, read.input),
        }
      : kept?.previous;
  return {
    id,
    ...read,
    fetched_at,
    ...(version ? { version } : {}),
    ...(drifted ? { previous: drifted } : {}),
  };
}

function sourceView(
  adapter: DiscoveryAdapter,
  view: SnapshotView<ListedModel>,
): DiscoverySourceView {
  const s = view.snapshot;
  return {
    provider: adapter.provider,
    url: adapter.list_url,
    docs_url: adapter.docs_url,
    auth: adapter.auth,
    schemas: adapter.schemas,
    state: view.state,
    partial: !!s?.partial,
    revision: s?.revision ?? null,
    fetched_at: s?.fetched_at ?? null,
    models: s?.items.length ?? 0,
    ...(s?.excluded ? { excluded: s.excluded } : {}),
    requests: s?.requests ?? null,
    duration_ms: s?.duration_ms ?? null,
    ...(view.error ? { error: view.error } : {}),
    ...(view.retry_at ? { retry_at: view.retry_at } : {}),
  };
}

/** Models multix has verified or priced: looked up when the provider's list lacks them. */
function knownModels(provider: string): string[] {
  const cards = RATE_CARDS.filter((c) => c.provider === provider).flatMap((c) => c.models);
  const caps = verifiedModels({ provider }).map((c) => c.model);
  return [...new Set([...caps, ...cards])].map((model) => `${provider}:${model}`);
}

function lookupModel(
  adapter: DiscoveryAdapter,
  id: string,
  ctx: AdapterContext,
): Promise<ListedModel | null> {
  const model = safeModelId(id.slice(adapter.provider.length + 1));
  return model && adapter.lookup ? adapter.lookup(model, ctx) : Promise.resolve(null);
}

/** A model by id: from the snapshot, or asked for when the list lacks it (new since, or a gap). */
export async function findListed(
  listing: ProviderListing,
  id: string,
  deps: DiscoveryDeps,
): Promise<ListedModel | undefined> {
  const kept = listing.snapshot?.items.find((m) => m.id === id);
  if (kept || !listing.snapshot) return kept;
  return (await lookupModel(listing.adapter, id, contextOf(deps)).catch(() => null)) ?? undefined;
}

async function loadListing(
  adapter: DiscoveryAdapter,
  deps: DiscoveryDeps,
): Promise<ProviderListing> {
  const ctx = contextOf(deps);
  const view = await loadSnapshot<ListedModel>({
    source: adapter.provider,
    source_url: adapter.list_url,
    source_kind: "provider_api",
    store: deps.store,
    ttl_ms: deps.ttl_ms,
    now: ctx.now,
    volatile: VOLATILE,
    ...(deps.refresh ? { refresh: true } : {}),
    ...(adapter.lookup
      ? {
          lookup: (id: string) => lookupModel(adapter, id, ctx),
          expected: knownModels(adapter.provider),
        }
      : {}),
    ...(adapter.blocked ? { blocked: adapter.blocked } : {}),
    read: async () => {
      const { schemas, ...read } = await adapter.list(ctx);
      if (!schemas) return read;
      const key = bulkSchemaKey(adapter.provider);
      const kept = (await deps.store.get(key).catch(() => undefined)) as
        | Record<string, unknown>
        | null
        | undefined;
      const at = new Date(ctx.now()).toISOString();
      const records: Record<string, SchemaRecord> = {};
      const items: ListedModel[] = [];
      for (const item of read.items) {
        const schema = schemas[item.id];
        if (!schema) {
          items.push(item);
          continue;
        }
        const record = await schemaRecord(item.id, schema, at, asRecord(kept?.[item.id], item.id));
        records[item.id] = record;
        items.push({
          ...item,
          ...(record.version ? { schema_version: record.version } : {}),
          ...(record.problem ? { schema_problem: record.problem } : {}),
        });
      }
      await deps.store.put(key, records).catch(() => undefined);
      return { ...read, items };
    },
  });
  return {
    adapter,
    source: sourceView(adapter, view),
    ...(view.snapshot ? { snapshot: view.snapshot } : {}),
  };
}

/** Every adapter's listing, read in parallel. One failing provider never fails the others. */
export function loadListings(deps: DiscoveryDeps, provider?: string): Promise<ProviderListing[]> {
  return Promise.all(
    deps.adapters
      .filter((a) => !provider || a.provider === provider)
      .map((a) => loadListing(a, deps)),
  );
}

export interface SchemaLookup {
  state: "fresh" | "cached" | "stale" | "unavailable";
  record?: SchemaRecord;
  error?: string;
}

/** One model's schema: kept with the listing, or read from the provider and kept. */
export async function loadSchema(
  listing: ProviderListing,
  model: ListedModel,
  deps: DiscoveryDeps,
): Promise<SchemaLookup> {
  const ctx = contextOf(deps);
  const get = (key: string) => deps.store.get(key).catch(() => undefined);
  if (listing.adapter.schemas === "in_listing") {
    const all = (await get(bulkSchemaKey(listing.adapter.provider))) as
      | Record<string, unknown>
      | null
      | undefined;
    const record = asRecord(all?.[model.id], model.id);
    return record
      ? { state: listing.source.state, record }
      : { state: "unavailable", error: "no schema is kept for it; refresh the listing" };
  }
  const key = await schemaKey(model.id);
  const pauseKey = `schema-pause-${listing.adapter.provider}`;
  const kept = asRecord(await get(key), model.id);
  const age = kept ? ctx.now() - Date.parse(kept.fetched_at) : Number.NaN;
  if (kept && !deps.refresh && age >= 0 && age < deps.ttl_ms) {
    return { state: "cached", record: kept };
  }
  const failed = (error: string): SchemaLookup =>
    kept && age >= 0 && age < MAX_STALE_MS
      ? { state: "stale", record: kept, error }
      : { state: "unavailable", error };
  const pause = (await get(pauseKey)) as { until?: string; error?: string } | null | undefined;
  if (pause?.until && ctx.now() < Date.parse(pause.until)) {
    return failed(`${pause.error}; no schema read before ${pause.until}`);
  }
  try {
    const read = await listing.adapter.schema(model, ctx);
    const at = new Date(ctx.now()).toISOString();
    const record = await schemaRecord(model.id, read, at, kept);
    await deps.store.put(key, record).catch(() => undefined);
    return { state: "fresh", record };
  } catch (e) {
    const error = errorText(e);
    if (e instanceof HttpError && e.status === 429) {
      const wait = Math.min(e.retryAfterMs ?? SCHEMA_PAUSE_MS, SCHEMA_PAUSE_MAX_MS);
      const until = new Date(ctx.now() + wait).toISOString();
      await deps.store.put(pauseKey, { until, error }).catch(() => undefined);
    }
    return failed(error);
  }
}

/** Whether the listing confirms the model now; null when it cannot say. */
export function listedState(listing: ProviderListing, model: ListedModel): boolean | null {
  if (!listing.snapshot || listing.source.state === "unavailable") return null;
  return listing.snapshot.unconfirmed?.[model.id] ? null : true;
}

/** What multix can do with a listed model, and why. `schema` is what is known of its schema. */
export function runSupport(
  listing: ProviderListing,
  model: ListedModel,
  now: number,
  schema?: SchemaLookup,
): RunSupport {
  const { runner } = listing.adapter;
  const reasons: string[] = [];
  if (model.status === "deprecated") reasons.push("the provider marks it deprecated");
  const retired = model.retires_at !== undefined && Date.parse(model.retires_at) <= now;
  if (model.retires_at) {
    const day = model.retires_at.slice(0, 10);
    const next = model.replacement ? `; the provider names ${model.replacement} instead` : "";
    reasons.push(`${retired ? "retired" : "retires"} on ${day}${next}`);
  }
  if (retired) return { state: "discovery_only", reasons };
  const cap = findModelCapability(model.model, model.provider);
  if (cap) {
    if (cap.deprecated) reasons.push("multix marks it deprecated");
    return { state: "verified", command: cap.command, runner, reasons };
  }
  if (listedState(listing, model) === null) {
    reasons.push("the last read of the provider's list did not confirm it");
    return { state: "discovery_only", reasons };
  }
  const record = schema?.record;
  if (record) {
    if (!record.submit_supported) {
      reasons.push(record.problem ?? "its schema is not one multix supports");
      return { state: "discovery_only", reasons };
    }
    if (schema?.state === "stale")
      reasons.push("its schema could not be read again; copy is stale");
    reasons.push("listed by the provider; multix has not run it");
    return { state: "runnable", runner, reasons };
  }
  if (schema) {
    reasons.push(`its schema could not be read: ${schema.error ?? "unavailable"}`);
    return { state: "schema_unread", reasons };
  }
  if (!model.schema_url) {
    reasons.push("the provider publishes no schema for it");
    return { state: "discovery_only", reasons };
  }
  if (model.schema_problem) {
    reasons.push(model.schema_problem);
    return { state: "discovery_only", reasons };
  }
  if (model.schema_version) {
    reasons.push("listed by the provider; multix has not run it");
    return { state: "runnable", runner, reasons };
  }
  reasons.push("read its schema to know whether multix can run it");
  return { state: "schema_unread", reasons };
}

export function discoveredView(
  listing: ProviderListing,
  model: ListedModel,
  now: number,
  schema?: SchemaLookup,
): DiscoveredView {
  return {
    ...model,
    listed: listedState(listing, model),
    price_status: model.listed_prices.length ? "listed" : "unknown",
    run: runSupport(listing, model, now, schema),
  };
}
