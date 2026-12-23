/**
 * `multix library versions|lineage|uses|compare|provenance|rerun`: how files
 * were made, what they were used for, and making one again. A rerun runs on
 * the server with the keys saved there, never on this machine.
 */

import type { Command } from "commander";
import { ProviderError, ValidationError } from "../../core/errors.js";
import type {
  LibraryRun,
  RerunRequest,
  RunFile,
  ServerJob,
} from "../../media-library/remote-lineage.js";
import { type ServerOptions, URL_OPTION, connect, print } from "./library-client.js";

const VERSION_OPTION = [
  "--file-version <n>",
  "This version of the file instead of the current one",
] as const;

const usd = (value: number | null): string => (value === null ? "cost unknown" : `$${value}`);
const minute = (time: string | null): string => (time ?? "").slice(0, 16).replace("T", " ");
const fileName = (file: RunFile | null): string | undefined =>
  file ? `${file.name} (${file.ref})` : undefined;

const runLine = (run: LibraryRun): string =>
  [run.id, minute(run.created_at), run.command, run.model, run.status, usd(run.cost_usd)]
    .filter(Boolean)
    .join("  ");

function runLines(run: LibraryRun): string[] {
  const settings = { ...run.applied, ...run.options };
  return [
    runLine(run),
    ...(run.parameters_known
      ? Object.entries(settings).map(([name, value]) => `  ${name}: ${value}`)
      : ["  What it was asked for is not known."]),
    ...(run.redacted.length ? [`  Not kept in full: ${run.redacted.join(", ")}`] : []),
    ...(run.receipt_ids.length ? [`  Provider ids: ${run.receipt_ids.join(", ")}`] : []),
    ...run.inputs.map(
      ({ input, file, source, url }) =>
        `  in   ${input}: ${fileName(file) ?? source?.name ?? url ?? "not in the library any more"}`,
    ),
    ...run.outputs.map(({ name, file }) => `  out  ${fileName(file) ?? name}`),
    ...(run.reused_from ? [`  Answered with the result of ${run.reused_from}`] : []),
    ...(run.rerun_of ? [`  Made again from ${run.rerun_of}`] : []),
  ];
}

async function versions(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").lineage.versions(id);
  print(
    answer,
    answer.versions.map((asset) => {
      const { command, model } = asset.origin as Record<string, string | null>;
      const now = asset.version === answer.current_version ? "  (current)" : "";
      const made = [command, model].filter(Boolean).join("  ");
      return `${asset.version}  ${minute(asset.created_at)}  ${made || asset.source}${now}`;
    }),
  );
}

async function lineage(
  id: string,
  opts: ServerOptions & { fileVersion?: string; depth?: string },
): Promise<void> {
  const { fileVersion: version, depth } = opts;
  const answer = await connect(opts, "library:read").lineage.graph(id, { version, depth });
  const made = answer.runs.filter((run) => run.distance < 0);
  const used = answer.runs.filter((run) => run.distance > 0);
  print(answer, [
    `${answer.file.name}, version ${answer.file.version}`,
    ...(made.length ? ["Made by:", ...made.reverse().flatMap(runLines)] : ["No run is known."]),
    ...(used.length ? ["Used in:", ...used.flatMap(runLines)] : []),
    ...(answer.truncated ? ["There is more: raise --depth or start from another file."] : []),
  ]);
}

async function uses(
  id: string,
  opts: ServerOptions & { fileVersion?: string; limit?: string },
): Promise<void> {
  const { fileVersion: version, limit } = opts;
  const answer = await connect(opts, "library:read").lineage.uses(id, { version, limit });
  print(answer, answer.runs.length ? answer.runs.map(runLine) : ["No run is known to read it."]);
}

async function compare(a: string, b: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").lineage.compare(a, b);
  const text = (value: unknown) => (value === null ? "-" : JSON.stringify(value));
  print(answer, [
    `a: ${answer.a.asset.name}, version ${answer.a.asset.version}`,
    `b: ${answer.b.asset.name}, version ${answer.b.asset.version}`,
    ...(answer.same_content ? ["Their content is the same."] : []),
    ...answer.differences.map(({ field, a, b }) => `${field}: ${text(a)} | ${text(b)}`),
  ]);
}

async function provenance(id: string, opts: ServerOptions): Promise<void> {
  const library = connect(opts, "library:read");
  let runId: string | null = id;
  if (/^(?:med_|multix:|@)/.test(id)) {
    const { origin } = (await library.asset(id)) as { origin?: { run_id?: string | null } };
    runId = origin?.run_id ?? null;
    if (!runId) throw new ValidationError("Nothing is known about how this file was made");
  }
  const run = await library.lineage.run(runId);
  print(run, runLines(run));
}

interface RerunOptions extends ServerOptions {
  fileVersion?: string;
  set?: string[];
  unset?: string[];
  input?: string[];
  arg?: string[];
  maxCost?: string;
  costPolicy?: string;
  label?: string;
  reuse?: boolean;
  idempotencyKey?: string;
  preview?: boolean;
  wait?: boolean;
  waitTimeout: string;
}

function pairs(values: string[] | undefined, flag: string): [string, string][] {
  return (values ?? []).map((pair) => {
    const at = pair.indexOf("=");
    if (at < 1) throw new ValidationError(`${flag} takes name=value, not "${pair}"`);
    return [pair.slice(0, at).replace(/^--/, ""), pair.slice(at + 1)];
  });
}

/** Values of the same name in order: a name given twice is a list. */
function grouped(list: [string, string][]): Record<string, string | string[]> {
  const values: Record<string, string | string[]> = {};
  for (const [name, value] of list) {
    const known = values[name];
    values[name] = known === undefined ? value : [known, value].flat();
  }
  return values;
}

function numberOf(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (value.trim() !== "" && Number.isFinite(number) && number >= 0) return number;
  throw new ValidationError(`${flag} must be a number, at least 0`);
}

function rerunRequest(opts: RerunOptions): RerunRequest {
  const options: RerunRequest["options"] = grouped(pairs(opts.set, "--set"));
  for (const [name, value] of Object.entries(options)) {
    if (value === "true" || value === "false") options[name] = value === "true";
  }
  for (const name of opts.unset ?? []) options[name.replace(/^--/, "")] = null;
  const inputs = grouped(pairs(opts.input, "--input"));
  return {
    version: numberOf(opts.fileVersion, "--file-version"),
    args: opts.arg,
    options: Object.keys(options).length ? options : undefined,
    inputs: Object.keys(inputs).length ? inputs : undefined,
    max_cost_usd: numberOf(opts.maxCost, "--max-cost"),
    cost_policy: opts.costPolicy,
    project: opts.label,
    reuse: opts.reuse,
    idempotency_key: opts.idempotencyKey,
  };
}

const jobLines = (job: ServerJob): string[] => [
  job.reuse?.hit
    ? `Nothing new was made: this is the result of ${job.reuse.from_run_id}.`
    : `Job ${job.job_id}: ${job.status}`,
  ...(job.outputs ?? []).map((output) => `${output.name}  ${output.url}`),
];

async function rerun(id: string, opts: RerunOptions): Promise<void> {
  const request = rerunRequest(opts);
  const waitSeconds = numberOf(opts.waitTimeout, "--wait-timeout") as number;
  const { lineage: remote } = connect(opts, opts.preview ? "library:read" : "library:write");
  if (opts.preview) {
    const answer = await remote.rerunPreview(id, request);
    const price = answer.estimate as { expected_usd?: number | null } | null;
    print(answer, [
      `${answer.file.name}, version ${answer.file.version}`,
      ...(answer.request ? [JSON.stringify(answer.request, null, 2)] : []),
      ...(price ? [`Price: ${usd(price.expected_usd ?? null)}`] : []),
      ...answer.problems.map(
        (p) => `${p.blocking ? "Needed" : "Note"}: ${p.field ? `${p.field}: ` : ""}${p.message}`,
      ),
      answer.ready ? "Ready. Nothing was started." : "Not ready. Nothing was started.",
    ]);
    return;
  }
  const started = await remote.rerun(id, request);
  const job = opts.wait === false ? started : await remote.jobEnd(started, waitSeconds * 1000);
  if (!["succeeded", "starting", "running"].includes(job.status)) {
    throw new ProviderError(
      `Job ${job.job_id} ${job.status}${job.error ? `: ${job.error}` : ""}`,
      "multix",
    );
  }
  print(job, jobLines(job));
}

const collect = (value: string, all: string[] = []): string[] => [...all, value];

export function registerLineageCommands(library: Command): void {
  library
    .command("versions <id>")
    .description("List the versions of a file, newest first")
    .option(...URL_OPTION)
    .action(versions);
  library
    .command("lineage <id>")
    .description("Show the runs a file was made by and used in, with their inputs and settings")
    .option(...URL_OPTION)
    .option(...VERSION_OPTION)
    .option("--depth <n>", "Runs to follow in each direction, 1-10 (default 5)")
    .action(lineage);
  library
    .command("uses <id>")
    .description("List the runs that read a file")
    .option(...URL_OPTION)
    .option("--file-version <n>", "Only runs that read this version")
    .option("--limit <n>", "Runs to show, 1-100 (default 50)")
    .action(uses);
  library
    .command("compare <a> <b>")
    .description("Show what differs between two files or versions and how they were made")
    .option(...URL_OPTION)
    .action(compare);
  library
    .command("provenance <id>")
    .description("Show the prompt, settings, inputs and cost of a run, by run id or by its file")
    .option(...URL_OPTION)
    .action(provenance);
  library
    .command("rerun <id>")
    .description(
      "Make a file again on the server, as a new version of it: a new paid run with your changes",
    )
    .option(...URL_OPTION)
    .option("--file-version <n>", "Repeat the run of this version")
    .option("--preview", "Only show the request, its price and what is missing")
    .option("--set <name=value>", "Change an option, e.g. seed=8 (repeatable)", collect)
    .option("--unset <name>", "Leave an option out (repeatable)", collect)
    .option(
      "--input <name=file>",
      "Use another file: a library reference or https URL (repeatable)",
      collect,
    )
    .option("--arg <value>", "Replace the positionals, in order (repeatable)", collect)
    .option("--max-cost <usd>", "Refuse to start unless the cost is at most this many USD")
    .option("--cost-policy <policy>", "With --max-cost: strict or estimate")
    .option("--label <project>", "Project label for usage reports and budgets")
    .option("--reuse", "Hand out an equal earlier result instead of paying for a new one")
    .option("--idempotency-key <key>", "Repeating the command with this key starts no second run")
    .option("--no-wait", "Return once the job is started")
    .option("--wait-timeout <seconds>", "How long to wait for the job", "900")
    .action(rerun);
}
