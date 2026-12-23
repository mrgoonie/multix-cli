/** Workflow authorizations and runs as REST, MCP and the dashboard show them. */

import { version as cliVersion } from "../../../package.json";
import { redactUrlsInText } from "../../../src/core/redact.js";
import { judgeAttempt } from "../../../src/routing/route-gate.js";
import { canonical } from "../jobs/submit-run.js";
import type { RunDetails } from "../library/lineage-types.js";
import { sha256Hex } from "../library/storage-binding.js";
import type { GraphManifest, GraphNode } from "./workflow-graph.js";
import { usedOutputs } from "./workflow-outputs.js";
import {
  type StepState,
  type WorkflowAuthorization,
  type WorkflowRun,
  type WorkflowRunSummary,
  currentStep,
  inFlight,
  isFinished,
} from "./workflow-store.js";

export const RECORD_SCHEMA = "multix.workflow-run/v1";

const iso = (ms: number) => new Date(ms).toISOString();
const usd = (n: number) => Math.round(n * 1e6) / 1e6;

export function authorizationView(auth: WorkflowAuthorization) {
  return {
    authorization_id: auth.id,
    uri: auth.uri,
    owner: auth.ownerId,
    skill: auth.name,
    revision: auth.revision,
    digest: auth.digest,
    max_cost_usd: auth.maxCostUsd ?? null,
    cost_policy: auth.costPolicy,
    granted_at: iso(auth.grantedAt),
  };
}

function stepView(step: StepState) {
  return {
    id: step.id,
    command: step.command,
    status: step.status,
    job_id: step.jobId ?? null,
    outputs: step.outputs ?? [],
    estimate_usd: step.estimateUsd ?? null,
    ...(step.error ? { error: step.error } : {}),
    ...(step.note ? { note: step.note } : {}),
  };
}

/** What a graph's step adds: where it stands in the graph, and what became of its money. */
function graphStepView(step: StepState, node: GraphNode) {
  const started = step.status !== "pending" && step.status !== "skipped";
  return {
    ...stepView(step),
    // The id of a job whose start got no clear answer is what tells whether it runs.
    job_id: step.jobId ?? (step.status === "starting" ? (step.lease?.jobId ?? null) : null),
    step: node.step,
    ...(node.matrix ? { matrix: node.matrix } : {}),
    depends_on: node.needs,
    provider: step.provider ?? null,
    model: step.model ?? null,
    attempt: step.attempt ?? 1,
    planned_usd: step.plannedUsd ?? null,
    actual_usd: step.actualUsd ?? null,
    charge: started ? (step.charge ?? null) : "none",
    ...(step.routes
      ? {
          routes: step.routes.map((r) => ({
            attempt: r.attempt,
            offering: r.offering,
            state: r.state,
            job_id: r.run_id ?? null,
            ...(r.error ? { error_code: r.error.code } : {}),
            reason: judgeAttempt(r).reason,
          })),
        }
      : {}),
    ...(step.reusedFrom
      ? { reuse: { from_run_id: step.reusedFrom, run_id: step.reuseId ?? null } }
      : {}),
  };
}

const count = (run: WorkflowRun, ...states: StepState["status"][]) =>
  run.steps.filter((s) => states.includes(s.status)).length;

export function runView(run: WorkflowRun) {
  const { graph } = run;
  const manifest = run.manifest as GraphManifest;
  const succeeded = count(run, "succeeded");
  return {
    run_id: run.id,
    status: run.status,
    uri: run.uri,
    revision: run.revision,
    digest: run.digest,
    inputs: run.inputs,
    ...(run.media ? { media: run.media } : {}),
    current_step: run.status === "running" ? (currentStep(run)?.id ?? null) : null,
    ...(graph
      ? {
          manifest_version: 2,
          trace_id: run.id,
          running_steps: run.steps.filter(inFlight).map((s) => s.id),
          concurrency: manifest.concurrency,
          on_failure: manifest.on_failure,
          reuse: run.reuse === true,
          result: {
            succeeded,
            failed: count(run, "failed", "timed_out"),
            canceled: count(run, "canceled"),
            skipped: count(run, "skipped"),
            // Finished steps keep their outputs when the run as a whole did not succeed.
            partial: isFinished(run) && run.status !== "succeeded" && succeeded > 0,
          },
          unresolved_steps: run.steps.filter(isUnresolved).map((s) => s.id),
        }
      : {}),
    steps: run.steps.map((step, i) => {
      const node = graph?.[i];
      return node ? graphStepView(step, node) : stepView(step);
    }),
    max_cost_usd: run.maxCostUsd ?? null,
    spent_usd: usd(run.spentUsd),
    ...(run.error ? { error: run.error } : {}),
    created_at: iso(run.createdAt),
    updated_at: iso(run.updatedAt),
    ...(isFinished(run)
      ? {}
      : { next: { tool: "multix_workflow", arguments: { action: "status", run_id: run.id } } }),
  };
}

/** Whether nobody can tell yet if a step cost money: check its job before paying for it again. */
export const isUnresolved = (step: StepState): boolean =>
  step.charge === "unknown" || (step.status === "starting" && step.note !== undefined);

export const runSummary = (run: WorkflowRunSummary) => ({
  run_id: run.id,
  status: run.status,
  uri: run.uri,
  current_step: run.currentStep,
  created_at: iso(run.createdAt),
});

/** A value a run was given, without keys and without the query of a link. */
function safeValue(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value !== "string") return value;
  let text = value;
  for (const secret of secrets) text = text.split(secret).join("[redacted]");
  return text.startsWith("multix://") ? text : redactUrlsInText(text);
}

/**
 * The record of a run, for keeping: what was run under which digest, what each
 * step read, made and cost, and nothing secret: no key, no signed link, no
 * command output. `trace` is what the library knows, by job id; without it the
 * hashes still tell the files apart, and no library id is made up.
 */
export async function runRecord(
  run: WorkflowRun,
  trace: ReadonlyMap<string, RunDetails> | null,
  secrets: readonly string[],
) {
  const { graph } = run;
  const steps = run.steps.map((step, i) => {
    const node = graph?.[i];
    const seen = trace?.get(step.reuseId ?? step.jobId ?? "");
    const library = trace?.get(step.jobId ?? "") ?? seen;
    return {
      id: step.id,
      step: node?.step ?? step.id,
      ...(node?.matrix ? { matrix: node.matrix } : {}),
      depends_on: node?.needs ?? (i > 0 ? [run.steps[i - 1]?.id] : []),
      status: step.status,
      command: step.command,
      provider: step.provider ?? seen?.provider ?? null,
      model: step.model ?? seen?.model ?? null,
      cli_version: seen?.request?.cli ?? cliVersion,
      job_id: step.jobId ?? step.lease?.jobId ?? null,
      attempt: step.attempt ?? 1,
      request_sha256: step.requestSha256 ?? null,
      reads: node
        ? usedOutputs(run, node).map(({ input, step: from, runId, name, sha256 }) => ({
            input,
            from_step: from,
            job_id: runId,
            name,
            sha256,
          }))
        : [],
      outputs: (step.files ?? step.outputs ?? []).map((file) => {
        const stored = library?.outputs.find((o) => o.name === file.name)?.file;
        return {
          name: file.name,
          bytes: file.bytes,
          sha256: "sha256" in file ? file.sha256 : null,
          asset_id: stored?.assetId ?? null,
          version: stored?.version ?? null,
        };
      }),
      receipt_ids: step.receipts?.length ? step.receipts : (seen?.receipts ?? []),
      estimate_usd: step.estimateUsd ?? null,
      actual_usd: step.actualUsd ?? null,
      charge:
        step.status === "pending" || step.status === "skipped" ? "none" : (step.charge ?? null),
      ...(step.reusedFrom ? { reused_from: step.reusedFrom, reuse_id: step.reuseId ?? null } : {}),
      ...(step.routes
        ? {
            routes: step.routes.map((r) => ({
              attempt: r.attempt,
              offering: r.offering,
              job_id: r.run_id ?? null,
              state: r.state,
              operation_id: r.receipt?.operation_id ?? null,
            })),
          }
        : {}),
      ...(step.error ? { error: step.error } : {}),
    };
  });
  const paid = steps.filter((s) => s.charge !== "none");
  const known = paid.every((s) => s.actual_usd !== null);
  return {
    schema: RECORD_SCHEMA,
    run_id: run.id,
    trace_id: run.id,
    status: run.status,
    workflow: {
      uri: run.uri,
      owner: run.ownerId,
      skill: run.name,
      revision: run.revision,
      digest: run.digest,
      manifest_version: run.manifest.version,
    },
    authorization_id: run.authorizationId,
    inputs: Object.fromEntries(
      Object.entries(run.inputs).map(([name, value]) => [name, safeValue(value, secrets)]),
    ),
    inputs_sha256: await sha256Hex(redactUrlsInText(canonical(run.inputs))),
    library_files: Object.entries(run.media ?? {}).map(([ref, pinned]) => ({
      ref,
      pinned_ref: pinned,
      sha256: run.mediaSha256?.[pinned] ?? null,
    })),
    library: trace ? "read" : "not_available",
    steps,
    edges: steps.flatMap((s) => s.depends_on.map((from) => ({ from, to: s.id }))),
    cost: {
      max_usd: run.maxCostUsd ?? null,
      cost_policy: run.costPolicy,
      estimate_usd: usd(run.spentUsd),
      actual_usd: known ? usd(paid.reduce((sum, s) => sum + (s.actual_usd ?? 0), 0)) : null,
      unresolved_steps: run.steps.filter(isUnresolved).map((s) => s.id),
    },
    ...(run.error ? { error: run.error } : {}),
    created_at: iso(run.createdAt),
    updated_at: iso(run.updatedAt),
  };
}
