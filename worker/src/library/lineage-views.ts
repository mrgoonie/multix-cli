/** How runs and the files they read and made look to every client. */

import { pinnedReference } from "../../../src/media-library/media-reference.js";
import type { FileNode, LineageRun, RunDetails } from "./lineage-types.js";

const iso = (time: number | null): string | null =>
  time === null ? null : new Date(time).toISOString();

const fileView = (file: FileNode | null) =>
  file && {
    asset_id: file.assetId,
    version: file.version,
    /** Names this version for good. */
    ref: pinnedReference(file.assetId, file.version),
    name: file.name,
    kind: file.kind,
    current: file.current,
  };

/** The options in which commands take a prompt, and what they call it elsewhere. */
const PROMPT_OPTIONS = ["prompt", "text"];

export function runView(run: RunDetails) {
  const { request } = run;
  const option = (...names: string[]) => {
    for (const name of names) {
      const value = request?.options[name] ?? request?.applied[name];
      if (value !== undefined) return value;
    }
    return null;
  };
  return {
    id: run.id,
    command: run.command,
    provider: run.provider,
    model: run.model,
    /** null: still running, or nobody reported its end. */
    status: run.status,
    created_at: iso(run.createdAt),
    finished_at: iso(run.finishedAt),
    project: run.project,
    /** The workflow run it was a step of. */
    workflow: run.traceId ? { run_id: run.traceId, step: run.step } : null,
    prompt: option(...PROMPT_OPTIONS),
    negative_prompt: option("negative-prompt"),
    seed: option("seed"),
    /** False: the run is from before requests were recorded, so what is null below is unknown. */
    parameters_known: request !== null,
    args: request?.args ?? null,
    options: request?.options ?? null,
    /** Defaults and server caps that applied without being asked for. */
    applied: request?.applied ?? null,
    /** Values that were not kept in full: they held a key, a signed link or too much text. */
    redacted: request?.redacted ?? [],
    cli_version: request?.cli ?? null,
    /** Ids the provider gave the run, to find it in the provider's own records. */
    receipt_ids: run.receipts,
    /** USD; null: unknown, not free. */
    cost_usd: run.costUsd,
    cost_estimated: run.costEstimated,
    rerun_of: run.rerunOf,
    /** The run whose result was handed out; then nothing was started and nothing new was paid. */
    reused_from: run.reusedFrom,
    reuse: run.reuse,
    inputs: run.inputs.map(({ position, input, file, source, url }) => ({
      position,
      input,
      file: fileView(file),
      /** An output of another run that the library does not have (yet). */
      source: file || !source ? null : { run_id: source.runId, name: source.name },
      url,
    })),
    outputs: run.outputs.map(({ position, name, state, file }) => ({
      position,
      name,
      state,
      file: fileView(file),
    })),
  };
}
export type RunView = ReturnType<typeof runView>;

export const lineageRunView = (run: LineageRun) => ({ distance: run.distance, ...runView(run) });
