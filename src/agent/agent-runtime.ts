/**
 * Agent runtime for the CLI process. Installed once by cli.ts, it gives every
 * command, without per-command code:
 * - `--json` (or MULTIX_OUTPUT=json): one `multix.result/v1` envelope on stdout,
 *   human output captured instead of printed;
 * - `--dry-run`: local validation runs, then the first network request is
 *   reported instead of sent (local `media` commands stop before running);
 * - classified errors with hint and next steps, and exit codes by class;
 * - `--estimate` (price the run, send nothing) and `--max-cost` / `--cost-policy`
 *   (refuse before sending when the cost cannot be kept under the limit);
 * - a history entry with outputs, usage (tokens, cost, credits, timings) and
 *   a reconciled cost receipt.
 * Commands that call process.exit() directly are covered by wrapping it.
 */

import fs from "node:fs";
import type { Command } from "commander";
import {
  type ErrorCode,
  type ErrorInfo,
  classifyError,
  classifyMessage,
  classifySignalExit,
} from "../core/error-classify.js";
import { ProviderJobFailedError } from "../core/errors.js";
import { setExternalRunGuard } from "../core/external-run-guard.js";
import { redactUrlsInText } from "../core/redact.js";
import { acceptKeyStandIns, missingKeys } from "../core/required-key.js";
import { costReceiptFor, formatEstimate, formatReceipt, preflightCost } from "./cost-preflight.js";
import {
  type DryRunRequest,
  installFetchTelemetry,
  recordUnfinishedCalls,
  settleTelemetry,
  shortenText,
} from "./fetch-telemetry.js";
import { appendHistory, historyEnabled, newHistoryId, redactArgv } from "./history-store.js";
import { resolveMediaReferences } from "./media-references.js";
import { type OutputFile, type OutputWarning, inspectOutput } from "./output-file-inspect.js";
import { installOutputFileTracker, producedFiles } from "./output-file-tracker.js";
import {
  ENVELOPE_SCHEMA,
  type ResultEnvelope,
  type ResultWarning,
  nextForError,
  stdoutPayload,
  stripAnsi,
  suggestedCommands,
} from "./result-envelope.js";
import { httpPhases, jobIdentity, run, summarizeUsage } from "./run-state.js";

/**
 * Top-level groups that are agent tooling or setup: never recorded in history,
 * never a provider, and offered no global dry run or cost flags. Add a new local
 * group here, not to the lists derived from it.
 */
const TOOLING_GROUPS = [
  "history",
  "models",
  "guide",
  "skills",
  "rerun",
  "check",
  "update",
  "catalog",
  "presets",
  "library",
  "workflow",
];
/** `prompt` commands that only read or write the local prompt library. */
const LOCAL_PROMPT = /^prompt (list|search|show|save|edit|rm|render)$/;
/** Commands that are themselves agent tooling or setup: not recorded in history. */
const UNRECORDED = new RegExp(`^(${TOOLING_GROUPS.join("|")})\\b|${LOCAL_PROMPT.source}`);
/**
 * Read-only lookups whose response carries prices or balances that are not
 * this run's spend (another run's generation, a quote, an account balance):
 * counting them here would bill them in history.
 */
const SPEND_LOOKUPS =
  /^(openrouter generation|sume estimate|topview credit|video (rank|salvage|qa-history|qa-save))\b/;
/** Groups that run locally (ffmpeg/ImageMagick): dry run stops before the action. */
const LOCAL_GROUPS = new Set(["media"]);
/**
 * Façade commands that run one provider command for the request in the same
 * process (`generate`): that command's own pre-action prices and guards the
 * run, so the façade skips both and the run finalizes once, after it.
 */
const FACADE_COMMANDS = new Set(["generate"]);
/** Exit statuses of a run stopped by SIGHUP, SIGINT or SIGTERM (128 + the signal number). */
const SIGNAL_EXITS = new Set([129, 130, 143]);

let version = "0.0.0";
/** Top-level command names, so printed prose is not mistaken for a command. */
let knownGroups = new Set<string>();
const realExit = process.exit.bind(process);
const realStdoutWrite = process.stdout.write.bind(process.stdout);
const realStderrWrite = process.stderr.write.bind(process.stderr);
/** Commands whose own --dry-run predates the global one (keep their meaning). */
const ownDryRun = new WeakSet<Command>();

function flagInArgv(argv: string[], flag: string): boolean {
  const end = argv.indexOf("--");
  return (end === -1 ? argv : argv.slice(0, end)).includes(flag);
}

function commandPath(cmd: Command): string[] {
  const names: string[] = [];
  for (let c: Command | null = cmd; c?.parent; c = c.parent) names.unshift(c.name());
  return names;
}

/** Top-level groups that call a provider (the rest are local or agent tooling). */
const NON_PROVIDER_GROUPS = new Set([...TOOLING_GROUPS, "media", "help"]);

/**
 * Best-effort command path from argv, for errors commander raises before any
 * action hook runs (unknown option, missing argument): walks subcommand names.
 */
function commandFromArgv(program: Command, argv: string[]): string[] {
  const names: string[] = [];
  let cmd: Command = program;
  for (const arg of argv) {
    if (arg.startsWith("-")) break;
    const sub = cmd.commands.find((c) => c.name() === arg || c.aliases().includes(arg));
    if (!sub) break;
    names.push(sub.name());
    cmd = sub;
  }
  return names;
}

function setCommand(names: string[]): void {
  run.command = names.join(" ");
  // These commands send footage to Gemini. The others only read or save existing analyses.
  const group =
    names[0] === "video"
      ? ["analyze", "judge", "defects"].includes(names[1] ?? "")
        ? "gemini"
        : ""
      : names[0] === "prompt"
        ? names[1] === "extract" || names[1] === "verify"
          ? "gemini"
          : ""
        : names[0];
  run.group = group && !NON_PROVIDER_GROUPS.has(group) ? group : "";
}

/** Groups where a dry run means nothing (no provider request, or their own flag, as `update` has). */
const NO_DRY_RUN_GROUPS = new Set(TOOLING_GROUPS);

/**
 * Add --json to every command, and --dry-run plus the cost flags to every
 * command that can send a provider request.
 */
function addGlobalFlags(cmd: Command, group = ""): void {
  const has = (flag: string) => cmd.options.some((o) => o.long === flag);
  if (!has("--json")) cmd.option("--json", "Print one multix.result/v1 JSON envelope on stdout");
  const sendsRequests =
    Boolean(group) &&
    !NO_DRY_RUN_GROUPS.has(group) &&
    !LOCAL_PROMPT.test(commandPath(cmd).join(" "));
  if (has("--dry-run")) ownDryRun.add(cmd);
  else if (sendsRequests) {
    cmd.option("--dry-run", "Validate and show the first provider request without sending it");
  }
  const billable = sendsRequests && !LOCAL_GROUPS.has(group) && !NON_PROVIDER_GROUPS.has(group);
  if (billable && cmd.commands.length === 0) {
    if (!has("--estimate")) {
      cmd.option("--estimate", "Price the run (range, units, rate source) without sending it");
    }
    if (!has("--max-cost")) {
      cmd.option("--max-cost <usd>", "Refuse to send unless the cost is at most this many USD");
    }
    if (!has("--cost-policy")) {
      cmd.option(
        "--cost-policy <policy>",
        "With --max-cost: strict (proven ceiling only) or estimate (accept the estimated high end)",
      );
    }
  }
  for (const sub of cmd.commands) addGlobalFlags(sub, group || sub.name());
}

function isDirectory(file: string): boolean {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
}

/** Quote one argument for a POSIX shell when it needs it. */
export function shellQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;
}

/** argv without --max-cost / --cost-policy and their values. */
function withoutCostLimit(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--max-cost" || arg === "--cost-policy") i++;
    else if (!arg.startsWith("--max-cost=") && !arg.startsWith("--cost-policy=")) out.push(arg);
  }
  return out;
}

/** argv with each option replaced by its new value, or dropped when the value is null. */
export function withOptions(argv: string[], options: Record<string, string | null>): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const name = arg.split("=")[0] ?? "";
    if (!Object.hasOwn(options, name)) out.push(arg);
    else if (!arg.includes("=")) i++;
  }
  for (const [name, value] of Object.entries(options)) if (value !== null) out.push(name, value);
  return out;
}

function captureStreams(): void {
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (run.json) {
      run.stdout.push(
        typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString(),
      );
      const cb = rest.find((r) => typeof r === "function") as (() => void) | undefined;
      cb?.();
      return true;
    }
    // biome-ignore lint/suspicious/noExplicitAny: pass-through of the original signature
    return (realStdoutWrite as any)(chunk, ...rest);
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString();
    run.stderr.push(text);
    if (run.stderr.length > 400) run.stderr.splice(0, run.stderr.length - 400);
    for (const line of stripAnsi(text).split("\n")) {
      const m = line.match(/^\s*(?:✗|Error:|error:)\s*(.+)$/);
      if (m?.[1]) run.lastErrorLine = m[1].trim();
    }
    if (run.json && !run.verbose) {
      const cb = rest.find((r) => typeof r === "function") as (() => void) | undefined;
      cb?.();
      return true;
    }
    // biome-ignore lint/suspicious/noExplicitAny: pass-through of the original signature
    return (realStderrWrite as any)(chunk, ...rest);
  }) as typeof process.stderr.write;
}

/** Blocking write to fd 1 that survives EAGAIN and a closed pipe (EPIPE is ignored). */
export function writeOut(text: string): void {
  const buf = Buffer.from(text);
  let offset = 0;
  while (offset < buf.length) {
    try {
      offset += fs.writeSync(1, buf, offset);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") return;
    }
  }
}

function logWarnings(): Array<{ code: "LOG_WARNING"; message: string }> {
  const out: Array<{ code: "LOG_WARNING"; message: string }> = [];
  for (const line of stripAnsi(run.stderr.join("")).split("\n")) {
    const m = line.match(/^\s*⚠\s*(.+)$/);
    if (m?.[1] && out.length < 5) out.push({ code: "LOG_WARNING", message: m[1].trim() });
  }
  return out;
}

interface FinalizeInput {
  exitCode: number;
  error?: unknown;
  dryRunRequest?: DryRunRequest;
  dryRunLocal?: boolean;
  /** `--estimate`: priced before the action, nothing sent. */
  estimateOnly?: boolean;
}

/**
 * Failures that leave an accepted job to be fetched by its resume command: the run,
 * the network or the key failed, not the job. A rejection (bad input, blocked
 * content, a failed job) ends the job too, so its own advice stands.
 */
const RESUMABLE_FAILURES = new Set<ErrorCode>([
  "RATE_LIMITED",
  "PROVIDER_UNAVAILABLE",
  "NETWORK_ERROR",
  "TIMEOUT",
  "UNKNOWN_REMOTE_STATE",
  "MISSING_KEY",
  "INVALID_KEY",
  "UNKNOWN",
]);

const KEY_FAILURES = new Set<ErrorCode>(["MISSING_KEY", "INVALID_KEY"]);

/** True when the provider itself ended the job (failed, canceled or paused it), not the run. */
function jobEndedByProvider(info: ErrorInfo, error: unknown): boolean {
  if (!RESUMABLE_FAILURES.has(info.code)) return true;
  for (let e = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    if (e instanceof ProviderJobFailedError) return true;
  }
  return false;
}

/** Build the envelope, record history, print it (JSON) or the hint (text). Returns the exit code. */
/** `<id>#<attempt>` from the routed run that started this process. */
function routedRun(value: string | undefined): { routed?: { id: string; attempt: number } } {
  const match = /^(r_[a-z0-9]{6,40})#([1-9])$/.exec(value ?? "");
  return match?.[1] ? { routed: { id: match[1], attempt: Number(match[2]) } } : {};
}

export function finalizeRun(input: FinalizeInput): number {
  if (run.finalized) return input.exitCode;
  run.finalized = true;
  recordUnfinishedCalls();
  const dryRun = Boolean(input.dryRunRequest || input.dryRunLocal);
  const estimateOnly = Boolean(input.estimateOnly);
  const notSent = dryRun || estimateOnly;
  const failed = !notSent && (input.exitCode !== 0 || input.error !== undefined);
  let info: ErrorInfo | undefined;
  if (failed) {
    info =
      input.error !== undefined
        ? classifyError(input.error)
        : (classifySignalExit(
            input.exitCode,
            run.requestsStarted > 0 || run.externalRuns.length > 0,
          ) ?? classifyMessage(run.lastErrorLine ?? `Command exited with code ${input.exitCode}`));
  }
  const signalExit = input.error === undefined && SIGNAL_EXITS.has(input.exitCode);
  // A job the provider accepted keeps running (or has finished) and is billed,
  // whether the run stopped on a signal or failed after the submit (a 429 on the
  // result fetch, a timeout): resume it, never rerun. Not when the provider
  // ended the job itself (failed, canceled, paused): resuming cannot help there.
  const inFlight =
    info && run.inFlight && (signalExit || !jobEndedByProvider(info, input.error))
      ? run.inFlight
      : undefined;
  if (info && inFlight) {
    const wait = KEY_FAILURES.has(info.code)
      ? "fix the key, then "
      : !signalExit && info.retry_after_s !== undefined
        ? `wait ${info.retry_after_s}s, then `
        : "";
    const keyHint = KEY_FAILURES.has(info.code) ? ` ${info.hint}` : "";
    info = {
      ...info,
      retryable: false,
      hint: signalExit
        ? `Job ${inFlight.id} was submitted before the run stopped; it runs on (or has finished) and is billed. Do not rerun; resume it with the next command.`
        : `Job ${inFlight.id} was accepted before the run failed; it runs on (or has finished) and is billed. Do not rerun; ${wait}resume it with the next command.${keyHint}`,
    };
  } else if (info && run.interrupted && signalExit) {
    info = { ...info, ...run.interrupted };
  }
  // Exit classes (2-6) are part of agent mode; plain runs keep the historical exit 1.
  // An unclassified failure keeps the command's own status in both modes.
  const jsonExitCode = info?.code === "UNKNOWN" ? input.exitCode || 1 : (info?.exit_code ?? 1);
  const exitCode = !failed ? 0 : run.json ? jsonExitCode : input.exitCode || 1;

  // Keys a dry run went on without: reported, since the real run stops at the first one.
  const keysNotSet = missingKeys();
  const keyWarnings: ResultWarning[] = keysNotSet.map((name) => ({
    code: "MISSING_KEY",
    message: `${name} is not set; the real run needs it`,
  }));
  const warnings: OutputWarning[] = [];
  const output = typeof run.options.output === "string" ? run.options.output : undefined;
  const extra = output ? [output] : [];
  // --output names a file or, for commands that save several, a directory;
  // files saved into that directory are asked for even when it is in the temp dir.
  const outputDirs = [
    run.options.outputDir,
    run.options.outDir,
    output && isDirectory(output) ? output : undefined,
  ].filter((dir): dir is string => typeof dir === "string");
  const outputs: OutputFile[] = notSent
    ? []
    : producedFiles(extra, outputDirs).flatMap((file) => {
        try {
          return [inspectOutput(file, warnings)];
        } catch {
          return [];
        }
      });

  // Help output and --version never reach an action; parse errors are kept (they measure misuse).
  const recorded =
    !run.delegated &&
    Boolean(run.command) &&
    !UNRECORDED.test(run.command) &&
    // Local-only sheets must never enter the output ledger used by library sync.
    !["media sheet", "media blind", "media reveal"].includes(run.command) &&
    (run.actionStarted || failed);
  const historyId = recorded ? newHistoryId(run.startedAt) : undefined;
  const optionModel =
    typeof run.options.model === "string" ? run.options.model : run.positionalModel;
  const model = run.requestModel ?? optionModel;
  const spendLookup = SPEND_LOOKUPS.test(run.command);
  // A spend lookup reads another run's generation: its model and id are not this run's.
  const generation = notSent || spendLookup ? undefined : run.generation;
  // Requested and served model of the same (generation) request; never a guess.
  const modelRequested = generation?.requested ?? model;
  const modelResolved = generation?.served ?? null;
  const job = notSent || spendLookup ? undefined : jobIdentity();
  const usage = spendLookup ? undefined : summarizeUsage();
  const httpErrors = run.calls.filter((c) => c.status === 0 || c.status >= 400).length;
  const http = run.calls.length
    ? {
        requests: run.calls.length,
        errors: httpErrors,
        ms: run.calls.reduce((s, c) => s + c.ms, 0),
      }
    : undefined;
  const phases = httpPhases();
  const duration = Date.now() - run.startedAt;
  const cost = run.delegated
    ? run.delegated.cost
    : costReceiptFor({ failed, notSent, historyId, model, usage });

  // Files saved before a later request failed are kept: ask only for the rest, never a full
  // rerun. A temporary failure gets that run first; any other is fixed first (key, quota, input).
  const partial = info && !inFlight && outputs.length ? run.partial : undefined;
  const rest = partial
    ? `multix ${redactArgv(withOptions(run.argv, partial.options)).map(shellQuote).join(" ")}`
    : undefined;
  if (info && partial) {
    info = {
      ...info,
      hint: info.retryable
        ? `Files saved before the failure are listed in outputs; keep them and request only the rest with the next command. ${info.hint}`
        : `Files saved before the failure are listed in outputs; keep them. ${info.hint} Then request only the rest with the last command in next.`,
    };
  }
  // With a job in flight, a rerun would submit (and bill) it a second time.
  const next = [
    ...(run.delegated?.next ?? []),
    ...(inFlight ? [inFlight.resume] : []),
    ...(rest && info?.retryable ? [rest] : []),
    ...(info
      ? nextForError(info, run.command, run.group, historyId).filter(
          (cmd) => !partial || !cmd.startsWith("multix rerun "),
        )
      : []),
    ...suggestedCommands([...run.stdout, ...run.stderr], run.command, knownGroups),
    ...(rest && !info?.retryable ? [rest] : []),
  ].filter((cmd) => !(inFlight || run.delegated) || !cmd.startsWith("multix rerun "));
  const overLimit = info?.code === "BUDGET_EXCEEDED" || info?.code === "BUDGET_UNPROVEN";
  // A budget on a multix server is not this command's --max-cost, so --estimate cannot help.
  if (overLimit && !info?.remote_code) {
    next.unshift(
      `multix ${redactArgv(withoutCostLimit(run.argv)).map(shellQuote).join(" ")} --estimate`,
    );
  }
  if (notSent) {
    const flag = estimateOnly ? "--estimate" : "--dry-run";
    const args = redactArgv(run.argv.filter((a) => a !== flag));
    next.unshift(`multix ${args.map(shellQuote).join(" ")}`);
    if (keysNotSet.length > 0) next.unshift("multix check");
  }

  if (recorded && historyId) {
    run.outputsRecorded = outputs.length > 0 && historyEnabled();
    if (run.outputsRecorded) run.recordedId = historyId;
    appendHistory({
      v: 1,
      id: historyId,
      ts: new Date(run.startedAt).toISOString(),
      duration_ms: duration,
      cwd: process.cwd(),
      version,
      command: run.command,
      provider: run.group,
      ...(model ? { model } : {}),
      ...(modelRequested || modelResolved
        ? { model_requested: modelRequested ?? null, model_resolved: modelResolved }
        : {}),
      ...(job ? { job } : {}),
      argv: redactArgv(run.argv),
      ...(run.positionalPrompt ? { positional_prompt: redactArgv([run.positionalPrompt])[0] } : {}),
      ok: !failed,
      exit_code: exitCode,
      ...(dryRun ? { dry_run: true } : {}),
      ...(estimateOnly ? { estimate_only: true } : {}),
      ...(info
        ? {
            error: {
              code: info.code,
              message: info.message.slice(0, 500),
              ...(info.http_status ? { http_status: info.http_status } : {}),
            },
          }
        : {}),
      ...(outputs.length
        ? {
            outputs: outputs.map((o) => ({
              path: o.path,
              bytes: o.bytes,
              mime: o.mime,
              ...(o.sha256 ? { sha256: o.sha256 } : {}),
              ...(o.duration_s !== undefined ? { duration_s: o.duration_s } : {}),
            })),
          }
        : {}),
      ...(usage ? { usage } : {}),
      ...(http ? { http: { ...http, ...(phases ? { phases } : {}) } } : {}),
      ...(run.scenes.size === 1 ? { scene: [...run.scenes][0] } : {}),
      ...(run.ids.length ? { provider_ids: run.ids } : {}),
      ...routedRun(process.env.MULTIX_ROUTE_RUN),
      ...(run.mediaInputs.length ? { media_inputs: run.mediaInputs } : {}),
      ...(cost ? { cost } : {}),
    });
  }

  if (run.json) {
    const allWarnings = [...keyWarnings, ...warnings, ...logWarnings()];
    const { exit_code: _drop, ...error } = info ?? ({} as ErrorInfo);
    const envelope: ResultEnvelope = {
      schema: ENVELOPE_SCHEMA,
      ok: !failed,
      command: run.command,
      ...(run.group ? { provider: run.group } : {}),
      ...(run.route ? { route: { ...run.route, args: redactArgv(run.route.args) } } : {}),
      ...(run.preset ? { preset: run.preset } : {}),
      ...(run.routing ? { routing: run.routing } : {}),
      ...(model ? { model } : {}),
      model_requested: modelRequested ?? null,
      model_resolved: modelResolved,
      ...(job ? { job } : {}),
      ...(dryRun ? { dry_run: true } : {}),
      ...(estimateOnly ? { estimate_only: true } : {}),
      duration_ms: duration,
      outputs,
      ...(run.mediaInputs.length ? { media_inputs: run.mediaInputs } : {}),
      ...(allWarnings.length ? { warnings: allWarnings } : {}),
      ...(run.data !== undefined ? { data: run.data } : stdoutPayload(run.stdout)),
      ...(info ? { error } : {}),
      exit_code: exitCode,
      ...(usage ? { usage } : {}),
      ...(http ? { http } : {}),
      ...(run.ids.length ? { provider_ids: run.ids } : {}),
      ...(run.estimate ? { estimate: run.estimate } : {}),
      ...(run.budget ? { budget: run.budget } : {}),
      ...(cost ? { cost } : {}),
      ...(input.dryRunRequest ? { request: input.dryRunRequest } : {}),
      ...(keysNotSet.length ? { missing_keys: keysNotSet } : {}),
      ...(historyId ? { history_id: historyId } : {}),
      next: [...new Set(next)],
      ...(failed
        ? {
            log: redactUrlsInText(stripAnsi(run.stderr.join("")))
              .split("\n")
              .map((l) => l.trimEnd())
              .filter(Boolean)
              .slice(-15),
          }
        : {}),
    };
    writeOut(`${JSON.stringify(envelope)}\n`);
  } else if (info) {
    const retry = info.retryable
      ? `, retryable${info.retry_after_s ? ` after ${info.retry_after_s}s` : ""}`
      : "";
    const lines = [
      `  code: ${info.code} (exit ${jsonExitCode} with --json${retry})`,
      `  hint: ${info.hint}`,
    ];
    if (input.error !== undefined && !run.lastErrorLine) lines.unshift(`Error: ${info.message}`);
    for (const cmd of [...new Set(next)].slice(0, 3)) lines.push(`  next: ${cmd}`);
    if (cost?.status === "uncertain") lines.push(`  cost: uncertain — ${cost.reason}`);
    realStderrWrite(`${lines.join("\n")}\n`);
  } else if (estimateOnly && run.estimate) {
    realStdoutWrite(formatEstimate(run.estimate, run.budget));
  } else if (dryRun) {
    const req = input.dryRunRequest;
    realStderrWrite(
      req
        ? `Dry run: would send ${req.method} ${req.url}${req.body ? `\n${JSON.stringify(req.body, null, 2)}` : ""}\n`
        : `Dry run: ${run.command} runs locally; options are valid.\n`,
    );
    for (const w of keyWarnings) realStderrWrite(`⚠ ${w.message}\n`);
  } else if (cost) {
    const line = formatReceipt(cost);
    if (line) realStderrWrite(line);
  }
  return exitCode;
}

/**
 * `afterOutputs` runs once a command that saved files is done and has printed
 * its result; it cannot change either.
 */
export function installAgentRuntime(
  program: Command,
  cliVersion: string,
  afterOutputs?: (
    warn: (message: string) => void,
    note: (message: string) => void,
  ) => Promise<void>,
): void {
  version = cliVersion;
  run.argv = process.argv.slice(2);
  run.json = flagInArgv(run.argv, "--json") || process.env.MULTIX_OUTPUT?.toLowerCase() === "json";
  run.verbose = flagInArgv(run.argv, "--verbose") || flagInArgv(run.argv, "-v");

  for (const cmd of program.commands) addGlobalFlags(cmd, cmd.name());
  knownGroups = new Set(program.commands.flatMap((c) => [c.name(), ...c.aliases()]));
  setCommand(commandFromArgv(program, run.argv));
  captureStreams();
  installOutputFileTracker();
  installFetchTelemetry((request) =>
    realExit(finalizeRun({ exitCode: 0, dryRunRequest: request })),
  );
  // Paid work outside fetch (the Codex image driver) stops here in a dry run.
  setExternalRunGuard(({ program: name, args }) => {
    if (!run.dryRun) {
      run.externalRuns.push(name);
      return;
    }
    // Shown only, never replayed: every URL query is redacted, as in request bodies.
    const body = args.map(shortenText);
    realExit(finalizeRun({ exitCode: 0, dryRunRequest: { method: "EXEC", url: name, body } }));
  });

  // Synchronous: a response the command read with json()/text() is already recorded
  // (fetch-telemetry records it as that read resolves), so its usage, model and job
  // are not lost; only a body the command never read can still be in flight here.
  process.exit = ((code?: number | string | null) => {
    const numeric = typeof code === "number" ? code : Number(code ?? process.exitCode ?? 0) || 0;
    return realExit(finalizeRun({ exitCode: numeric }));
  }) as typeof process.exit;

  // A façade's provider command runs nested inside it; only the outermost action finalizes.
  let depth = 0;
  program.hook("preAction", async (_root, action) => {
    depth++;
    const names = commandPath(action);
    setCommand(names);
    run.actionStarted = true;
    if (FACADE_COMMANDS.has(names.join(" "))) {
      run.options = action.opts();
      return;
    }
    run.options = action.opts();
    run.positionalModel = positionalModel(action);
    run.positionalPrompt = positionalPrompt(action);
    run.dryRun = Boolean(run.options.dryRun) && !ownDryRun.has(action);
    if (run.dryRun && LOCAL_GROUPS.has(names[0] ?? "")) {
      realExit(finalizeRun({ exitCode: 0, dryRunLocal: true }));
    }
    if (!TOOLING_GROUPS.includes(names[0] ?? "")) {
      await resolveMediaReferences(action, names.join(" "));
      run.options = action.opts();
    }
    // Throws BudgetError (classified, nothing sent) when --max-cost refuses. The limits of
    // `library rerun` and `workflow` are for a run on the server, which prices it.
    const remote = names[0] === "library" || names[0] === "workflow";
    if (!remote && (await preflightCost(action.processedArgs))) {
      realExit(finalizeRun({ exitCode: 0, estimateOnly: true }));
    }
    // After the cost preflight, which prices by what the environment really holds.
    acceptKeyStandIns(run.dryRun);
  });
  program.hook("postAction", async () => {
    depth--;
    if (depth > 0) return;
    await settleTelemetry();
    const code = typeof process.exitCode === "number" ? process.exitCode : 0;
    process.exitCode = finalizeRun({ exitCode: code });
    if (run.outputsRecorded) {
      await afterOutputs?.(
        (message) => void realStderrWrite(`⚠ ${message}\n`),
        (message) => void realStderrWrite(`${message}\n`),
      );
    }
  });
}

/** The value of an action's `<model>` argument, when it has one. */
function positionalModel(action: Command): string | undefined {
  const at = action.registeredArguments.findIndex((a) => a.name() === "model");
  const value = at >= 0 ? action.processedArgs[at] : undefined;
  return typeof value === "string" && value.length > 0 && value.length <= 200 ? value : undefined;
}

/** The value of an action's `<prompt>` argument, when it has one. */
function positionalPrompt(action: Command): string | undefined {
  const at = action.registeredArguments.findIndex((a) => a.name() === "prompt");
  const value = at >= 0 ? action.processedArgs[at] : undefined;
  const text = Array.isArray(value) ? value.join(" ") : value;
  return typeof text === "string" && text.trim() ? text : undefined;
}

/** Top-level error handler: classify, print, exit. */
export function exitWithError(error: unknown): never {
  return realExit(finalizeRun({ exitCode: 1, error }));
}
