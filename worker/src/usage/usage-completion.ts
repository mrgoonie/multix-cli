/**
 * The usage ledger as a consumer of finished jobs (jobs/job-completion.ts):
 * the job's final facts go to the owner's AccountUsage, which ignores a
 * replay (settle is keyed by job id).
 *
 * The record carries counts, timings, fixed error wording and the CLI's
 * redacted run summary. Output URLs are reduced to "stored or not".
 */

import type { CompletionConsumer } from "../jobs/job-completion.js";
import { type JobView, SERVER_AT_CAPACITY_ERROR, isTerminal } from "../jobs/job-protocol.js";
import type { AccountUsageNamespace } from "./account-usage.js";
import type { SettleInput } from "./usage-types.js";

/**
 * The ledger's view of a finished job; undefined while it is still running, or
 * when it was refused for capacity (the caller released it and was told to retry).
 */
export function settleInputFor(jobId: string, view: JobView): SettleInput | undefined {
  if (!isTerminal(view.status)) return undefined;
  if (view.status === "failed" && view.error === SERVER_AT_CAPACITY_ERROR) return undefined;
  const result = view.result;
  const input: SettleInput = {
    jobId,
    status: view.status,
    createdAt: view.createdAt,
    finishedAt: view.finishedAt ?? view.createdAt,
    exitCode: result?.exitCode ?? null,
    outputs: (result?.outputs ?? []).map((o) => ({
      name: o.name,
      bytes: o.bytes,
      stored: o.url !== null,
    })),
  };
  if (view.runningAt !== undefined) input.runningAt = view.runningAt;
  const error = view.error ?? result?.error;
  if (error) input.error = error;
  if (result?.timings) input.timings = result.timings;
  if (result?.run) input.run = result.run;
  if (result?.stderrTail) input.stderrTail = result.stderrTail;
  return input;
}

export const usageCompletion: CompletionConsumer<
  { MULTIX_USAGE?: AccountUsageNamespace },
  SettleInput
> = {
  name: "usage",
  enabled: (env) => Boolean(env.MULTIX_USAGE),
  record: ({ jobId, view }) => settleInputFor(jobId, view),
  deliver: async (env, userId, input) => env.MULTIX_USAGE?.getByName(userId).settle(input),
};
