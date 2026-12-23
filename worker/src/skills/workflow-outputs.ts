/**
 * What a finished step of a workflow graph leaves behind: its files with
 * their hashes, whether it cost money, and which outputs the next step reads.
 */

import { redactUrlsInText } from "../../../src/core/redact.js";
import { mediaKindsOf } from "../../../src/media-library/media-input-kinds.js";
import { pinnedReference } from "../../../src/media-library/media-reference.js";
import type { JobView } from "../jobs/job-protocol.js";
import type { RunRequest } from "../jobs/run-argv-builder.js";
import { isMediaOption } from "../jobs/run-lineage.js";
import { bare } from "../jobs/run-media.js";
import { canonical } from "../jobs/submit-run.js";
import type { AccountLibraryStub } from "../library/account-library.js";
import { kindOf } from "../library/media-kind.js";
import { sha256Hex } from "../library/storage-binding.js";
import { type RunCost, costOutcome, parseRunCost } from "../usage/run-cost.js";
import { reachedProvider } from "../usage/usage-ledger.js";
import type { ChargeState } from "../usage/usage-types.js";
import { type GraphNode, textsOf } from "./workflow-graph.js";
import { refsIn } from "./workflow-step-parser.js";
import type { StepCharge, StepFile, StepOutput, StepState, WorkflowRun } from "./workflow-store.js";

/** The outputs of a job with the hash and kind of each. */
export function filesOf(outputs: readonly StepOutput[], view?: JobView): StepFile[] {
  const result = view?.result;
  return outputs.map(({ name, bytes }) => {
    const file = [...(result?.files ?? []), ...(result?.run?.outputs ?? [])].find(
      (f) => f.name === name && f.sha256,
    );
    return { name, bytes, kind: kindOf(file?.mime ?? null, name), sha256: file?.sha256 ?? null };
  });
}

const CHARGES: Readonly<Record<ChargeState, StepCharge>> = {
  no_charge: "none",
  charged: "charged",
  uncertain: "unknown",
  pending: "unknown",
};
export const chargeOf = (state: ChargeState): StepCharge => CHARGES[state];

/** What a finished job proved about money, by the same rules as the usage ledger. */
export function jobFacts(
  view: JobView,
  free: boolean,
): Pick<StepState, "charge" | "actualUsd" | "receipts" | "model"> {
  const { result } = view;
  const run = result?.run;
  const cost: RunCost | undefined = parseRunCost(run?.cost);
  const outcome = costOutcome({
    succeeded: view.status === "succeeded" || run?.ok === true,
    reachedProvider: reachedProvider({
      run,
      timings: result?.timings,
      exitCode: result?.exitCode ?? null,
      error: view.error ?? result?.error,
    }),
    usageUsd: run?.usage?.cost_usd ?? null,
    usageCredits: run?.usage?.credits ?? null,
    cost,
    ...(free ? { price: { free, expectedUsd: 0, holdUsd: 0, upperBound: "proven" } } : {}),
  });
  const charge = chargeOf(outcome.charge);
  return {
    charge,
    actualUsd: charge === "none" ? 0 : outcome.reportedUsd,
    receipts: run?.providerIds ?? [],
    ...(run?.model ? { model: run.model } : {}),
  };
}

/** Hash of what a job was asked for. Links count without their query, which changes with every signature. */
export const requestHash = ({ command, args, options, inputs }: RunRequest): Promise<string> =>
  sha256Hex(redactUrlsInText(canonical({ command, args, options, inputs })));

export interface UsedOutput {
  /** The input or option that reads it. */
  input: string;
  step: string;
  /** The job that made it, and the name of the file. */
  runId: string;
  name: string;
  sha256: string | null;
}

/** The outputs of other steps a step reads, as far as those steps have finished. */
export function usedOutputs(run: WorkflowRun, node: GraphNode): UsedOutput[] {
  const used = new Map<string, UsedOutput>();
  for (const { name, at, text } of textsOf(node.definition)) {
    for (const ref of refsIn(text, at)) {
      if (!("step" in ref)) continue;
      const from = run.steps.find((s) => s.id === ref.step);
      const files = (from?.files ?? []).filter((f) => !ref.kind || f.kind === ref.kind);
      const file = files[ref.index];
      if (!from?.jobId || !file) continue;
      const input = bare(name);
      used.set(`${input} ${from.id} ${file.name}`, {
        input,
        step: from.id,
        runId: from.jobId,
        name: file.name,
        sha256: file.sha256,
      });
    }
  }
  return [...used.values()];
}

/**
 * The request with the outputs of earlier steps named by their library file
 * where the library has them already. Only a file with a known hash lets an
 * equal earlier result be found, and a signed link has none.
 */
export async function withLibraryOutputs(
  request: RunRequest,
  run: WorkflowRun,
  node: GraphNode,
  library: AccountLibraryStub | undefined,
): Promise<RunRequest> {
  if (!library) return request;
  const known = new Map<string, { ref: string; kind: string }>();
  for (const step of run.steps) {
    if (!node.needs.includes(step.id) || !step.jobId) continue;
    // The library is a help here, not a need: without it the step reads the link.
    const made = await library.run(step.jobId).catch(() => null);
    for (const { name, file } of made?.outputs ?? []) {
      const url = step.outputs?.find((o) => o.name === name)?.url;
      if (url && file) {
        known.set(url, { ref: pinnedReference(file.assetId, file.version), kind: file.kind });
      }
    }
  }
  if (known.size === 0) return request;
  const swap = <T>(values: Record<string, T> | undefined, takes: (name: string) => boolean) =>
    values &&
    (Object.fromEntries(
      Object.entries(values).map(([name, raw]) => {
        const kinds: readonly string[] = mediaKindsOf(request.command, bare(name)) ?? [];
        const one = (value: unknown) => {
          const file = known.get(String(value));
          return file && kinds.includes(file.kind) ? file.ref : value;
        };
        if (!takes(bare(name))) return [name, raw];
        return [name, Array.isArray(raw) ? raw.map(one) : one(raw)];
      }),
    ) as Record<string, T>);
  return {
    ...request,
    ...(request.inputs ? { inputs: swap(request.inputs, () => true) } : {}),
    ...(request.options
      ? { options: swap(request.options, (name) => isMediaOption(request.command, name)) }
      : {}),
  };
}
