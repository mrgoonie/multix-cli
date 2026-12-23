/** The part of the media library client about costs, unused files and limits. Runtime-neutral, like remote-library.ts. */

/** Money of some runs. `known_usd` null: nobody knows, which is not 0. */
export interface Cost {
  known_usd: number | null;
  settled_usd: number;
  estimated_usd: number;
  adjustments_usd: number;
  /** `partial`: the amounts leave out runs of an unknown cost. */
  status: "settled" | "estimated" | "mixed" | "partial" | "unknown" | "none";
  runs: number;
  unknown_runs: number;
  pending_runs: number;
  retries: number;
}

export interface StorageCost {
  files: number;
  bytes: number;
  estimated_usd: number | null;
  monthly_usd: number | null;
  partly_unknown: boolean;
}

export interface CostRow extends Cost {
  key: string | null;
  name: string | null;
  files: number;
  storage: StorageCost;
}

export interface CostReport {
  currency: "USD";
  period: { from: string; to: string };
  by: string;
  totals: Cost & { storage: StorageCost };
  rows: CostRow[];
  rest: (Cost & { groups: number }) | null;
  without_file: { not_in_library: Cost; no_output: Cost };
  prices: { kind: string; source: string | null; version: string | null; date: string | null }[];
  storage_rates: StorageRate[];
  coverage: {
    history: "complete" | "partial";
    ledger_since: string | null;
    files_without_receipt: number;
    files_without_run: number;
    truncated: boolean;
  };
}

export interface FileCosts {
  id: string;
  version: number;
  name: string;
  own: Cost;
  run: { id: string; files: number; noted_usd: number | null } | null;
  sources: Cost & { files: number };
  total: Cost;
  enrichment: Cost;
  runs_without_receipt: number;
}

export interface UnusedFiles {
  days: number;
  watched_since: string;
  unused: { files: number; bytes: number; monthly_usd: number | null };
  in_use: number;
  not_known: Record<string, number>;
  files: {
    id: string;
    name: string;
    bytes: number;
    evidence: { created_at: string; last_used_at: string | null };
  }[];
}

export interface CostAlertFields {
  name?: string;
  metric?: string;
  threshold?: string;
  days?: string;
  project_id?: string;
}

export interface CostAlert {
  id: string;
  name: string;
  metric: string;
  project_id: string | null;
  days: number;
  threshold: number;
  value?: number | null;
  state?: "crossed" | "ok" | "not_known";
}

export interface StorageRate {
  bucket: string;
  /** Null: not known. */
  usd_per_gb_month: number | null;
  source: "set" | "list_price" | "unknown";
}

type Call = <T>(
  path: string,
  options?: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown },
) => Promise<T>;
type Query = Record<string, string | undefined>;

function withQuery(path: string, fields: Query): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value) query.set(name, value);
  return query.size ? `${path}?${query}` : path;
}

export class RemoteCosts {
  constructor(
    private readonly call: Call,
    private readonly filePath: (
      id: string,
      version?: string,
    ) => Promise<{ path: string; query: string }>,
  ) {}

  report(
    query: { by?: string; from?: string; to?: string; project?: string; limit?: string } = {},
  ): Promise<CostReport> {
    return this.call(withQuery("/library/costs", query));
  }

  async file(id: string, version?: string): Promise<FileCosts> {
    const { path, query } = await this.filePath(id, version);
    return this.call(`${path}/costs${query && `?${query}`}`);
  }

  unused(query: { days?: string; project?: string; limit?: string } = {}): Promise<UnusedFiles> {
    return this.call(withQuery("/library/costs/unused", query));
  }

  alerts(): Promise<{ alerts: CostAlert[] }> {
    return this.call("/library/cost-alerts");
  }

  /** `id` undefined: a new alert. */
  saveAlert(id: string | undefined, fields: CostAlertFields): Promise<CostAlert> {
    return id
      ? this.call(alertPath(id), { method: "PATCH", body: fields })
      : this.call("/library/cost-alerts", { method: "POST", body: fields });
  }

  deleteAlert(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.call(alertPath(id), { method: "DELETE" });
  }

  /** Null: the provider's list price, where one is known. */
  setStorageRate(usdPerGbMonth: number | null): Promise<StorageRate> {
    return this.call("/library/storage-rate", {
      method: "PUT",
      body: { usd_per_gb_month: usdPerGbMonth },
    });
  }
}

const alertPath = (id: string) => `/library/cost-alerts/${encodeURIComponent(id)}`;
