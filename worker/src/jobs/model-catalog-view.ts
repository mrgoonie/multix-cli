/**
 * `multix_model_catalog` and `GET /api/v1/model-catalog`: the CLI's model &
 * provider catalogue (`multix catalog --json`), read-only. Offerings, prices
 * per configuration with source and check date, and configuration-aware
 * comparisons come from the same runtime-neutral code the CLI runs
 * (src/catalog). The models and show views add OpenRouter's price where an
 * offering's own price is unknown (`openrouter_fallback`, display only).
 * Readiness reflects the caller's saved keys, never values.
 *
 * The quotes and quote_changes views, and `external_quotes` in show, are
 * third-party prices (src/catalog/feeds): display only, with their credit.
 *
 * Server-only views (SERVER_VIEWS): `reviews` (team and public reviews and
 * notes of this server), `recommend` (the CLI's ranking with the shared
 * rating as a factor) and `usage` (the account's own runs on this server,
 * counted like `multix catalog usage`). Private and project reviews and the local run ledger stay on the
 * caller's machine and are not served.
 */

import {
  CATALOG_VIEWS,
  type CatalogQuery,
  catalogQuery,
  catalogQueryWithFallback,
} from "../../../src/catalog/catalog-query.js";
import type { Offering } from "../../../src/catalog/catalog-types.js";
import {
  FEED_VIEWS,
  type FeedQuery,
  isFeedView,
  offeringQuotes,
  priceFeedQuery,
} from "../../../src/catalog/feeds/price-feed-query.js";
import type { PriceFeedDeps } from "../../../src/catalog/feeds/price-feed.js";
import { ProviderError, ValidationError } from "../../../src/core/errors.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import {
  type RecommendQuery,
  type ReviewsContext,
  type SharedViewQuery,
  recommendView,
  reviewsView,
} from "../reviews/shared-review-service.js";
import type { AccountUsageStub } from "../usage/account-usage.js";
import { type UsageViewQuery, usageView } from "../usage/catalog-usage-view.js";
import { hasGroupKeys } from "./catalog-view.js";
import { GROUP_KEYS } from "./cli-command-policy.js";
import { openRouterPrices } from "./openrouter-prices.js";
import { liveReleaseLookup } from "./release-dates.js";

export const SERVER_VIEWS = ["reviews", "recommend", "usage"] as const;
export const MODEL_CATALOG_VIEWS = [...CATALOG_VIEWS, ...FEED_VIEWS, ...SERVER_VIEWS] as const;
export type ModelCatalogView = (typeof MODEL_CATALOG_VIEWS)[number];

/** A model-catalog request: a shared catalogue query or one of the server views. */
export type ModelCatalogQuery = Omit<CatalogQuery, "view"> &
  SharedViewQuery &
  Omit<FeedQuery, "view"> &
  RecommendQuery & { view: ModelCatalogView } & UsageViewQuery;

/** What the server views read; a view whose source is absent says so. */
export interface CatalogSources {
  /** Reads public price and release listings; the global fetch by default. */
  fetchFn?: typeof fetch;
  reviews?: ReviewsContext;
  /** Third-party prices; absent when the operator turned them off. */
  feed?: PriceFeedDeps;
  /** The account's ledger; absent when there is none or the caller may not read it. */
  usage?: AccountUsageStub;
}

export function modelCatalogPayload(
  keys: ProviderKeys,
  query: CatalogQuery,
): Record<string, unknown> {
  return catalogQuery(query, (provider) => hasGroupKeys(provider, keys), Object.keys(GROUP_KEYS));
}

/** Like modelCatalogPayload; `sort: "released"` also reads the public catalog listings for dates. */
export async function modelCatalogPayloadAsync(
  keys: ProviderKeys,
  query: ModelCatalogQuery,
  { fetchFn, reviews, feed, usage }: CatalogSources = {},
): Promise<Record<string, unknown>> {
  const ready = (provider: string) => hasGroupKeys(provider, keys);
  switch (query.view) {
    case "reviews":
      return reviewsView(reviews, query);
    case "recommend":
      return recommendView(reviews, ready, query);
    case "usage":
      return usageView(usage, query);
  }
  if (isFeedView(query.view)) {
    if (!feed)
      throw new ProviderError("third-party price quotes are off on this server", "price feed");
    return priceFeedQuery(query as FeedQuery, feed);
  }
  if (!(CATALOG_VIEWS as readonly string[]).includes(query.view)) {
    throw new ValidationError(
      `Invalid view: ${query.view}. Valid: ${MODEL_CATALOG_VIEWS.join(", ")}`,
    );
  }
  const releases = query.sort === "released" ? await liveReleaseLookup(fetchFn) : undefined;
  // models and show add OpenRouter's price where an offering's own price is unknown.
  const payload = await catalogQueryWithFallback(
    query as CatalogQuery,
    ready,
    Object.keys(GROUP_KEYS),
    () => openRouterPrices(fetchFn),
    releases,
  );
  if (query.view !== "show" || !feed) return payload;
  return {
    ...payload,
    external_quotes: await offeringQuotes(payload.offering as Offering, feed),
  };
}
