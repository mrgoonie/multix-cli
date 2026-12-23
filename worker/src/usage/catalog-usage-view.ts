/**
 * The catalogue's usage view: the account's own runs on this server, counted
 * by the same code as `multix catalog usage`, so the same runs give the same
 * rows. Without a ledger the caller may read, `usage` is empty and `ledger`
 * says why.
 */

import {
  CATALOG_SCHEMA,
  USAGE_GROUPS,
  type UsageGroup,
} from "../../../src/catalog/catalog-types.js";
import { ValidationError } from "../../../src/core/errors.js";
import { parseSince } from "../../../src/core/parse-since.js";
import type { AccountUsageStub } from "./account-usage.js";

export interface UsageViewQuery {
  by?: string;
  provider?: string;
  /** An age (12h, 7d) or an ISO date. */
  since?: string;
}

function sinceOf(value: string | undefined): number | undefined {
  if (!value) return undefined;
  try {
    return parseSince(value);
  } catch {
    throw new ValidationError(`Invalid since: ${value}. Use 30m, 12h, 7d or an ISO date.`);
  }
}

export async function usageView(
  usage: AccountUsageStub | undefined,
  query: UsageViewQuery,
): Promise<Record<string, unknown>> {
  const by = query.by ?? "offering";
  if (!(USAGE_GROUPS as readonly string[]).includes(by)) {
    throw new ValidationError(`Invalid by: ${by}. Valid: ${USAGE_GROUPS.join(", ")}`);
  }
  const since = sinceOf(query.since);
  const head = { schema: CATALOG_SCHEMA, view: "usage", by, scope: "multix server" };
  if (!usage) {
    return {
      ...head,
      usage: [],
      ledger: {
        available: false,
        reason:
          "This server keeps no usage ledger, or this API key has no usage scope. multix catalog usage counts the runs in the run ledger on your machine.",
      },
    };
  }
  const {
    usage: rows,
    runs,
    truncated,
  } = await usage.catalogUsage(by as UsageGroup, {
    ...(since === undefined ? {} : { since }),
    ...(query.provider ? { provider: query.provider } : {}),
  });
  return { ...head, usage: rows, ledger: { available: true, runs, truncated } };
}
