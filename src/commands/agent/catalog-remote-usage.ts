/**
 * Runs a multix server recorded for the account (GET /api/v1/usage/runs), for
 * `multix catalog usage --remote`. Read-only; the key comes from
 * MULTIX_API_KEY only and needs the `usage` scope.
 */

import { untrackedFetch } from "../../agent/fetch-telemetry.js";
import { type UsageRun, parseUsageRun } from "../../catalog/usage-run.js";
import { ConfigError, HttpError, ProviderError } from "../../core/errors.js";
import { fetchJson } from "../../core/fetch-json.js";
import { resolveRemoteUrl } from "./history-sync.js";

const MAX_PAGES = 10;

export interface RemoteRuns {
  url: string;
  runs: UsageRun[];
  /** The server holds more runs than were read; the newest were kept. */
  truncated: boolean;
}

export async function fetchRemoteRuns(opts: {
  url?: string;
  since?: number;
  provider?: string;
}): Promise<RemoteRuns> {
  const url = resolveRemoteUrl(opts.url);
  const key = process.env.MULTIX_API_KEY?.trim();
  if (!key) {
    throw new ConfigError(
      `MULTIX_API_KEY is not set. Create an account API key with the usage scope at ${url}/dashboard and export it (it is never accepted as a flag).`,
    );
  }
  const runs: UsageRun[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams();
    if (opts.since !== undefined) query.set("since", new Date(opts.since).toISOString());
    if (opts.provider) query.set("provider", opts.provider);
    if (cursor) query.set("cursor", cursor);
    const body = await readPage(`${url}/api/v1/usage/runs?${query}`, url, key);
    runs.push(...body.runs.flatMap((r) => parseUsageRun(r) ?? []));
    if (!body.next) return { url, runs, truncated: false };
    cursor = body.next;
  }
  return { url, runs, truncated: true };
}

async function readPage(
  endpoint: string,
  origin: string,
  key: string,
): Promise<{ runs: unknown[]; next: string | null }> {
  let body: { runs?: unknown; next?: unknown } | undefined;
  try {
    body = await fetchJson<typeof body>({
      url: endpoint,
      headers: { authorization: `Bearer ${key}` },
      // The listed runs carry credits and costs; they are not this command's usage.
      fetch: untrackedFetch(),
    });
  } catch (err) {
    if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
      throw new ConfigError(
        `${origin} rejected MULTIX_API_KEY (HTTP ${err.status}). ${err.status === 403 ? "The key needs the usage scope; create one that has it" : "Check the key"} in the API keys card at ${origin}/dashboard.`,
      );
    }
    if (err instanceof HttpError && err.status === 404) {
      throw new ProviderError(`${origin} does not serve usage runs; update that server.`, "multix");
    }
    throw err;
  }
  if (!Array.isArray(body?.runs)) {
    throw new ProviderError(`Unexpected response from ${origin}/api/v1/usage/runs`, "multix");
  }
  return { runs: body.runs, next: typeof body.next === "string" ? body.next : null };
}
