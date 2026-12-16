/**
 * The Atlas Cloud image and video price lists, read through the same on-disk
 * cache, TTL and stale rules as the other `multix models --live` catalogs
 * (~/.multix/cache/models/atlas-<image|video>-prices.json). Used to price
 * `atlas image|image-to-image|video|image-to-video` before they run.
 */

import {
  type AtlasMediaKind,
  type AtlasMediaPriceSnapshot,
  readAtlasMediaPrices,
} from "../../providers/atlascloud/media-pricing.js";
import { type DiscoverOptions, cachedCatalog } from "./model-discovery-cache.js";

export interface AtlasMediaPriceOptions extends DiscoverOptions {
  /** Use only a cached copy (up to the stale limit); never fetch. */
  cacheOnly?: boolean;
}

/** The price list as an estimator input; undefined when it cannot be read and nothing is cached. */
export async function atlasMediaPriceSnapshot(
  kind: AtlasMediaKind,
  opts: AtlasMediaPriceOptions = {},
): Promise<AtlasMediaPriceSnapshot | undefined> {
  const read = opts.cacheOnly
    ? () => Promise.reject(new Error("not fetched (cached copy only)"))
    : () => readAtlasMediaPrices(opts.fetchFn ?? fetch, kind);
  const { source, models } = await cachedCatalog("atlas", kind, read, {
    ...opts,
    scope: "prices",
  });
  if (!source.fetched_at) return undefined;
  return {
    fetched_at: source.fetched_at,
    ...(source.error ? { error: source.error } : {}),
    models,
  };
}
