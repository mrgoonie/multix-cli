/**
 * The dry run of a workflow: every step as it would run, with its command,
 * provider, model, settings, dependencies and price, and what the whole run
 * would cost, before anything is started or recorded. Starting a graph goes
 * through the same quote, so a run that cannot fit its cap is refused before
 * its first step.
 *
 * Outputs of steps that have not run stand for example addresses here. They
 * are used to check and price a step and are never shown.
 */

import type { CostPolicy } from "../../../src/budget/command-cost.js";
import { MultixError } from "../../../src/core/errors.js";
import { MEDIA_KINDS, type MediaKind } from "../../../src/media-library/media-input-kinds.js";
import { secretValues } from "../config.js";
import { type PlannedJob, scrubList } from "../jobs/job-runner.js";
import type { PreparedRun } from "../jobs/run-argv-builder.js";
import { recordedRequest } from "../jobs/run-lineage.js";
import { sanitizeText } from "../redaction.js";
import { type GraphNode, expandGraph, outputKindsOf } from "./workflow-graph.js";
import type { InputValue, WorkflowManifest } from "./workflow-manifest.js";
import {
  type PreparedStep,
  type StepPrice,
  type WorkflowContext,
  WorkflowError,
  prepareStep,
  routeAttempts,
} from "./workflow-step.js";
import { stepJobId } from "./workflow-store.js";

/** Highest output number a reference can name, plus one. */
const EXAMPLES = 100;
const EXTENSIONS: Readonly<Record<MediaKind, string>> = {
  image: "png",
  video: "mp4",
  audio: "mp3",
  model: "glb",
  document: "txt",
  other: "bin",
};

export interface QuotedStep {
  node: GraphNode;
  step?: PreparedStep;
  /** Why the run would not start. */
  refused?: { code: string; message: string };
}

export interface GraphQuote {
  steps: QuotedStep[];
  /** Sum of the prices that are known, by how sure they are. */
  provenUsd: number;
  estimatedUsd: number;
  expectedUsd: number | null;
  /** Most the whole run can cost; null when a step has no price. */
  highUsd: number | null;
  unknown: string[];
  /** The first thing that keeps the run from starting. */
  refused?: { step: string | null; code: string; message: string };
}

const usd = (n: number) => Math.round(n * 1e6) / 1e6;

/** The steps of any manifest as a graph; a list is a chain. */
export function nodesOf(manifest: WorkflowManifest): GraphNode[] {
  if (manifest.version === 2) return expandGraph(manifest);
  return manifest.steps.map((step, i) => {
    const before = manifest.steps[i - 1];
    return { id: step.id, step: step.id, needs: before ? [before.id] : [], definition: step };
  });
}

function exampleOutputs(node: GraphNode): { urls: string[]; kinds: MediaKind[] } {
  const makes = outputKindsOf(node.definition) ?? MEDIA_KINDS;
  const kinds = makes.flatMap((kind) => Array<MediaKind>(EXAMPLES).fill(kind));
  return {
    urls: kinds.map((kind, i) => `https://example.com/${node.id}/${i}.${EXTENSIONS[kind]}`),
    kinds,
  };
}

export interface QuoteTerms {
  inputs: Record<string, InputValue>;
  pins?: Record<string, string>;
  capUsd?: number;
  costPolicy: CostPolicy;
  freeCommands: boolean;
}

export async function quoteGraph(
  ctx: WorkflowContext,
  nodes: readonly GraphNode[],
  { capUsd, costPolicy, freeCommands, inputs, pins }: QuoteTerms,
): Promise<GraphQuote> {
  const outputs: Record<string, string[]> = {};
  const kinds: Record<string, MediaKind[]> = {};
  const quote: GraphQuote = {
    steps: [],
    provenUsd: 0,
    estimatedUsd: 0,
    expectedUsd: 0,
    highUsd: 0,
    unknown: [],
  };
  const secrets = ctx.jobs ? secretValues(ctx.jobs.keys) : [];
  for (const node of nodes) {
    const row: QuotedStep = { node };
    quote.steps.push(row);
    try {
      row.step = await prepareStep(
        ctx,
        node.definition,
        { inputs, outputs, kinds, pins },
        { remaining: capUsd, costPolicy, freeCommands },
      );
    } catch (error) {
      if (!(error instanceof MultixError)) throw error;
      row.refused = { code: error.code, message: sanitizeText(error.message, secrets) };
      quote.refused ??= { step: node.id, ...row.refused };
    }
    const example = exampleOutputs(node);
    outputs[node.id] = example.urls;
    kinds[node.id] = example.kinds;
    addPrice(quote, node.id, row.step?.price);
  }
  if (!quote.refused && capUsd !== undefined && (quote.highUsd ?? 0) > capUsd) {
    quote.refused = {
      step: null,
      code: "BUDGET_EXCEEDED",
      message: `Refusing to run: the ${nodes.length} steps may cost up to $${quote.highUsd} together, more than max_cost_usd $${capUsd}.`,
    };
  }
  return quote;
}

function addPrice(quote: GraphQuote, id: string, price: StepPrice | undefined): void {
  if (!price || price.highUsd === null) {
    quote.unknown.push(id);
    quote.highUsd = null;
    quote.expectedUsd = null;
    return;
  }
  const field = price.status === "proven" ? "provenUsd" : "estimatedUsd";
  quote[field] = usd(quote[field] + price.highUsd);
  if (quote.highUsd !== null) quote.highUsd = usd(quote.highUsd + price.highUsd);
  if (quote.expectedUsd !== null) {
    quote.expectedUsd = usd(quote.expectedUsd + (price.expectedUsd ?? price.highUsd));
  }
}

/** Refuse to start what the dry run would refuse. */
export function assertQuote({ refused }: GraphQuote): void {
  if (!refused) return;
  const where = refused.step ? `step "${refused.step}": ` : "";
  throw new WorkflowError(`${where}${refused.code}: ${refused.message}`, "invalid");
}

/** The first job of every step, as the account's budgets have to hold them. */
export async function plannedJobs(runId: string, quote: GraphQuote): Promise<PlannedJob[]> {
  const jobs: PlannedJob[] = [];
  for (const { node, step } of quote.steps) {
    if (step) jobs.push({ jobId: await stepJobId(runId, node.id, 1), prepared: step.prepared });
  }
  return jobs;
}

/** Settings of a job without keys, links or files. */
function configOf(prepared: PreparedRun, secrets: readonly string[]) {
  const { args, options, applied, cli } = recordedRequest(prepared, secrets);
  return { args, options, applied, cli_version: cli };
}

export function quoteView(quote: GraphQuote, ctx: WorkflowContext) {
  const secrets = ctx.jobs ? scrubList(ctx.jobs.keys, null) : [];
  return {
    steps: quote.steps.map(({ node, step, refused }) => {
      const { route, command } = node.definition;
      return {
        id: node.id,
        step: node.step,
        ...(node.matrix ? { matrix: node.matrix } : {}),
        depends_on: node.needs,
        command: step?.prepared.command ?? command,
        provider: step?.provider ?? null,
        model: step?.model ?? null,
        config: step ? configOf(step.prepared, secrets) : null,
        expected_outputs: outputKindsOf(node.definition) ?? null,
        ...(route ? { route: { ...route, max_attempts: routeAttempts(route) } } : {}),
        cost: {
          status: step?.price.status ?? "unknown",
          expected_usd: step?.price.expectedUsd ?? null,
          high_usd: step?.price.highUsd ?? null,
          ...(step?.price.reason ? { reason: step.price.reason } : {}),
        },
        ...(refused ? { refused } : {}),
      };
    }),
    cost: {
      known_usd: quote.provenUsd,
      estimated_usd: quote.estimatedUsd,
      unknown_steps: quote.unknown,
      expected_usd: quote.expectedUsd,
      high_usd: quote.highUsd,
    },
  };
}
