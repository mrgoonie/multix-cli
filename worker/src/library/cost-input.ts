/** Checks what clients ask of the cost report and its alerts. */

import { FilterError, parseUsageFilter } from "../usage/usage-queries.js";
import { ALERT_METRICS, COST_GROUPS, type CostAlert, type CostGroup } from "./cost-types.js";
import { bad, isEmpty, oneOf, text, wholeNumber } from "./input-checks.js";
import { NONE, groupName, parseProjectId } from "./organise-input.js";

export const DEFAULT_COST_ROWS = 50;
export const MAX_COST_ROWS = 100;
export const DEFAULT_UNUSED_DAYS = 30;
export const MAX_COST_DAYS = 400;
export const MAX_UNUSED_FILES = 100;

export interface CostInput {
  from?: unknown;
  to?: unknown;
  by?: unknown;
  project?: unknown;
  limit?: unknown;
  days?: unknown;
}

/** An existing project by id; names are for people and may change. */
function projectOf(value: unknown): string | undefined {
  return isEmpty(value) ? undefined : (parseProjectId(value) ?? undefined);
}

export function parseCostQuery(input: CostInput, now: number) {
  const dates = new URLSearchParams();
  for (const name of ["from", "to"] as const) {
    const value = text(input[name], name, 40);
    if (value) dates.set(name, value);
  }
  let period: { from: number; to: number };
  try {
    period = parseUsageFilter(dates, now);
  } catch (error) {
    if (error instanceof FilterError) bad(error.message);
    throw error;
  }
  return {
    from: period.from,
    to: period.to,
    by: (oneOf(input.by, "by", COST_GROUPS) ?? "project") as CostGroup,
    project: projectOf(input.project),
    limit: isEmpty(input.limit)
      ? DEFAULT_COST_ROWS
      : wholeNumber(input.limit, "limit", 1, MAX_COST_ROWS),
  };
}

export function parseUnusedQuery(input: CostInput) {
  return {
    days: isEmpty(input.days)
      ? DEFAULT_UNUSED_DAYS
      : wholeNumber(input.days, "days", 1, MAX_COST_DAYS),
    project: projectOf(input.project),
    limit: isEmpty(input.limit) ? 50 : wholeNumber(input.limit, "limit", 1, MAX_UNUSED_FILES),
  };
}

type AlertFields = Omit<CostAlert, "id" | "createdAt" | "crossedAt">;

/** A new alert, or `before` with what the input changes. */
export function parseAlert(input: Record<string, unknown>, before?: AlertFields): AlertFields {
  const metric = oneOf(input.metric, "metric", ALERT_METRICS) ?? before?.metric;
  if (!metric) return bad(`metric must be one of: ${ALERT_METRICS.join(", ")}`);
  const threshold = isEmpty(input.threshold) ? before?.threshold : Number(input.threshold);
  if (threshold === undefined || !(threshold > 0 && threshold <= 1e15)) {
    bad("threshold must be a number above 0");
  }
  const { project_id: project } = input;
  return {
    name: input.name === undefined && before ? before.name : groupName(input.name),
    metric,
    projectId:
      project === undefined
        ? (before?.projectId ?? null)
        : project === null || project === "" || project === NONE
          ? null
          : (parseProjectId(project) ?? null),
    days: isEmpty(input.days)
      ? (before?.days ?? DEFAULT_UNUSED_DAYS)
      : wholeNumber(input.days, "days", 1, MAX_COST_DAYS),
    threshold: threshold as number,
  };
}
