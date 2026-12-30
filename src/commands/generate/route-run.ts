/**
 * `multix generate --route <policy>`: run a portable model on one of the
 * providers the caller approved. An explicit provider, a `<provider>:<model>`
 * or a preset always wins and runs exactly as without the flag.
 *
 * A routed run without fallback is one provider command in this process, like
 * any other `generate`. With `--route-fallback` each attempt is its own multix
 * process, so it has its own receipt and history entry, and the next one
 * starts only when route-gate.ts proves that the last one bought nothing.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { type Command, Option } from "commander";
import { readHistory } from "../../agent/history-store.js";
import type { ResultEnvelope } from "../../agent/result-envelope.js";
import { run } from "../../agent/run-state.js";
import { parseCostPolicy, parseMaxCost } from "../../budget/command-cost.js";
import { compactReceipt } from "../../budget/cost-receipt.js";
import { aggregateUsage } from "../../catalog/usage-aggregate.js";
import { ClassifiedError, type ErrorInfo, classifyMessage } from "../../core/error-classify.js";
import { ConfigError } from "../../core/errors.js";
import { createLogger } from "../../core/logger.js";
import {
  DEFAULT_ATTEMPTS,
  FALLBACK_FLAG,
  MAX_ATTEMPTS,
  type RouteAttempt,
  fallbackEnabled,
  judgeAttempt,
  nextStep,
  routingOutcome,
} from "../../routing/route-gate.js";
import {
  type BuiltPlan,
  noRouteError,
  parseProviders,
  planRoutes,
} from "../../routing/route-plan.js";
import {
  ROUTE_POLICIES,
  type RouteBody,
  type RouteCandidate,
  type RouteEvidence,
  type RoutePolicy,
  type RouteRequest,
} from "../../routing/route-types.js";
import { atlas3dPriceSnapshot } from "../agent/atlas-3d-prices.js";
import { groupReady } from "../agent/provider-group-keys.js";
import { type GenerateOpts, buildInput, copyOutput, findCommand, forwarded } from "./index.js";

/** Default for --route-providers: the providers a routed run may pay. */
export const ROUTE_PROVIDERS_ENV = "MULTIX_ROUTE_PROVIDERS";

export function referenceImageOption(): Option {
  return new Option(
    "--reference-image <url>",
    "Kling 4.5 Preview routing on fal only: repeat 1-9 HTTPS URLs in prompt order for a composite first frame",
  ).argParser((url: string, images: string[] = []) => [...images, url]);
}

export function parsePolicy(value: string): RoutePolicy {
  if (!(ROUTE_POLICIES as readonly string[]).includes(value)) {
    throw new ConfigError(`--route must be ${ROUTE_POLICIES.join(", ")}; got ${value}`);
  }
  return value as RoutePolicy;
}

/** What this machine's run history saw of each offering. */
export function localEvidence(): RouteEvidence[] {
  return aggregateUsage(readHistory(), "offering").map((u) => ({
    offering: u.key,
    operations: u.operations,
    completed: u.completed,
    success_rate: u.success_rate,
    p50_s: u.p50_s,
    p95_s: u.p95_s,
    cost_per_success_usd: u.cost.per_success_usd,
    last_at: u.last_at,
  }));
}

/** Atlas's live 3D prices, when the request is 3D; the shipped price otherwise. */
export async function atlasPrices(task: string, cacheOnly: boolean) {
  if (task !== "3d") return undefined;
  const atlas3dPrices = await atlas3dPriceSnapshot({ cacheOnly }).catch(() => undefined);
  return atlas3dPrices && { atlas3dPrices };
}

/** The portable request behind the generate flags. */
export function routeRequest(task: string, words: string[], opts: GenerateOpts): RouteRequest {
  if (task !== "video" && task !== "3d") {
    throw new ConfigError(`--route serves video and 3d, not ${task}`);
  }
  const input = buildInput(task, words, opts);
  for (const [flag, value] of [
    ["--video", input.video],
    ["--audio", input.audio],
    ["--num-images", input.numImages],
  ] as const) {
    if (value !== undefined) throw new ConfigError(`${flag} cannot be combined with --route`);
  }
  if (input.images.length > 1) throw new ConfigError("--route takes one --image");
  const image = input.images[0];
  return {
    task: task === "video" && (image || opts.referenceImage) ? "image-to-video" : task,
    ...(opts.referenceImage ? { image_urls: opts.referenceImage } : {}),
    model: opts.model ?? "",
    ...(input.prompt ? { prompt: input.prompt } : {}),
    ...(image ? { image } : {}),
    ...(input.endImage ? { end_image: input.endImage } : {}),
    ...(input.duration !== undefined ? { duration_s: Number(input.duration) } : {}),
    ...(input.resolution ? { resolution: input.resolution } : {}),
    ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
    ...(input.generateAudio !== undefined ? { audio: input.generateAudio } : {}),
    ...(opts.routeRegion ? { region: opts.routeRegion } : {}),
  };
}

/** Why an explicit choice keeps routing out, or undefined when it may choose. */
function explicitChoice(opts: GenerateOpts): string | undefined {
  if (run.preset) return `the preset "${run.preset.name}" names ${run.preset.model}`;
  if (opts.provider) return `--provider ${opts.provider} was given`;
  if (opts.model?.includes(":")) return `--model ${opts.model} names its provider`;
  return undefined;
}

/** The provider command's arguments for one route. */
export function routeArgs(
  candidate: Pick<RouteCandidate, "model">,
  body: RouteBody,
  opts: GenerateOpts,
  target: Command,
): string[] {
  const has = (flag: string) => target.options.some((o) => o.long === flag);
  const out = [candidate.model, "--input", JSON.stringify(body.input)];
  if (body.endpoint) out.push("--type", body.endpoint);
  for (const [field, file] of Object.entries(body.files ?? {})) {
    out.push("--file", `${field}=${file}`);
  }
  if (opts.output && has("--output")) out.push("--output", opts.output);
  if (opts.async) out.push(has("--async") ? "--async" : "--detach");
  if (opts.waitTimeout !== undefined) out.push("--wait-timeout", opts.waitTimeout);
  return out;
}

export interface ChildRun {
  exitCode: number;
  envelope?: ResultEnvelope;
}

const MAX_CHILD_OUTPUT = 32 * 1024 * 1024;

/** Run one attempt as its own multix process and read its result envelope. */
function runChild(args: string[], env: Record<string, string>): Promise<ChildRun> {
  return new Promise((resolve, reject) => {
    const cli = process.argv[1];
    if (!cli) {
      reject(new Error("multix generate: cannot find the multix program to run an attempt"));
      return;
    }
    const child = spawn(process.execPath, [...process.execArgv, cli, ...args], {
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, ...env },
    });
    // Stopping the routed run stops the attempt, which reports its own job.
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const handlers = signals.map((s) => [s, () => void child.kill(s)] as const);
    for (const [s, handler] of handlers) process.on(s, handler);
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_CHILD_OUTPUT) chunks.push(chunk);
    });
    const done = () => {
      for (const [s, handler] of handlers) process.off(s, handler);
    };
    child.on("error", (error) => {
      done();
      reject(error);
    });
    child.on("close", (code) => {
      done();
      let envelope: ResultEnvelope | undefined;
      try {
        envelope = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ResultEnvelope;
      } catch {
        envelope = undefined;
      }
      resolve({ exitCode: code ?? 1, ...(envelope ? { envelope } : {}) });
    });
  });
}

/** What the envelope of one attempt says, in the gate's terms. */
export function attemptOf(
  attempt: number,
  candidate: Pick<RouteCandidate, "offering" | "provider" | "model">,
  cap: number,
  child: ChildRun,
): RouteAttempt {
  const e = child.envelope;
  const receipt = compactReceipt(e?.cost);
  // A finished run says so in its envelope and hands over a file or the provider's
  // answer; a process that just ended (even with status 0) has proven neither.
  const done = e?.ok === true && (e.outputs.length > 0 || e.data !== undefined);
  return {
    attempt,
    offering: candidate.offering,
    provider: candidate.provider,
    model: candidate.model,
    state: done && child.exitCode === 0 ? "succeeded" : "failed",
    ...(e?.history_id ? { run_id: e.history_id } : {}),
    ...(e?.provider_ids?.length ? { provider_ids: e.provider_ids } : {}),
    ...(e?.error
      ? {
          error: {
            code: e.error.code,
            message: e.error.message,
            ...(e.error.http_status ? { http_status: e.error.http_status } : {}),
          },
        }
      : done
        ? {}
        : { error: { code: "UNKNOWN", message: "The attempt gave no readable result" } }),
    ...(receipt
      ? {
          receipt: {
            operation_id: receipt.operation_id,
            role: receipt.role,
            status: receipt.status,
            ...(receipt.actual_usd !== undefined ? { actual_usd: receipt.actual_usd } : {}),
            ...(receipt.actual_source ? { actual_source: receipt.actual_source } : {}),
          },
        }
      : {}),
    cap_usd: cap,
  };
}

function attemptLimit(opts: GenerateOpts): number {
  if (opts.routeAttempts === undefined) return DEFAULT_ATTEMPTS;
  const n = Number(opts.routeAttempts);
  if (!Number.isInteger(n) || n < 1 || n > MAX_ATTEMPTS) {
    throw new ConfigError(`--route-attempts must be 1 to ${MAX_ATTEMPTS}`);
  }
  return n;
}

/** Fallback needs its flag, the switch and a budget; anything missing refuses before a request. */
function assertFallbackAllowed(opts: GenerateOpts): void {
  if (!fallbackEnabled(process.env[FALLBACK_FLAG])) {
    throw new ConfigError(
      `--route-fallback is off: set ${FALLBACK_FLAG}=true in your shell or ~/.multix/.env to allow it`,
    );
  }
  if (opts.maxCost === undefined) {
    throw new ConfigError("--route-fallback needs --max-cost: the cap covers every attempt");
  }
  if (opts.async) {
    throw new ConfigError(
      "--route-fallback cannot be combined with --async: only a finished attempt proves what it cost",
    );
  }
}

/** Run the plan's routes in order until one succeeds or the gate stops. */
export async function runWithFallback(
  built: BuiltPlan,
  opts: GenerateOpts,
  root: Command,
  start: (args: string[], env: Record<string, string>) => Promise<ChildRun> = runChild,
): Promise<{ attempts: RouteAttempt[]; stopped: string; last?: ChildRun }> {
  const limits = {
    max_cost_usd: parseMaxCost(opts.maxCost),
    max_attempts: attemptLimit(opts),
  };
  const id = `r_${randomBytes(8).toString("hex")}`;
  const log = createLogger({ verbose: opts.verbose ?? false, stderr: true });
  const attempts: RouteAttempt[] = [];
  let last: ChildRun | undefined;
  for (;;) {
    const step = nextStep(built.plan, attempts, limits);
    if (!step.run) return { attempts, stopped: step.reason, ...(last ? { last } : {}) };
    const candidate = built.plan.candidates.find(
      (c) => c.offering === step.offering,
    ) as RouteCandidate;
    const body = built.bodies.get(step.offering) as RouteBody;
    const names = candidate.command.split(" ");
    const args = [
      ...names,
      ...routeArgs(candidate, body, opts, findCommand(root, names)),
      "--json",
      "--max-cost",
      String(step.remaining_usd),
      "--cost-policy",
      built.plan.cost_policy,
      ...(opts.verbose ? ["--verbose"] : []),
    ];
    log.info(`Attempt ${step.attempt}: ${step.offering}`);
    last = await start(args, { MULTIX_ROUTE_RUN: `${id}#${step.attempt}` });
    attempts.push(attemptOf(step.attempt, candidate, step.remaining_usd, last));
  }
}

/** The failure of the last attempt, never marked retryable when it may have cost money. */
function failureOf(attempt: RouteAttempt, child: ChildRun, stopped: string): ErrorInfo {
  const message = attempt.error?.message ?? "The attempt failed";
  const base = child.envelope?.error ?? classifyMessage(message);
  const free = judgeAttempt(attempt).charge === "none";
  return {
    ...base,
    message: `${attempt.offering}: ${base.message}`,
    retryable: free && base.retryable,
    hint: free ? base.hint : stopped,
    exit_code: child.exitCode || 1,
  };
}

/** Handle `--route`; false when it was not asked for or an explicit choice wins. */
export async function runRouted(
  task: string,
  words: string[],
  opts: GenerateOpts,
  root: Command,
): Promise<boolean> {
  if (opts.route === undefined) {
    for (const [flag, value] of [
      ["--route-providers", opts.routeProviders],
      ["--route-region", opts.routeRegion],
      ["--route-fallback", opts.routeFallback],
      ["--route-attempts", opts.routeAttempts],
    ] as const) {
      if (value !== undefined) throw new ConfigError(`${flag} needs --route <policy>`);
    }
    return false;
  }
  const policy = parsePolicy(opts.route);
  const reason = explicitChoice(opts);
  if (reason) {
    run.routing = { applied: false, reason };
    createLogger({ verbose: false, stderr: true }).info(`--route not applied: ${reason}`);
    return false;
  }
  const free = Boolean(opts.dryRun || opts.estimate);
  if (opts.routeFallback && !free) assertFallbackAllowed(opts);
  else if (opts.routeAttempts !== undefined && !opts.routeFallback) {
    throw new ConfigError("--route-attempts needs --route-fallback");
  }
  const request = routeRequest(task, words, opts);
  const prices = await atlasPrices(task, Boolean(opts.dryRun));
  const built = planRoutes({
    request,
    policy,
    approved: parseProviders(opts.routeProviders ?? process.env[ROUTE_PROVIDERS_ENV]),
    ready: groupReady,
    ...(opts.maxCost !== undefined ? { max_cost_usd: parseMaxCost(opts.maxCost) } : {}),
    cost_policy: parseCostPolicy(opts.costPolicy),
    evidence: localEvidence(),
    priceDefaults: (r) => (r.provider === "atlas" && prices ? prices : {}),
  });
  run.routing = { applied: true, plan: built.plan };
  const selected = built.plan.candidates.find((c) => c.offering === built.plan.selected);
  const body = selected && built.bodies.get(selected.offering);
  if (!selected || !body) throw noRouteError(built.plan);

  const names = selected.command.split(" ");
  const target = findCommand(root, names);
  const args = [...routeArgs(selected, body, opts, target), ...forwarded(opts, target)];
  run.route = {
    via: "generate",
    task,
    provider: selected.provider,
    model: selected.model,
    command: selected.command,
    args,
  };
  const writesOutput = target.options.some((o) => o.long === "--output");
  const copy = opts.output !== undefined && !writesOutput;

  if (!opts.routeFallback || free) {
    if (!opts.json) {
      createLogger({ verbose: false, stderr: true }).info(
        `Route ${selected.offering} (${selected.reasons[0]})`,
      );
    }
    await target.parseAsync(args, { from: "user" });
    if (copy && !free && !opts.async) copyOutput(task as "video" | "3d", opts.output as string);
    return true;
  }

  const result = await runWithFallback(built, opts, root);
  const last = result.attempts[result.attempts.length - 1];
  run.routing.outcome = routingOutcome(built.plan, result.attempts, {
    fallback: true,
    max_attempts: attemptLimit(opts),
    stopped: result.stopped,
  });
  const envelope = result.last?.envelope;
  run.delegated = {
    next: (envelope?.next ?? []).filter((c) => !c.startsWith("multix rerun ")),
    ...(envelope?.cost ? { cost: envelope.cost } : {}),
  };
  if (!last || !result.last) throw new ConfigError(result.stopped);
  const ran = built.plan.candidates.find((c) => c.offering === last.offering) ?? selected;
  const ranTarget = findCommand(root, ran.command.split(" "));
  run.route = {
    ...run.route,
    provider: ran.provider,
    model: ran.model,
    command: ran.command,
    args: routeArgs(ran, built.bodies.get(ran.offering) as RouteBody, opts, ranTarget),
  };
  run.group = ran.provider;
  run.requestModel = ran.model;
  run.ids.push(...(envelope?.provider_ids ?? []));
  for (const o of envelope?.outputs ?? []) if (fs.existsSync(o.path)) run.written.add(o.path);
  if (last.state !== "succeeded") {
    throw new ClassifiedError(failureOf(last, result.last, result.stopped));
  }
  if (envelope?.data !== undefined) run.data = envelope.data;
  if (opts.output && !ranTarget.options.some((o) => o.long === "--output")) {
    copyOutput(task as "video" | "3d", opts.output);
  }
  if (!opts.json) {
    for (const o of envelope?.outputs ?? []) console.log(`Saved: ${o.path}`);
  }
  return true;
}
