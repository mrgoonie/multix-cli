/**
 * `multix library ai`: descriptions and tags an AI model writes for library
 * files, and preparing files for search by meaning (search.ts). The server does the work with the key saved there, within the budget
 * of its settings; `preview` is free, and only `start` and `retry` spend money.
 */

import type { Command } from "commander";
import { ValidationError } from "../../core/errors.js";
import type { AiJob, AiJobDetails, AiMonth, AiRequest } from "../../media-library/remote-ai.js";
import { type FilterOptions, addFilterOptions, filterFields } from "./filter-options.js";
import { type ServerOptions, URL_OPTION, connect, print } from "./library-client.js";

/** Requests cost fractions of a cent; never shown lower than they are. */
const usd = (value: number): string => `$${(Math.ceil(value * 1e6) / 1e6).toFixed(6)}`;
const words = (code: string): string => code.replaceAll("_", " ");
const counts = (of: Record<string, number>): string =>
  Object.entries(of)
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${n} ${words(name)}`)
    .join(", ");

const monthLine = ({ committed_usd: spent, limit_usd: limit }: AiMonth): string =>
  spent === null
    ? "This server keeps no usage records, so jobs cannot start."
    : `${usd(spent)} of ${usd(limit)} used this month.`;

const jobLine = (job: AiJob): string =>
  `${job.id}  ${job.state}${job.reason ? ` (${words(job.reason)})` : ""}  ${job.work}  ${job.model}  up to ${usd(job.max_usd)}  ${counts(job.counts)}`;

const jobLines = (job: AiJobDetails): string[] => [
  jobLine(job),
  ...(job.detail ? [job.detail] : []),
  ...job.items.map(
    (item) =>
      `  ${item.id}  ${words(item.state)}  ${item.name ?? "(gone)"}${item.error ? `  ${item.error}` : ""}`,
  ),
];

async function status(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").ai.status();
  const { settings: s } = answer;
  print(answer, [
    `AI descriptions are ${s.enabled ? "on" : "off"}. ${s.enabled ? `Jobs send ${s.content.join(", ")} to ${answer.sends_to} (${s.model}).` : "Nothing is sent."}`,
    ...(answer.key_saved ? [] : [`No key for ${s.provider} is saved in this account.`]),
    answer.search.enabled
      ? `Search by meaning is on: ${answer.search.prepared} of ${answer.search.files} file(s) prepared. Searches go to ${answer.search.sends_to} (${s.embedding_model}).`
      : "Search by meaning is off.",
    ...(answer.search.enabled && answer.search.prompts?.total
      ? [`${answer.search.prompts.prepared} of ${answer.search.prompts.total} prompt(s) prepared.`]
      : []),
    monthLine(answer.month),
    ...answer.jobs.map(jobLine),
  ]);
}

interface SettingOptions extends ServerOptions {
  on?: boolean;
  off?: boolean;
  semanticSearch?: string;
  embeddingModel?: string;
  provider?: string;
  model?: string;
  content?: string;
  language?: string;
  monthlyBudget?: string;
  batchSize?: string;
  excludeProjects?: string;
}

async function settings(opts: SettingOptions): Promise<void> {
  if (opts.on && opts.off) throw new ValidationError("Use --on or --off, not both");
  if (opts.semanticSearch !== undefined && !["on", "off"].includes(opts.semanticSearch)) {
    throw new ValidationError("--semantic-search must be on or off");
  }
  const change: AiRequest = {
    enabled: opts.on ? true : opts.off ? false : undefined,
    semantic_search: opts.semanticSearch === undefined ? undefined : opts.semanticSearch === "on",
    embedding_model: opts.embeddingModel,
    provider: opts.provider,
    model: opts.model,
    content: opts.content,
    language: opts.language,
    monthly_budget_usd: opts.monthlyBudget,
    batch_size: opts.batchSize,
    exclude_projects: opts.excludeProjects === "none" ? [] : opts.excludeProjects,
  };
  const changed = Object.values(change).some((value) => value !== undefined);
  const now = changed
    ? await connect(opts, "library:ai").ai.updateSettings(change)
    : (await connect(opts, "library:read").ai.status()).settings;
  print(now, [
    `${now.enabled ? "On" : "Off"}: ${now.provider} ${now.model}, writes ${now.language}`,
    `Search by meaning: ${now.semantic_search ? "on" : "off"}, ${now.embedding_model}`,
    `May send: ${now.content.join(", ")}`,
    `At most ${usd(now.monthly_budget_usd)} a month and ${now.batch_size} file(s) per job`,
    ...(now.exclude_projects.length ? [`Never sends: ${now.exclude_projects.join(", ")}`] : []),
  ]);
}

interface ChooseOptions extends ServerOptions, FilterOptions {
  collection?: string;
  work?: string;
  limit?: string;
  again?: boolean;
  prompts?: boolean;
}

function requestOf(ids: string[], opts: ChooseOptions): AiRequest {
  const filters = { ...filterFields(opts), collection_id: opts.collection };
  if (ids.length > 0 && Object.values(filters).some((value) => value !== undefined)) {
    throw new ValidationError("Name files or use filters, not both");
  }
  return {
    work: opts.work,
    ...(ids.length > 0 ? { ids } : filters),
    limit: opts.limit,
    again: opts.again,
    prompts: opts.prompts,
  };
}

async function preview(ids: string[], opts: ChooseOptions): Promise<void> {
  const p = await connect(opts, "library:read").ai.preview(requestOf(ids, opts));
  const { expected_usd: expected, highest_usd: highest } = p.estimate;
  const left = counts(p.skipped);
  print(p, [
    `${p.files} file(s) would be sent to ${p.sends_to} (${p.model}), ${p.images} with their picture.`,
    ...(left ? [`Left out: ${left}`] : []),
    ...(p.more ? ["More files match than one job takes."] : []),
    ...(highest === null || p.files === 0
      ? []
      : [`Costs about ${expected === null ? "?" : usd(expected)}, at most ${usd(highest)}.`]),
    ...(p.sample ? [`Sent for ${p.sample.name}:`, p.sample.text] : []),
    p.can_start
      ? `Nothing was sent. To start: the same with "start" and --max-usd ${highest}`
      : `Cannot start: ${p.blocked_by.map(words).join(", ")}`,
  ]);
}

async function start(ids: string[], opts: ChooseOptions & { maxUsd: string }): Promise<void> {
  const request = { ...requestOf(ids, opts), max_usd: opts.maxUsd };
  const job = await connect(opts, "library:ai").ai.start(request);
  print(job, [jobLine(job), `It goes on by itself: multix library ai job ${job.id}`]);
}

async function job(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").ai.job(id);
  print(answer, jobLines(answer));
}

const control =
  (action: "pause" | "resume" | "cancel" | "retry") =>
  async (id: string, opts: ServerOptions): Promise<void> => {
    const answer = await connect(opts, "library:ai").ai.control(id, action);
    print(answer, jobLines(answer));
  };

async function clear(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:ai").ai.clear();
  print(answer, [
    `Removed what models wrote about ${answer.files} file(s). What you wrote is still there.`,
  ]);
}

const chooseOptions = (command: Command): Command =>
  addFilterOptions(
    command
      .option(...URL_OPTION)
      .option(
        "--work <what>",
        "describe: write a description and tags (default); embed: prepare files for search by meaning",
      )
      .option("--collection <id>", "Files of this collection"),
  )
    .option("--limit <n>", "The most files, newest first (default: the batch size)")
    .option("--again", "Also files this model has done already; they cost again")
    .option("--prompts", "With --work embed: prompt library entries instead of files");

export function registerAiCommands(library: Command): void {
  const ai = library
    .command("ai")
    .description(
      "Descriptions and tags an AI model writes for files, and search by meaning; off until you turn it on, paid with the key saved on the server",
    );
  ai.command("status", { isDefault: true })
    .description("Show what is allowed, what is left of the budget, and the jobs")
    .option(...URL_OPTION)
    .action(status);
  ai.command("settings")
    .description(
      "Show or change what is allowed. Changing needs an API key with the library:ai and usage:manage scopes",
    )
    .option(...URL_OPTION)
    .option("--on", "Allow AI descriptions")
    .option(
      "--off",
      "Turn them off, and search by meaning; jobs under way end, and what was prepared for search is deleted",
    )
    .option("--semantic-search <on|off>", "Search by meaning; off deletes what was prepared for it")
    .option(
      "--embedding-model <id>",
      "Model for search by meaning; another one means preparing files again",
    )
    .option("--provider <name>", "gemini or openai")
    .option("--model <id>", "Model of that provider, as listed by: library ai status --json")
    .option("--content <a,b>", "What may be sent: details, prompt, image")
    .option("--language <code>", "Language to write in: en or vi")
    .option("--monthly-budget <usd>", "The most to spend in a calendar month")
    .option("--batch-size <n>", "The most files per job, 1-500")
    .option(
      "--exclude-projects <ids>",
      "Projects whose files are never sent; none: no such project",
    )
    .action(settings);
  chooseOptions(
    ai
      .command("preview [ids...]")
      .description("Show which files would be sent, what exactly, and the cost; sends nothing"),
  ).action(preview);
  chooseOptions(
    ai
      .command("start [ids...]")
      .description(
        "Describe files or prepare them for search, by id or filter. Spends money: preview first. Needs an API key with the library:ai scope",
      ),
  )
    .requiredOption("--max-usd <usd>", "The most this job may cost")
    .action(start);
  ai.command("job <id>")
    .description("Show a job and its files that are not done")
    .option(...URL_OPTION)
    .action(job);
  const actions = {
    pause: "Stop sending files; resume goes on",
    resume: "Go on with a paused job",
    cancel: "End a job; files that are done keep their description",
    retry:
      "Send files again that failed, got no answer (may have been charged before) or were canceled by you",
  } as const;
  for (const [action, description] of Object.entries(actions)) {
    ai.command(`${action} <id>`)
      .description(description)
      .option(...URL_OPTION)
      .action(control(action as keyof typeof actions));
  }
  ai.command("clear")
    .description(
      "Remove every description and tag a model wrote, and what was prepared for search; yours stay",
    )
    .option(...URL_OPTION)
    .action(clear);
}
