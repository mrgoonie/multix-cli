/**
 * The read-only catalogue views shared by `multix catalog --json`, the MCP
 * tool `multix_model_catalog` and `GET /api/v1/model-catalog`, so every
 * surface returns the same offerings, prices and comparisons. Readiness is
 * the caller's (local env keys in the CLI, saved keys on the server); local
 * usage, reviews and notes are not part of these views. Where the caller
 * passes OpenRouter's listings, offerings whose own price is unknown carry
 * OpenRouter's price for the same model (`openrouter_fallback`, display only).
 */

import { TASKS, type Task, isTask } from "../capabilities/capability-types.js";
import { ValidationError } from "../core/errors.js";
import {
  type OfferingSort,
  type ReleaseLookup,
  buildOfferings,
  buildProviders,
  filterOfferings,
  findOfferings,
  sortOfferings,
  withReleaseDates,
} from "./catalog-build.js";
import { CATALOG_SCHEMA, type QuoteRequest, type RateCard } from "./catalog-types.js";
import type { Offering } from "./catalog-types.js";
import type { LiveListing } from "./live-listings.js";
import {
  type FallbackSource,
  needsFallback,
  openRouterIndex,
  withOpenRouterFallback,
} from "./openrouter-fallback.js";
import { compareOfferings } from "./price-compare.js";

export const CATALOG_VIEWS = ["providers", "models", "show", "compare"] as const;
export type CatalogView = (typeof CATALOG_VIEWS)[number];
export const OFFERING_SORTS: readonly OfferingSort[] = [
  "id",
  "provider",
  "price",
  "checked",
  "released",
];

export interface CatalogQuery {
  view: CatalogView;
  task?: string;
  provider?: string;
  family?: string;
  query?: string;
  priced?: boolean;
  ready?: boolean;
  /** show: "<provider>:<model>" or a model id one provider offers. */
  offering?: string;
  resolution?: string;
  duration_s?: number;
  audio?: boolean;
  aspect_ratio?: string;
  images?: number;
  sort?: string;
  at?: Date;
  /** Rate cards the caller read from a provider's live price list (Atlas 3D in the CLI). */
  rate_cards?: readonly RateCard[];
  /**
   * OpenRouter listings the caller read (readOpenRouterPrices), and where from.
   * The models and show views then add `openrouter_fallback` to offerings
   * whose own price is unknown. Absent: no fallback.
   */
  openrouter?: { listings: readonly LiveListing[]; source: FallbackSource };
}

function task(value: string | undefined): Task | undefined {
  if (value === undefined) return undefined;
  if (!isTask(value))
    throw new ValidationError(`Invalid task: ${value}. Valid: ${TASKS.join(", ")}`);
  return value;
}

function positive(name: string, value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value <= 0)
    throw new ValidationError(`${name} must be a positive number.`);
  return value;
}

/** The quote request a query pins. */
export function quoteRequestOf(q: CatalogQuery): QuoteRequest {
  const t = task(q.task);
  const duration = positive("duration", q.duration_s);
  const images = positive("images", q.images);
  return {
    ...(t ? { task: t } : {}),
    ...(q.resolution ? { resolution: q.resolution.toLowerCase() } : {}),
    ...(duration !== undefined ? { duration_s: duration } : {}),
    ...(q.audio !== undefined ? { audio: q.audio } : {}),
    ...(q.aspect_ratio ? { aspect_ratio: q.aspect_ratio } : {}),
    ...(images !== undefined ? { images } : {}),
    ...(q.at ? { at: q.at } : {}),
  };
}

/**
 * One catalogue view as a JSON-ready payload. `ready` says whether the caller
 * has the keys for a provider; `groups` are the provider groups to list.
 */
export function catalogQuery(
  q: CatalogQuery,
  ready: (provider: string) => boolean,
  groups: readonly string[],
  /** Where release dates come from (provider catalog listings); none: offerings stay undated. */
  releases?: ReleaseLookup,
  keyRows?: (provider: string) => readonly (readonly string[])[] | undefined,
): Record<string, unknown> {
  if (!(CATALOG_VIEWS as readonly string[]).includes(q.view)) {
    throw new ValidationError(`Invalid view: ${q.view}. Valid: ${CATALOG_VIEWS.join(", ")}`);
  }
  const built = buildOfferings(q.at, q.rate_cards);
  const dated = releases ? withReleaseDates(built, releases) : built;
  const all =
    q.openrouter && (q.view === "models" || q.view === "show")
      ? withOpenRouterFallback(dated, openRouterIndex(q.openrouter.listings))
      : dated;
  const fallbackSource = q.openrouter ? { price_fallback: q.openrouter.source } : {};
  const withReady = <T extends { provider: string }>(o: T) => ({ ...o, ready: ready(o.provider) });
  if (q.view === "providers") {
    const rows = buildProviders(all, groups, ready, keyRows).filter((p) => !q.ready || p.ready);
    return { schema: CATALOG_SCHEMA, providers: rows };
  }
  if (q.view === "show") {
    if (!q.offering) throw new ValidationError("show needs an offering (<provider>:<model>).");
    const found = findOfferings(all, q.offering);
    if (found.length !== 1) {
      throw new ValidationError(
        found.length
          ? `${q.offering} is offered by ${found.map((o) => o.provider).join(", ")}; use one of ${found.map((o) => o.id).join(", ")}.`
          : `No offering ${q.offering}.`,
      );
    }
    return {
      schema: CATALOG_SCHEMA,
      offering: withReady(found[0] as (typeof found)[number]),
      ...fallbackSource,
    };
  }
  const t = task(q.task);
  const base = filterOfferings(all, {
    ...(t ? { task: t } : {}),
    ...(q.provider ? { provider: q.provider } : {}),
    ...(q.family ? { family: q.family } : {}),
    ...(q.query ? { query: q.query } : {}),
    ...(q.ready ? { ready } : {}),
  });
  if (q.view === "compare") {
    return { schema: CATALOG_SCHEMA, comparison: compareOfferings(base, quoteRequestOf(q)) };
  }
  const sort = (q.sort ?? "id") as OfferingSort;
  if (!OFFERING_SORTS.includes(sort)) {
    throw new ValidationError(`Invalid sort: ${q.sort}. Valid: ${OFFERING_SORTS.join(", ")}`);
  }
  const rows = filterOfferings(base, {
    ...(q.priced ? { priced: true } : {}),
    ...(q.resolution ? { resolution: q.resolution.toLowerCase() } : {}),
    ...(q.audio !== undefined ? { audio: q.audio } : {}),
  });
  return {
    schema: CATALOG_SCHEMA,
    offerings: sortOfferings(rows, sort).map(withReady),
    ...fallbackSource,
  };
}

/**
 * catalogQuery with the OpenRouter price fallback: `load` (which may read the
 * network) runs only for the models and show views, and only when a returned
 * offering has no price of its own, so a request that needs no fallback (or
 * names no offering) never waits on OpenRouter. `price_fallback` is then
 * present exactly when some offering needed it.
 */
export async function catalogQueryWithFallback(
  q: CatalogQuery,
  ready: (provider: string) => boolean,
  groups: readonly string[],
  load: () => Promise<NonNullable<CatalogQuery["openrouter"]>>,
  releases?: ReleaseLookup,
  keyRows?: (provider: string) => readonly (readonly string[])[] | undefined,
): Promise<Record<string, unknown>> {
  const base = catalogQuery(q, ready, groups, releases, keyRows);
  if (q.view !== "models" && q.view !== "show") return base;
  const rows = (q.view === "show" ? [base.offering] : base.offerings) as Offering[];
  if (!rows.some((o) => needsFallback(o))) return base;
  return catalogQuery({ ...q, openrouter: await load() }, ready, groups, releases, keyRows);
}
