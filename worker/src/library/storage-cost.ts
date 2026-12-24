/** The estimated price of the space files take up, by bucket and period. */

import type { StorageRow, StorageUse } from "./cost-types.js";

const GB = 1e9;
/** Storage is billed by the month; a month counts as 30 days here. */
export const MONTH_MS = 30 * 86_400_000;

/** Cloudflare R2 Standard, the only list price known here. Checked on the page named as its source. */
export const R2_LIST_PRICE = {
  usd_per_gb_month: 0.0185,
  source: "https://developers.cloudflare.com/r2/pricing/",
  checked: "2026-12-23",
} as const;

export interface StorageRate {
  bucket: string;
  /** Null: nobody knows, so its space has no price. */
  usd_per_gb_month: number | null;
  /** `set`: entered for this account; `list_price`: from the provider's public page. */
  source: "set" | "list_price" | "unknown";
  source_url: string | null;
  checked: string | null;
}

export function storageRates(use: StorageUse): Map<string, StorageRate> {
  return new Map(
    use.bindings.map(({ id, endpoint, bucket, usdPerGbMonth }): [string, StorageRate] => {
      if (usdPerGbMonth !== null) {
        return [
          id,
          {
            bucket,
            usd_per_gb_month: usdPerGbMonth,
            source: "set",
            source_url: null,
            checked: null,
          },
        ];
      }
      const { hostname } = new URL(endpoint);
      if (!hostname.endsWith(".r2.cloudflarestorage.com")) {
        return [
          id,
          { bucket, usd_per_gb_month: null, source: "unknown", source_url: null, checked: null },
        ];
      }
      const { usd_per_gb_month, source, checked } = R2_LIST_PRICE;
      return [id, { bucket, usd_per_gb_month, source: "list_price", source_url: source, checked }];
    }),
  );
}

const round = (n: number) => Math.round(n * 1e9) / 1e9;

/** Always an estimate: free allowances, requests and rounding of the provider are not in it. */
export function storageView(rows: StorageRow[], rates: Map<string, StorageRate>) {
  let estimated = 0;
  let monthly = 0;
  let unpriced = 0;
  for (const row of rows) {
    const rate = rates.get(row.bindingId)?.usd_per_gb_month ?? null;
    if (rate === null) {
      unpriced += row.bytes;
      if (row.byteMs > 0 && row.bytes === 0) unpriced = Math.max(unpriced, 1);
      continue;
    }
    estimated += (row.byteMs / MONTH_MS / GB) * rate;
    monthly += (row.bytes / GB) * rate;
  }
  const sum = (of: (row: StorageRow) => number) => rows.reduce((n, row) => n + of(row), 0);
  const unknown = unpriced > 0;
  const nothingPriced = unknown && estimated === 0 && monthly === 0;
  return {
    files: sum((row) => row.files),
    bytes: sum((row) => row.bytes),
    gb_months: round(sum((row) => row.byteMs) / MONTH_MS / GB),
    /** For the period; null: the price of the space is not known. */
    estimated_usd: nothingPriced ? null : round(estimated),
    /** For a month at the present size. */
    monthly_usd: nothingPriced ? null : round(monthly),
    /** True: some of it is in a bucket whose price is not known, and is not in the amounts. */
    partly_unknown: unknown,
  };
}
export type StorageView = ReturnType<typeof storageView>;
