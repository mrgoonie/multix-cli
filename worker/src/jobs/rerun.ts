/**
 * Makes a file again from what is known about the run that made it. Whatever
 * cannot be repeated as it was is reported as a problem and never filled in
 * with something else: the caller names a value, or the rerun does not start.
 *
 * `previewRerun` only reads. `startRerun` hands the same request to
 * `submitRun`, with its checks, prices and budgets, and its matching output
 * becomes a new version of the file; no earlier version changes.
 */

import { findModelCapability } from "../../../src/capabilities/model-registry.js";
import { findListed, loadListings } from "../../../src/catalog/discovery/discovery-service.js";
import { MultixError, ValidationError } from "../../../src/core/errors.js";
import { pinnedReference } from "../../../src/media-library/media-reference.js";
import type { Limits } from "../config.js";
import { bad } from "../library/input-checks.js";
import { LibraryError } from "../library/library-errors.js";
import type { LibraryService } from "../library/library-service.js";
import type { RunDetails } from "../library/lineage-types.js";
import { type RunView, runView } from "../library/lineage-views.js";
import { hasGroupKeys } from "./catalog-view.js";
import { CatalogIndex } from "./cli-catalog.js";
import { costPreflight } from "./cost-preflight.js";
import type { JobToolsContext, RunMeta } from "./job-runner.js";
import {
  type PreparedRun,
  type RunOptionValue,
  type RunRequest,
  prepareRun,
} from "./run-argv-builder.js";
import { isMediaOption } from "./run-lineage.js";
import { bare, withPinnedMedia } from "./run-media.js";
import { assertSpendGuard } from "./run-option-caps.js";
import { POSITIONAL_MODEL_COMMANDS } from "./run-price.js";
import { type Submission, submitRun } from "./submit-run.js";

const PROBLEMS = {
  /** Nothing is recorded about how the file was made. */
  origin_unknown: true,
  /** The command is known, what it was asked for is not. */
  parameters_unknown: true,
  /** A recorded value is incomplete because it held a key, a signed link or too much text. */
  parameter_redacted: true,
  input_unavailable: true,
  command_unavailable: true,
  key_missing: true,
  /** The first run did not name its model, and the command could pick another one now. */
  model_unknown: true,
  model_retired: true,
  budget_required: true,
  /** The command or this server does not take the request any more. */
  request_refused: true,
  model_deprecated: false,
  /** The caller gave some parameters of a run that recorded none: the rest stays unknown. */
  settings_unknown: false,
  /** A default changed since: the recorded value is passed on. */
  setting_kept: false,
  /** A default that the first run did not have: nothing recorded to pass on. */
  setting_added: false,
} as const;

export interface RerunProblem {
  code: keyof typeof PROBLEMS;
  /** Such as `options.model`, `args.0` or `inputs.ref`. */
  field?: string;
  message: string;
  /** The rerun does not start until this is settled. */
  blocking: boolean;
}

/** What to do differently from the first run. An option or input of null is left out. */
export interface RerunChanges {
  version?: unknown;
  args?: string[];
  options?: Record<string, RunOptionValue | null>;
  inputs?: Record<string, string | string[] | null>;
}

export type RerunSubmission = Omit<Submission, "request" | "rerun" | "preset" | "estimate">;

interface RerunPlan {
  ref: string;
  version: number;
  file: { id: string; name: string; kind: string };
  run: RunDetails | null;
  request: RunRequest | null;
  prepared: PreparedRun | null;
  problems: RerunProblem[];
}

const catalog = new CatalogIndex();
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const messageOf = (error: unknown): string => {
  if (error instanceof MultixError || error instanceof LibraryError) return error.message;
  throw error;
};

/** Puts one rerun together and notes what stands in its way. */
class Rerun {
  readonly problems: RerunProblem[] = [];
  private readonly options: Record<string, RunOptionValue | null>;
  private readonly inputs: Record<string, string | string[] | null>;

  constructor(
    private readonly ctx: JobToolsContext,
    private readonly limits: Limits,
    private readonly run: RunDetails,
    private readonly changes: RerunChanges,
    private readonly maxCostUsd: number | undefined,
  ) {
    const bareNames = <T>(values: Record<string, T> = {}) =>
      Object.fromEntries(Object.entries(values).map(([name, value]) => [bare(name), value]));
    this.options = bareNames(changes.options);
    this.inputs = bareNames(changes.inputs);
  }

  private note(code: RerunProblem["code"], message: string, field?: string): void {
    this.problems.push({ code, ...(field ? { field } : {}), message, blocking: PROBLEMS[code] });
  }

  /** The request to send, or null when the command cannot run at all. */
  async plan(): Promise<{ request: RunRequest | null; prepared: PreparedRun | null }> {
    const { run, ctx } = this;
    const command = run.command ?? "";
    const entry = catalog.find(command);
    if (!entry || !catalog.isRunnable(command)) {
      this.note(
        "command_unavailable",
        command ? `"${command}" cannot run on this server` : "The command of this run is unknown",
      );
      return { request: null, prepared: null };
    }
    if (!hasGroupKeys(entry.group, ctx.keys)) {
      this.note("key_missing", `No key is saved for ${entry.group}: add it in /dashboard`);
    }
    const request = this.request(command);
    if (this.problems.some((p) => p.blocking && p.code !== "key_missing")) {
      return { request, prepared: null };
    }
    const prepared = await this.prepare(request);
    if (prepared) await this.checkModel(prepared);
    return { request, prepared };
  }

  private request(command: string): RunRequest {
    const recorded = this.run.request;
    const { args: givenArgs } = this.changes;
    if (!recorded && !this.changes.options && !givenArgs) {
      this.note(
        "parameters_unknown",
        "What this run was asked for was not recorded: give its options and args to make the file again",
      );
    } else if (!recorded) {
      this.note(
        "settings_unknown",
        "The other settings and the input files of this run were not recorded: only what you give is sent",
      );
    }
    const options: Record<string, RunOptionValue> = { ...recorded?.options };
    for (const [name, value] of Object.entries(this.options)) {
      if (value === null) delete options[name];
      else options[name] = value;
    }
    for (const field of recorded?.redacted ?? []) {
      const [kind, name = ""] = field.split(".");
      const replaced =
        kind === "args"
          ? givenArgs !== undefined
          : Object.hasOwn(this.options, name) || Object.hasOwn(this.inputs, name);
      if (replaced) continue;
      this.note(
        "parameter_redacted",
        "This value was not kept in full, because it held a key, a signed link or too much text: give it again",
        field,
      );
    }
    const inputs = this.inputValues(command, options);
    return {
      command,
      args: givenArgs ?? recorded?.args ?? [],
      options,
      inputs,
    };
  }

  /** The files of the first run in their recorded versions, unless the caller names others. */
  private inputValues(
    command: string,
    options: Record<string, RunOptionValue>,
  ): Record<string, string | string[]> {
    const values = new Map<string, string[]>();
    const redacted = new Set(this.run.request?.redacted);
    for (const { input, file, source, url } of this.run.inputs) {
      if (Object.hasOwn(this.inputs, input) || Object.hasOwn(this.options, input)) continue;
      const field = isMediaOption(command, input) ? `options.${input}` : `inputs.${input}`;
      if (redacted.has(field) && !file) continue;
      const value = file ? pinnedReference(file.assetId, file.version) : source ? null : url;
      if (value) values.set(input, [...(values.get(input) ?? []), value]);
      else this.note("input_unavailable", "This input is not in your library any more", field);
    }
    for (const [name, given] of Object.entries(this.inputs)) {
      if (given !== null) values.set(name, [given].flat());
    }
    const inputs: Record<string, string | string[]> = {};
    for (const [name, list] of values) {
      const value = list.length === 1 ? (list[0] as string) : list;
      if (isMediaOption(command, name)) options[name] = value;
      else inputs[name] = value;
    }
    return inputs;
  }

  /** Check the request as a run would be, with the settings of the first run instead of today's defaults. */
  private async prepare(request: RunRequest): Promise<PreparedRun | null> {
    const { ctx, limits, run } = this;
    let pinned: RunRequest;
    try {
      pinned = await withPinnedMedia(request, ctx.media);
    } catch (error) {
      this.note("input_unavailable", messageOf(error));
      return null;
    }
    try {
      let prepared = prepareRun(pinned, limits);
      const applied = run.request?.applied ?? {};
      const kept: Record<string, RunOptionValue> = {};
      for (const [name, was] of Object.entries(applied)) {
        const now = prepared.settings[name];
        if (Object.hasOwn(this.options, name) || same(was, now)) continue;
        kept[name] = was;
        this.note(
          "setting_kept",
          `The default is ${now === undefined ? "gone" : `now ${String(now)}`}; the rerun passes ${String(was)} as before`,
          `options.${name}`,
        );
      }
      if (run.request) {
        for (const [name, now] of Object.entries(prepared.settings)) {
          const known = Object.hasOwn(applied, name) || Object.hasOwn(request.options ?? {}, name);
          if (known) continue;
          this.note("setting_added", `New default since then: ${String(now)}`, `options.${name}`);
        }
      }
      if (Object.keys(kept).length > 0) {
        Object.assign(request.options as object, kept);
        prepared = prepareRun({ ...pinned, options: { ...pinned.options, ...kept } }, limits);
      }
      try {
        assertSpendGuard(prepared.command, prepared.uncappedSpend, limits, this.maxCostUsd);
      } catch (error) {
        this.note("budget_required", messageOf(error));
      }
      return prepared;
    } catch (error) {
      this.note("request_refused", messageOf(error));
      return null;
    }
  }

  private async checkModel(prepared: PreparedRun): Promise<void> {
    const { command, group, target, openModel, request } = prepared;
    const positional = POSITIONAL_MODEL_COMMANDS.has(command);
    const field = positional ? "args.0" : "options.model";
    // A model the caller names now is the caller's choice, even one that is on its way out.
    const chosen = positional ? this.changes.args !== undefined : Boolean(this.options.model);
    const named = positional ? request.args?.[0] : request.options?.model;
    if (!chosen && named === undefined) {
      // Nobody names a model, so the one this server picks now has to be the one that ran,
      // wherever that pick comes from.
      const { model: reported, request: recorded } = this.run;
      const before = recorded?.applied.model ?? reported;
      if (openModel || (target && target.model !== before)) {
        const ran = before ? `ran ${String(before)}` : "did not record which one it ran";
        const how = recorded ? "The first run let the command pick a model and" : "The first run";
        const now = target ? `, this one would run ${target.model}` : "";
        this.note("model_unknown", `${how} ${ran}${now}: name the model to use`, field);
        return;
      }
    }
    const model = target?.model ?? (positional ? request.args?.[0] : undefined);
    if (!model) return;
    const state = await this.modelState(target?.provider ?? group, model);
    if (state) {
      this.note(
        state.retired && !chosen ? "model_retired" : "model_deprecated",
        state.message,
        field,
      );
    }
  }

  /** What is known against a model; undefined when nothing is, or the provider's list cannot be read. */
  private async modelState(
    provider: string,
    model: string,
  ): Promise<{ retired: boolean; message: string } | undefined> {
    const { discovery } = this.ctx;
    const [listing] = discovery ? await loadListings(discovery, provider).catch(() => []) : [];
    const readable = listing?.snapshot && listing.source.state !== "unavailable";
    if (discovery && listing && readable) {
      const listed = await findListed(listing, `${provider}:${model}`, discovery);
      if (!listed && !listing.snapshot?.partial) {
        return {
          retired: true,
          message: `${provider} does not list ${model} any more: name a model`,
        };
      }
      const { retires_at: until, replacement, status } = listed ?? {};
      const next = replacement ? `; ${provider} names ${replacement} instead` : "";
      if (until) {
        const retired = Date.parse(until) <= (this.ctx.now ?? Date.now)();
        const when = until.slice(0, 10);
        return {
          retired,
          message: `${model} ${retired ? "was retired" : "will be retired"} on ${when}${next}`,
        };
      }
      if (status === "deprecated") {
        return { retired: false, message: `${provider} marks ${model} as deprecated${next}` };
      }
    }
    return findModelCapability(model, provider)?.deprecated
      ? { retired: false, message: `${model} is deprecated` }
      : undefined;
  }
}

async function planRerun(
  ctx: JobToolsContext,
  library: LibraryService,
  limits: Limits,
  id: unknown,
  changes: RerunChanges,
  maxCostUsd: number | undefined,
): Promise<RerunPlan> {
  const { file, run } = await library.lineage.origin(id, changes.version);
  const base = {
    ref: pinnedReference(file.id, file.version),
    version: file.version,
    file: { id: file.id, name: file.name, kind: file.kind },
    run,
  };
  if (!run) {
    const message = "This file was uploaded: nothing is known about how it was made";
    const problems: RerunProblem[] = [{ code: "origin_unknown", message, blocking: true }];
    return { ...base, request: null, prepared: null, problems };
  }
  const rerun = new Rerun(ctx, limits, run, changes, maxCostUsd);
  const { request, prepared } = await rerun.plan();
  return { ...base, request, prepared, problems: rerun.problems };
}

export interface RerunPreview {
  file: { id: string; ref: string; name: string; version: number };
  run: RunView | null;
  /** What would be sent; null when the command is not known or cannot run. */
  request: Pick<RunRequest, "command" | "args" | "options" | "inputs"> | null;
  problems: RerunProblem[];
  /** False while a problem is blocking. */
  ready: boolean;
  /** The price, as `estimate` gives it for a run; null when it was not worked out. */
  estimate: unknown;
  budget?: unknown;
}

/** What a rerun would send and cost, and what stands in its way. Starts nothing. */
export async function previewRerun(
  ctx: JobToolsContext,
  library: LibraryService,
  limits: Limits,
  id: unknown,
  changes: RerunChanges,
  budget: Pick<Submission, "maxCostUsd" | "costPolicy"> = {},
): Promise<RerunPreview> {
  const plan = await planRerun(ctx, library, limits, id, changes, budget.maxCostUsd);
  const { prepared, request } = plan;
  const priced =
    prepared &&
    costPreflight(prepared.command, {
      options: prepared.costOptions ?? request?.options,
      args: request?.args,
      inputs: request?.inputs,
      estimate: true,
      max_cost_usd: budget.maxCostUsd,
      cost_policy: prepared.uncappedSpend ? "strict" : budget.costPolicy,
    });
  return {
    file: { id: plan.file.id, ref: plan.ref, name: plan.file.name, version: plan.version },
    run: plan.run && runView(plan.run),
    request,
    problems: plan.problems,
    ready: plan.problems.every((p) => !p.blocking),
    estimate: priced?.estimate ?? null,
    ...(priced?.budget ? { budget: priced.budget } : {}),
  };
}

/** Start the rerun through the same path as any run; its output becomes a new version of the file. */
export function startRerun(
  ctx: JobToolsContext,
  library: LibraryService,
  limits: Limits,
  id: unknown,
  changes: RerunChanges,
  submission: RerunSubmission,
): Promise<Record<string, unknown>> {
  const { version, args, options, inputs } = changes;
  return submitRun(ctx, limits, {
    ...submission,
    asked: { rerun: String(id), version, args, options, inputs },
    async load() {
      const plan = await planRerun(ctx, library, limits, id, changes, submission.maxCostUsd);
      const blocking = plan.problems.filter((p) => p.blocking);
      if (!plan.request || blocking.length > 0) {
        const reasons = blocking.map((p) => `${p.field ? `${p.field}: ` : ""}${p.message}`);
        throw new LibraryError("rerun_blocked", `Nothing was started. ${reasons.join(". ")}`);
      }
      const rerun: RunMeta["rerun"] = {
        runId: plan.run?.id ?? null,
        assetId: plan.file.id,
        version: plan.version,
      };
      // A preset would put today's model in place of the recorded one.
      return { request: plan.request, rerun, preset: "none" };
    },
  });
}

/** The changes a client asks for, out of the fields of a run. */
export function rerunChanges(body: Record<string, unknown>): RerunChanges {
  const { version, args, options, inputs } = body;
  const entries = (name: string, value: unknown): Record<string, never> | undefined => {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value))
      bad(`${name} must be an object`);
    return value as Record<string, never>;
  };
  if (args !== undefined && (!Array.isArray(args) || args.some((a) => typeof a !== "string"))) {
    throw new ValidationError("args must be an array of strings");
  }
  const files = entries("inputs", inputs);
  for (const [name, value] of Object.entries(files ?? {})) {
    const list = [value].flat() as unknown[];
    if (value !== null && list.some((item) => typeof item !== "string")) {
      bad(`inputs.${name} must be a reference, an https URL or a list of them`);
    }
  }
  return {
    version,
    args: args as string[] | undefined,
    options: entries("options", options),
    inputs: files,
  };
}
