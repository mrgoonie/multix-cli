/** `multix library costs|unused|alerts|storage-rate`: what files cost and take up, from the server's usage records. */

import type { Command } from "commander";
import { ValidationError } from "../../core/errors.js";
import type {
  Cost,
  CostAlert,
  CostAlertFields,
  FileCosts,
} from "../../media-library/remote-costs.js";
import { type ServerOptions, URL_OPTION, connect, print } from "./library-client.js";

/** Cents are too coarse for many runs; no more digits than there are. */
const usd = (value: number): string =>
  `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(2)} GB`;
const monthly = (value: number | null): string =>
  value === null ? "price not known" : `about ${usd(value)} a month`;

function money(cost: Cost): string {
  const missing = cost.unknown_runs + cost.pending_runs;
  if (cost.status === "none") return "no runs";
  if (cost.known_usd === null) return `not known (${missing} run(s))`;
  return [
    cost.estimated_usd > 0 ? `about ${usd(cost.known_usd)}` : usd(cost.known_usd),
    ...(missing ? [`+ ${missing} run(s) of unknown cost`] : []),
  ].join(" ");
}

interface CostOptions extends ServerOptions {
  by?: string;
  from?: string;
  to?: string;
  project?: string;
  limit?: string;
  fileVersion?: string;
}

function fileLines(c: FileCosts): string[] {
  return [
    `${c.name}, version ${c.version}: ${money(c.total)} to make`,
    c.run
      ? `  its part of run ${c.run.id} (${c.run.files} file(s)): ${money(c.own)}`
      : "  nobody recorded how it was made",
    ...(c.sources.files ? [`  ${c.sources.files} source file(s): ${money(c.sources)}`] : []),
    ...(c.enrichment.runs ? [`  describing it afterwards: ${money(c.enrichment)}`] : []),
    ...(c.runs_without_receipt
      ? [`  ${c.runs_without_receipt} run(s) are not in the usage records.`]
      : []),
  ];
}

async function costs(id: string | undefined, opts: CostOptions): Promise<void> {
  const library = connect(opts, "library:read");
  if (id) {
    if (opts.by || opts.from || opts.to || opts.project || opts.limit) {
      throw new ValidationError("With a file, only --file-version can be given");
    }
    const answer = await library.costs.file(id, opts.fileVersion);
    print(answer, fileLines(answer));
    return;
  }
  if (opts.fileVersion) throw new ValidationError("--file-version needs a file");
  const { by, from, to, project, limit } = opts;
  const report = await library.costs.report({ by, from, to, project, limit });
  const { totals, rest, without_file: loose, coverage } = report;
  const day = (time: string) => time.slice(0, 10);
  print(report, [
    `${day(report.period.from)} to ${day(report.period.to)}, ${report.currency}: ${money(totals)}`,
    ...report.rows.map((row) => `  ${row.name ?? row.key ?? "(none)"}  ${money(row)}`),
    ...(rest ? [`  ${rest.groups} more  ${money(rest)}`] : []),
    ...(loose.not_in_library.runs
      ? [`Outputs that are not in the library: ${money(loose.not_in_library)}`]
      : []),
    ...(loose.no_output.runs ? [`Runs that made no file: ${money(loose.no_output)}`] : []),
    `Storage, estimated: ${gigabytes(totals.storage.bytes)}, ${monthly(totals.storage.monthly_usd)}`,
    ...(coverage.history === "partial"
      ? [
          coverage.truncated
            ? "Partial: there are more runs than one report reads. Ask for a shorter period."
            : `Partial: the runs of ${coverage.files_without_receipt} file(s) are not in the usage records.`,
        ]
      : []),
  ]);
}

async function unused(
  opts: ServerOptions & { days?: string; project?: string; limit?: string },
): Promise<void> {
  const { days, project, limit } = opts;
  const answer = await connect(opts, "library:read").costs.unused({ days, project, limit });
  const doubts = Object.values(answer.not_known).reduce((a, b) => a + b, 0);
  print(answer, [
    `${answer.unused.files} file(s) without a use in ${answer.days} days: ${gigabytes(answer.unused.bytes)}, ${monthly(answer.unused.monthly_usd)}`,
    ...answer.files.map((f) => `  ${f.id}  ${gigabytes(f.bytes)}  ${f.name}`),
    `${answer.in_use} file(s) in use.`,
    ...(doubts
      ? [
          `${doubts} file(s) not counted, because nobody can tell yet. Uses are recorded since ${answer.watched_since.slice(0, 10)}.`,
        ]
      : []),
  ]);
}

const STATES = { crossed: "PASSED", ok: "ok", not_known: "not known" } as const;
const alertLine = (a: CostAlert): string =>
  [
    ...(a.state ? [STATES[a.state]] : []),
    a.name,
    `${a.metric} ${a.value === undefined ? "" : `${a.value ?? "?"} of `}${a.threshold}`,
    `${a.days} days`,
    a.id,
  ].join("  ");

async function listAlerts(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").costs.alerts();
  print(answer, answer.alerts.length ? answer.alerts.map(alertLine) : ["No alerts yet."]);
}

async function saveAlert(
  id: string | undefined,
  opts: ServerOptions & {
    name?: string;
    metric?: string;
    threshold?: string;
    days?: string;
    project?: string;
  },
): Promise<void> {
  const fields: CostAlertFields = {
    name: opts.name,
    metric: opts.metric,
    threshold: opts.threshold,
    days: opts.days,
    project_id: opts.project,
  };
  const alert = await connect(opts, "library:write").costs.saveAlert(id, fields);
  print(alert, [`${id ? "Changed" : "Created"}: ${alertLine(alert)}`]);
}

async function deleteAlert(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:write").costs.deleteAlert(id);
  print(answer, [`Deleted: ${answer.id}`]);
}

async function storageRate(value: string, opts: ServerOptions): Promise<void> {
  const price = value === "default" ? null : Number(value);
  if (price !== null && !(value.trim() !== "" && price >= 0)) {
    throw new ValidationError("Give a price in USD, such as 0.0185, or: default");
  }
  const rate = await connect(opts, "library:write").costs.setStorageRate(price);
  print(rate, [
    rate.usd_per_gb_month === null
      ? `The price of ${rate.bucket} is not known, so its storage gets no estimate.`
      : `${rate.bucket}: ${usd(rate.usd_per_gb_month)} per GB and month${rate.source === "list_price" ? " (list price)" : ""}`,
  ]);
}

const PROJECT = ["--project <id>", "Only this project"] as const;
const DAYS = ["--days <n>", "1-400 (default 30)"] as const;

export function registerCostCommands(library: Command): void {
  library
    .command("costs [id]")
    .description(
      "Show what the files of a period cost by project, asset, media_type, provider or model, or what one file cost to make",
    )
    .option(...URL_OPTION)
    .option("--by <group>", "asset, project, media_type, provider or model (default project)")
    .option("--from <date>", "First UTC date (default: 30 days ago)")
    .option("--to <date>", "Last UTC date (default: now)")
    .option(...PROJECT)
    .option("--limit <n>", "Rows, 1-100 (default 50); the rest is added up")
    .option("--file-version <n>", "With a file: this version of it")
    .action(costs);
  library
    .command("unused")
    .description("List files with no use on record; deletes nothing")
    .option(...URL_OPTION)
    .option("--days <n>", "Without a use for this many days, 1-400 (default 30)")
    .option(...PROJECT)
    .option("--limit <n>", "Files listed, largest first, 1-100 (default 50)")
    .action(unused);
  library
    .command("storage-rate <usd>")
    .description("Set what a GB costs per month in the connected bucket; default: the list price")
    .option(...URL_OPTION)
    .action(storageRate);

  const alerts = library
    .command("alerts")
    .description("Limits that tell when costs or storage pass them; they never stop a run");
  alerts
    .command("list", { isDefault: true })
    .description("Show the alerts and where they stand")
    .option(...URL_OPTION)
    .action(listAlerts);
  const METRIC = [
    "--metric <metric>",
    "spend_usd, unknown_runs, storage_bytes, storage_usd (a month) or unused_bytes",
  ] as const;
  alerts
    .command("create <name>")
    .description("Create an alert")
    .option(...URL_OPTION)
    .requiredOption(...METRIC)
    .requiredOption("--threshold <n>", "The alert is passed from this value on")
    .option(...DAYS)
    .option(...PROJECT)
    .action((name: string, opts) => saveAlert(undefined, { ...opts, name }));
  alerts
    .command("update <id>")
    .description("Change an alert")
    .option(...URL_OPTION)
    .option("--name <name>", "New name")
    .option(...METRIC)
    .option("--threshold <n>", "New limit")
    .option(...DAYS)
    .option("--project <id>", "Only this project; none: everything")
    .action(saveAlert);
  alerts
    .command("delete <id>")
    .description("Delete an alert")
    .option(...URL_OPTION)
    .action(deleteAlert);
}
