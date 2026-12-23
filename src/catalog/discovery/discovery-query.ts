/**
 * The discovery views every surface returns: `multix catalog
 * discover|schema|validate|changes --json`, the MCP tool
 * `multix_model_discovery`, `GET|POST /api/v1/model-discovery` and, for the
 * rows, `/models.json`. Same sources, revisions and run states everywhere.
 * Runtime-neutral.
 */

import { type Modality, TASKS, type Task, isTask } from "../../capabilities/capability-types.js";
import { verifiedModels } from "../../capabilities/model-registry.js";
import { sortByReleased } from "../../capabilities/model-views.js";
import { type MultixError, ProviderError, ValidationError } from "../../core/errors.js";
import { CONTENT_FIELDS } from "../../providers/atlascloud/model-input.js";
import {
  type DiscoveryDeps,
  type ProviderListing,
  discoveredView,
  findListed,
  loadListings,
  loadSchema,
} from "./discovery-service.js";
import { DISCOVERY_SCHEMA, type DiscoveredView, type RunState } from "./discovery-types.js";
import { checkInput } from "./input-check.js";
import type { SnapshotChange } from "./snapshot.js";

export const DISCOVERY_VIEWS = ["models", "schema", "validate", "changes", "sources"] as const;
export type DiscoveryView = (typeof DISCOVERY_VIEWS)[number];
export const RUN_STATES = [
  "verified",
  "runnable",
  "schema_unread",
  "discovery_only",
] as const satisfies readonly RunState[];
export const OUTPUT_MODALITIES = ["image", "video", "audio", "3d", "text"] as const;
export const CHANGE_KINDS = ["added", "changed", "deprecated", "removed"] as const;
export const DISCOVERY_SORTS = ["id", "released"] as const;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export interface DiscoveryQuery {
  view: DiscoveryView;
  provider?: string;
  task?: string;
  /** Output modality, for models whose category settles no task. */
  output?: string;
  /** The provider's own category name. */
  category?: string;
  query?: string;
  run?: string;
  sort?: string;
  /** schema, validate: `<provider>:<model>`. */
  model?: string;
  /** validate: the request to check. */
  input?: Record<string, unknown>;
  /** changes: only added, changed, deprecated or removed. */
  kind?: string;
  /** changes: only those observed at or after this ISO date. */
  since?: string;
  limit?: number;
  offset?: number;
}

function oneOf<T extends string>(
  name: string,
  value: string | undefined,
  valid: readonly T[],
): T | undefined {
  if (value === undefined) return undefined;
  if (!(valid as readonly string[]).includes(value)) {
    throw new ValidationError(`Invalid ${name}: ${value}. Valid: ${valid.join(", ")}`);
  }
  return value as T;
}

function page<T>(rows: readonly T[], q: DiscoveryQuery) {
  const limit = q.limit ?? DEFAULT_LIMIT;
  const offset = q.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ValidationError(`limit must be a whole number from 1 to ${MAX_LIMIT}.`);
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new ValidationError("offset must be a whole number from 0.");
  }
  return { rows: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
}

/** Every discovered row of the listings, plus the verified models a list does not confirm. */
export function discoveredRows(
  listings: readonly ProviderListing[],
  now: number,
): DiscoveredView[] {
  return listings.flatMap((listing) => {
    const items = listing.snapshot?.items ?? [];
    const rows = items.map((m) => discoveredView(listing, m, now));
    const seen = new Set(items.map((m) => m.model));
    const { provider } = listing.adapter;
    for (const cap of verifiedModels({ provider })) {
      if (seen.has(cap.model)) continue;
      // Only a complete list proves absence; without one the verified entry stands, unconfirmed.
      const id = `${provider}:${cap.model}`;
      const absent =
        !!listing.snapshot && !listing.source.partial && !listing.snapshot.unresolved?.includes(id);
      rows.push({
        id,
        provider,
        model: cap.model,
        name: cap.name,
        tasks: [...cap.tasks],
        input_modalities: [],
        output_modalities: [...new Set(cap.outputs.map((o) => o.modality))],
        status: "unknown",
        listed_prices: [],
        listed: absent ? false : null,
        price_status: "unknown",
        run: absent
          ? {
              state: "discovery_only",
              reasons: ["verified by multix, but no longer in the provider's list"],
            }
          : {
              state: "verified",
              command: cap.command,
              runner: listing.adapter.runner,
              reasons: ["the provider's list could not confirm it"],
            },
      });
    }
    return rows;
  });
}

function modelsView(q: DiscoveryQuery, listings: ProviderListing[], now: number) {
  if (q.task !== undefined && !isTask(q.task)) {
    throw new ValidationError(`Invalid task: ${q.task}. Valid: ${TASKS.join(", ")}`);
  }
  const output = oneOf<Modality>("output", q.output, OUTPUT_MODALITIES);
  const run = oneOf("run", q.run, RUN_STATES);
  const sort = oneOf("sort", q.sort, DISCOVERY_SORTS) ?? "id";
  const text = q.query?.toLowerCase();
  const category = q.category?.toLowerCase();
  const rows = discoveredRows(listings, now).filter(
    (m) =>
      (!q.task || m.tasks.includes(q.task as Task)) &&
      (!output || m.output_modalities.includes(output)) &&
      (!category || (m.category?.split(",").includes(category) ?? false)) &&
      (!run || m.run.state === run) &&
      (!text || m.id.toLowerCase().includes(text) || m.name?.toLowerCase().includes(text)),
  );
  const sorted =
    sort === "released"
      ? sortByReleased(rows)
      : rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const { rows: models, ...paging } = page(sorted, q);
  return { ...paging, models };
}

function changeKind(c: SnapshotChange): (typeof CHANGE_KINDS)[number] {
  const ending = c.fields?.some(
    (f) =>
      (f.field === "status" && f.to === "deprecated") ||
      (f.field === "retires_at" && f.from === null && f.to !== null),
  );
  return c.kind === "changed" && ending ? "deprecated" : c.kind;
}

function changesView(q: DiscoveryQuery, listings: ProviderListing[]) {
  const kind = oneOf("kind", q.kind, CHANGE_KINDS);
  const since = q.since === undefined ? undefined : Date.parse(q.since);
  if (since !== undefined && Number.isNaN(since)) {
    throw new ValidationError(`Invalid since: ${q.since}. Use an ISO date.`);
  }
  const rows = listings
    .flatMap((l) => l.snapshot?.changes ?? [])
    .map((c) => ({ ...c, kind: changeKind(c) }))
    .filter(
      (c) =>
        (!kind || c.kind === kind) &&
        (since === undefined || Date.parse(c.at) >= since) &&
        (!q.query || c.id.toLowerCase().includes(q.query.toLowerCase())),
    )
    .sort((a, b) => b.at.localeCompare(a.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const { rows: changes, ...paging } = page(rows, q);
  return { ...paging, changes };
}

/** Split `<provider>:<model>` and check the provider has an adapter. */
function parseRef(ref: string | undefined, deps: DiscoveryDeps): { provider: string; id: string } {
  const provider = ref?.match(/^([a-z0-9-]+):.+$/)?.[1];
  if (!ref || !provider) {
    throw new ValidationError(
      "Name the model as <provider>:<model>, e.g. fal:fal-ai/flux/schnell.",
    );
  }
  assertProvider(provider, deps);
  return { provider, id: ref };
}

function assertProvider(provider: string | undefined, deps: DiscoveryDeps): void {
  if (provider !== undefined && !deps.adapters.some((a) => a.provider === provider)) {
    const known = deps.adapters.map((a) => a.provider).join(", ");
    throw new ValidationError(`No discovery for provider ${provider}. Valid: ${known}`);
  }
}

function notListed(id: string, listing: ProviderListing): MultixError {
  if (!listing.snapshot) {
    return new ProviderError(
      `The ${listing.adapter.provider} model list is unavailable: ${listing.source.error ?? "no copy"}.`,
      listing.adapter.provider,
    );
  }
  const removed = listing.snapshot.changes.find((c) => c.id === id && c.kind === "removed");
  return new ValidationError(
    removed
      ? `Model not found: ${id} left the provider's list (observed ${removed.at.slice(0, 10)}).`
      : `Model not found: ${id} is not in the provider's media model list read ${listing.source.fetched_at}.`,
  );
}

async function inspect(q: DiscoveryQuery, deps: DiscoveryDeps, now: number) {
  const { provider, id } = parseRef(q.model, deps);
  const listing = (await loadListings(deps, provider))[0] as ProviderListing;
  const model = await findListed(listing, id, deps);
  if (!model) throw notListed(id, listing);
  const lookup = await loadSchema(listing, model, deps);
  return { listing, model, lookup, view: discoveredView(listing, model, now, lookup) };
}

function schemaSummary(lookup: Awaited<ReturnType<typeof inspect>>["lookup"]) {
  const r = lookup.record;
  return {
    state: lookup.state,
    version: r?.version ?? null,
    fetched_at: r?.fetched_at ?? null,
    source_url: r?.source_url ?? null,
    ...(lookup.error ? { error: lookup.error } : {}),
    ...(r?.problem ? { problem: r.problem } : {}),
  };
}

async function schemaView(q: DiscoveryQuery, deps: DiscoveryDeps, now: number) {
  const { listing, lookup, view } = await inspect(q, deps, now);
  const r = lookup.record;
  return {
    sources: [listing.source],
    model: view,
    input_schema: {
      ...schemaSummary(lookup),
      required: r?.input?.required ?? [],
      schema: r?.input ?? null,
    },
    output_schema: r?.output ?? null,
    ...(r?.previous ? { previous_schema: r.previous } : {}),
  };
}

async function validateView(q: DiscoveryQuery, deps: DiscoveryDeps, now: number) {
  const input = q.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ValidationError("validate needs input: a JSON object with the model's fields.");
  }
  const { listing, model, lookup, view } = await inspect(q, deps, now);
  const schema = lookup.record?.input;
  const { runner, fills_required_defaults } = listing.adapter;
  const check = schema
    ? checkInput(schema, input, { fills_required_defaults, never_filled: CONTENT_FIELDS })
    : null;
  const canRun =
    (view.run.state === "runnable" || view.run.state === "verified") &&
    lookup.record?.submit_supported === true;
  const json = JSON.stringify(input);
  return {
    sources: [listing.source],
    model: view,
    input_schema: schemaSummary(lookup),
    valid: check?.valid ?? null, // null: no schema to check against
    errors: check?.errors ?? [],
    warnings: check?.warnings ?? [],
    // Nothing was sent and nothing was spent; this is the run the input is for.
    dry_run:
      canRun && check?.valid
        ? {
            submitted: false,
            command: runner,
            args: [model.model],
            options: { input: json },
            // One entry per argument, never a shell line: input text stays data.
            argv: ["multix", ...runner.split(" "), model.model, "--input", json],
            cost_usd: null,
            cost_note:
              "unknown here: provider-listed prices are not verified; --max-cost keeps its own checks",
          }
        : null,
  };
}

/** One discovery view as a JSON-ready payload. */
export async function discoveryQuery(
  q: DiscoveryQuery,
  deps: DiscoveryDeps,
): Promise<Record<string, unknown>> {
  const view = oneOf("view", q.view, DISCOVERY_VIEWS) as DiscoveryView;
  const now = (deps.now ?? Date.now)();
  const head = { schema: DISCOVERY_SCHEMA, view };
  if (view === "schema") return { ...head, ...(await schemaView(q, deps, now)) };
  if (view === "validate") return { ...head, ...(await validateView(q, deps, now)) };
  assertProvider(q.provider, deps);
  const listings = await loadListings(deps, q.provider);
  const sources = listings.map((l) => l.source);
  if (view === "sources") return { ...head, sources };
  return {
    ...head,
    sources,
    ...(view === "changes" ? changesView(q, listings) : modelsView(q, listings, now)),
  };
}
