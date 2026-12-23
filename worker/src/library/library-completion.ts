/**
 * The media library as a consumer of finished jobs (jobs/job-completion.ts):
 * the owner's library is told that the job ended and what it reported about
 * its files, then finds the files itself. Holds no URLs, keys or CLI output.
 */

import { type LibrarySettings, libraryEnabled } from "../config.js";
import type { CompletionConsumer } from "../jobs/job-completion.js";
import { type JobView, isTerminal } from "../jobs/job-protocol.js";
import { costOutcome, parseRunCost } from "../usage/run-cost.js";
import type { AccountLibraryNamespace } from "./account-library.js";
import type { JobCompletionReport, ReportedFile } from "./library-types.js";

/** The files of a finished job, from its upload report or, on older containers, its output list. */
function reportedFiles(view: JobView): ReportedFile[] {
  const result = view.result;
  if (result?.files) return result.files.map((file) => ({ ...file }));
  const measured = result?.run?.outputs ?? [];
  return (result?.outputs ?? []).map(({ name, url, bytes }) => {
    const file: ReportedFile = { name, bytes, state: url === null ? "not_sent" : "stored" };
    const same = measured.filter((m) => m.name === name && m.bytes === bytes);
    const only = same.length === 1 ? same[0] : undefined;
    if (only?.sha256) file.sha256 = only.sha256;
    if (only?.durationS !== undefined) file.durationS = only.durationS;
    return file;
  });
}

/**
 * What the run cost, read like the usage ledger reads it (usage/run-cost.ts).
 * It is 0 only when the run proved that it sent nothing to a provider; a cost
 * that nobody reported or could work out is left out.
 */
function runCost(view: JobView): Pick<JobCompletionReport, "costUsd" | "costEstimated"> {
  const run = view.result?.run;
  if (!run) return {};
  const cost = parseRunCost(run.cost);
  if (cost?.actual_source === "no_request") return { costUsd: 0, costEstimated: false };
  const usageUsd = run.usage?.cost_usd;
  const outcome = costOutcome({
    succeeded: view.status === "succeeded" || run.ok === true,
    reachedProvider: undefined,
    usageUsd: typeof usageUsd === "number" && usageUsd >= 0 ? usageUsd : null,
    usageCredits: null,
    cost,
  });
  const costUsd = outcome.reportedUsd ?? outcome.estimatedUsd;
  return costUsd === null ? {} : { costUsd, costEstimated: outcome.reportedUsd === null };
}

export function completionReport(
  jobId: string,
  command: string,
  view: JobView,
): JobCompletionReport | undefined {
  if (!isTerminal(view.status)) return undefined;
  const run = view.result?.run;
  return {
    jobId,
    status: view.status,
    command: command || run?.command || null,
    provider: run?.provider ?? null,
    model: run?.model ?? null,
    ...runCost(view),
    files: reportedFiles(view),
    ...(run?.providerIds?.length ? { receipts: run.providerIds } : {}),
  };
}

export const libraryCompletion: CompletionConsumer<
  { MULTIX_LIBRARY?: AccountLibraryNamespace } & LibrarySettings,
  JobCompletionReport
> = {
  name: "library",
  enabled: (env) => Boolean(env.MULTIX_LIBRARY) && libraryEnabled(env),
  record: ({ jobId, command, view }) => completionReport(jobId, command, view),
  deliver: async (env, userId, report) => env.MULTIX_LIBRARY?.getByName(userId).completeJob(report),
};
