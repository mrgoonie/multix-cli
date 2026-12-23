/**
 * The third-party price feed on the server: read at most once a day into
 * ACCOUNTS_KV for multix_model_catalog, /api/v1/model-catalog and /models.
 * MULTIX_PRICE_FEED=off turns it off. Callers cannot force a read.
 */

import { type PriceFeedDeps, priceFeedEnabled } from "../../../src/catalog/feeds/price-feed.js";
import type { WorkerEnv } from "../config.js";
import { kvStore } from "./server-discovery.js";

export function serverPriceFeed(
  env: Pick<WorkerEnv, "ACCOUNTS_KV" | "MULTIX_PRICE_FEED">,
  fetchFn: typeof fetch,
): PriceFeedDeps | undefined {
  if (!env.ACCOUNTS_KV || !priceFeedEnabled(env.MULTIX_PRICE_FEED)) return undefined;
  return { store: kvStore(env.ACCOUNTS_KV), fetch: fetchFn };
}
