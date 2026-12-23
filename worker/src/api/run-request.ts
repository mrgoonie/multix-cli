/** Reads what a client asks a run to do; prepareRun checks the details against the command. */

import { COST_POLICIES, type CostPolicy } from "../../../src/budget/command-cost.js";
import { DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS, PROJECT_RE } from "../jobs/job-runner.js";
import type { RunRequest } from "../jobs/run-argv-builder.js";
import { IDEMPOTENCY_KEY_RE, type Submission } from "../jobs/submit-run.js";
import { ApiError } from "./api-http.js";

const bad = (message: string): never => {
  throw new ApiError(400, "bad_request", message);
};

export type RunFields = Omit<Submission, "request" | "rerun"> & {
  request: Omit<RunRequest, "command" | "media">;
};

/** Everything but the command: the same fields, whatever names the command. */
export function runFields(body: Record<string, unknown>): RunFields {
  const { args, options, inputs, preset, project, reuse } = body;
  const { wait_seconds: wait, max_cost_usd: maxCost, cost_policy: costPolicy } = body;
  const { idempotency_key: key } = body;
  if (
    args !== undefined &&
    (!Array.isArray(args) || args.length > 20 || args.some((a) => typeof a !== "string"))
  ) {
    bad("args must be an array of at most 20 strings");
  }
  for (const [name, value] of Object.entries({ options, inputs })) {
    if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) {
      bad(`${name} must be an object`);
    }
  }
  if (
    wait !== undefined &&
    (typeof wait !== "number" || !Number.isInteger(wait) || wait < 0 || wait > MAX_WAIT_SECONDS)
  ) {
    bad(`wait_seconds must be an integer from 0 to ${MAX_WAIT_SECONDS}`);
  }
  if (
    maxCost !== undefined &&
    (typeof maxCost !== "number" || !Number.isFinite(maxCost) || maxCost < 0)
  ) {
    bad("max_cost_usd must be a number of USD, at least 0");
  }
  if (costPolicy !== undefined && !COST_POLICIES.includes(costPolicy as CostPolicy)) {
    bad(`cost_policy must be ${COST_POLICIES.join(" or ")}`);
  }
  if (preset !== undefined && (typeof preset !== "string" || preset.length > 64)) {
    bad('preset must be a preset name or "none"');
  }
  if (project !== undefined && (typeof project !== "string" || !PROJECT_RE.test(project))) {
    bad("project must be 1 to 64 letters, digits, '.', '_' or '-'");
  }
  if (reuse !== undefined && typeof reuse !== "boolean") bad("reuse must be true or false");
  if (key !== undefined && (typeof key !== "string" || !IDEMPOTENCY_KEY_RE.test(key))) {
    bad("idempotency_key must be 1 to 200 visible ASCII characters without spaces");
  }
  return {
    request: {
      args: args as string[] | undefined,
      options: options as RunRequest["options"],
      inputs: inputs as RunRequest["inputs"],
    },
    waitSeconds: (wait as number | undefined) ?? DEFAULT_WAIT_SECONDS,
    maxCostUsd: maxCost as number | undefined,
    costPolicy: costPolicy as CostPolicy | undefined,
    preset: preset as string | undefined,
    project: project as string | undefined,
    reuse: reuse as boolean | undefined,
    idempotencyKey: key as string | undefined,
  };
}

export function runRequest(body: Record<string, unknown>): Submission {
  const { command } = body;
  if (typeof command !== "string" || !command.trim() || command.length > 100) {
    return bad('command is required, e.g. "gemini generate"');
  }
  const fields = runFields(body);
  return { ...fields, request: { command, ...fields.request } };
}

/** The key may also be sent as the `Idempotency-Key` header. */
export function withIdempotencyHeader(
  request: Request,
  body: Record<string, unknown>,
): Record<string, unknown> {
  const key = request.headers.get("idempotency-key");
  return key === null || body.idempotency_key !== undefined
    ? body
    : { ...body, idempotency_key: key };
}
