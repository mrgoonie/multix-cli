/**
 * `multix workflow`: workflows of your skills on a multix server. The server
 * runs every step with the keys saved there; nothing is generated or billed
 * on this machine.
 */

import { randomUUID } from "node:crypto";
import type { Command } from "commander";
import { HttpError, ProviderError, ValidationError } from "../../core/errors.js";
import type {
  Matrix,
  RemoteWorkflow,
  WorkflowPlan,
  WorkflowRunState,
} from "../../media-library/remote-workflows.js";
import { type ServerOptions, URL_OPTION, connect, print } from "../library/library-client.js";

interface TermOptions extends ServerOptions {
  maxCost?: string;
  costPolicy?: string;
}
interface InputOptions extends TermOptions {
  input?: string[];
}
interface WaitOptions extends ServerOptions {
  wait?: boolean;
  waitTimeout: string;
}

const usd = (value: number | null): string => (value === null ? "unknown" : `$${value}`);

/** `storyboard` is your own private skill of that name; any skill URI is taken as it is. */
function skillUri(skill: string): string {
  if (skill.startsWith("skill://")) return skill;
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill)) return `skill://private/${skill}/SKILL.md`;
  throw new ValidationError(
    `"${skill}" is neither a skill name nor a skill URI (skill://private/<name>/SKILL.md or skill://team/<owner>/<name>/SKILL.md)`,
  );
}

function amount(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (value.trim() !== "" && Number.isFinite(number) && number >= 0) return number;
  throw new ValidationError(`${flag} must be a number, at least 0`);
}

const terms = (opts: TermOptions) => ({
  max_cost_usd: amount(opts.maxCost, "--max-cost"),
  cost_policy: opts.costPolicy,
});

/** `name=value` pairs as the types the workflow declares; the server checks the values. */
function inputValues({ inputs }: RemoteWorkflow, given: string[] = []): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const pair of given) {
    const at = pair.indexOf("=");
    if (at < 1) throw new ValidationError(`--input takes name=value, not "${pair}"`);
    const name = pair.slice(0, at);
    const text = pair.slice(at + 1);
    const { type, enum: allowed } = inputs[name] ?? {};
    if (type === "boolean" && (text === "true" || text === "false")) values[name] = text === "true";
    else if ((type === "integer" || type === "number") && text.trim() !== "") {
      values[name] = Number.isFinite(Number(text)) ? Number(text) : text;
    } else values[name] = allowed?.find((value) => String(value) === text) ?? text;
  }
  return values;
}

const variant = (matrix: Matrix | undefined): string =>
  matrix ? ` (${Object.values(matrix).join(", ")})` : "";

async function describe(skill: string, opts: ServerOptions): Promise<void> {
  const flow = await connect(opts, "workflows").workflows.describe(skillUri(skill));
  const { authorization: terms } = flow;
  print(flow, [
    `${flow.uri}  revision ${flow.revision}`,
    `Digest: ${flow.digest}`,
    ...(flow.description ? [flow.description] : []),
    "Inputs:",
    ...Object.entries(flow.inputs).map(([name, { type, required, description }]) =>
      `  ${name} (${type}${required ? ", needed" : ""}) ${description ?? ""}`.trimEnd(),
    ),
    "Steps:",
    ...(flow.expanded_steps ?? flow.steps).map((step) => {
      const after = "depends_on" in step && step.depends_on.length ? step.depends_on : undefined;
      return `  ${step.id}${after ? `  after ${after.join(", ")}` : ""}`;
    }),
    flow.authorized
      ? `Authorized${terms?.max_cost_usd == null ? "" : `, up to $${terms.max_cost_usd} per run`}.`
      : `Not authorized. After you have read the steps: multix workflow authorize ${skill} --revision ${flow.revision} --digest ${flow.digest}`,
  ]);
}

function planLines(plan: WorkflowPlan): string[] {
  const { cost } = plan;
  return [
    ...plan.steps.map((step) =>
      [
        `${step.id}${variant(step.matrix)}`,
        step.command,
        step.model ?? step.provider,
        `${usd(step.cost.high_usd)}${step.cost.status === "estimated" ? " (estimated)" : ""}`,
        step.depends_on.length ? `after ${step.depends_on.join(", ")}` : undefined,
      ]
        .filter(Boolean)
        .join("  "),
    ),
    `Total: at most ${usd(cost.high_usd)} (proven $${cost.known_usd}, estimated $${cost.estimated_usd}${cost.unknown_steps.length ? `, unknown: ${cost.unknown_steps.join(", ")}` : ""})`,
    ...(cost.max_cost_usd === null ? [] : [`Cap: $${cost.max_cost_usd}`]),
    plan.refused
      ? `Would not start: ${plan.refused.step ? `${plan.refused.step}: ` : ""}${plan.refused.message}`
      : `Would start${plan.authorized ? "" : " once authorized"}. Nothing was started.`,
  ];
}

async function plan(skill: string, opts: InputOptions): Promise<void> {
  const remote = connect(opts, "workflows").workflows;
  const flow = await remote.describe(skillUri(skill));
  const inputs = inputValues(flow, opts.input);
  const answer = await remote.plan({ uri: flow.uri, inputs, ...terms(opts) });
  print(answer, planLines(answer));
}

async function authorize(
  skill: string,
  opts: TermOptions & { revision: string; digest: string },
): Promise<void> {
  const answer = await connect(opts, "workflows:authorize").workflows.authorize({
    uri: skillUri(skill),
    revision: amount(opts.revision, "--revision") as number,
    digest: opts.digest,
    ...terms(opts),
  });
  const { uri, revision, max_cost_usd: max } = answer.authorization;
  print(answer, [
    `Runs of ${uri} revision ${revision} are allowed${max === null ? ", without a cost cap" : `, up to $${max} each`}.`,
  ]);
}

async function revoke(skill: string, opts: ServerOptions): Promise<void> {
  const remote = connect(opts, "workflows").workflows;
  const answer = await remote.revoke(await remote.describe(skillUri(skill)));
  print(answer, [answer.revoked ? "Withdrawn." : "There was no authorization."]);
}

const runLines = (run: WorkflowRunState): string[] => [
  `Run ${run.run_id}: ${run.status}`,
  ...run.steps.flatMap((step) => [
    `  ${step.id}${variant(step.matrix)}: ${step.status}${step.error ? `: ${step.error}` : ""}`,
    ...step.outputs.map((output) => `    ${output.name}  ${output.url ?? ""}`.trimEnd()),
  ]),
  ...(run.unresolved_steps?.length
    ? [`Check before running again, these may have cost money: ${run.unresolved_steps.join(", ")}`]
    : []),
];

/** Print the run, as it is now or once it has ended; a failed one is an error. */
async function report(
  run: WorkflowRunState,
  remote: ReturnType<typeof connect>["workflows"],
  opts: WaitOptions,
): Promise<void> {
  const seconds = amount(opts.waitTimeout, "--wait-timeout") as number;
  const state = opts.wait ? await remote.end(run, seconds * 1000) : run;
  if (state.status === "failed") {
    throw new ProviderError([...runLines(state), state.error ?? ""].join("\n").trim(), "multix");
  }
  print(state, runLines(state));
}

async function start(
  skill: string,
  opts: InputOptions & WaitOptions & { reuse?: boolean; idempotencyKey?: string },
): Promise<void> {
  const remote = connect(opts, "workflows").workflows;
  amount(opts.waitTimeout, "--wait-timeout");
  const flow = await remote.describe(skillUri(skill));
  const inputs = inputValues(flow, opts.input);
  const key = opts.idempotencyKey ?? randomUUID();
  let run: WorkflowRunState;
  try {
    run = await remote.start({ uri: flow.uri, inputs, idempotency_key: key, reuse: opts.reuse });
  } catch (error) {
    if (error instanceof HttpError && (error.status === 0 || error.status >= 500)) {
      error.message += `. The run may have started: repeat the command with --idempotency-key ${key} to get it instead of a second one`;
    }
    throw error;
  }
  await report(run, remote, opts);
}

async function status(id: string, opts: WaitOptions): Promise<void> {
  const remote = connect(opts, "workflows").workflows;
  await report(await remote.status(id), remote, opts);
}

async function cancel(id: string, opts: ServerOptions): Promise<void> {
  const run = await connect(opts, "workflows").workflows.cancel(id);
  print(run, runLines(run));
}

async function record(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "workflows").workflows.record(id);
  print(answer, [JSON.stringify(answer, null, 2)]);
}

async function list(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "workflows").workflows.list();
  print(answer, [
    ...(answer.runs.length ? [] : ["No runs yet."]),
    ...answer.runs.map(
      (run) => `${run.run_id}  ${run.created_at.slice(0, 16)}  ${run.status}  ${run.uri}`,
    ),
    ...answer.authorizations.map(
      ({ uri, revision, max_cost_usd: max }) =>
        `Authorized: ${uri} revision ${revision}${max === null ? "" : `, up to $${max} per run`}`,
    ),
  ]);
}

const collect = (value: string, all: string[] = []): string[] => [...all, value];
const INPUT_OPTION = [
  "--input <name=value>",
  "Input of the workflow; a file as a library reference or https URL (repeatable)",
  collect,
] as const;
const WAIT_TIMEOUT = ["--wait-timeout <seconds>", "Longest time to wait", "1800"] as const;

export function registerWorkflowCommands(program: Command): void {
  const workflow = program
    .command("workflow")
    .description("Plan and run the workflows of your skills on a multix server");
  const command = (usage: string, description: string) =>
    workflow
      .command(usage)
      .description(description)
      .option(...URL_OPTION);

  command("describe <skill>", "Show the inputs, steps and digest of a skill's workflow").action(
    describe,
  );
  command("plan <skill>", "Show every step and what a run would cost; starts nothing")
    .option(...INPUT_OPTION)
    .option("--max-cost <usd>", "Check against this cap instead of the authorized one")
    .option("--cost-policy <policy>", "strict (proven prices only) or estimate")
    .action(plan);
  command("authorize <skill>", "Allow your account to run exactly this revision of a workflow")
    .requiredOption("--revision <n>", "Revision you read, from workflow describe")
    .requiredOption("--digest <sha256>", "Digest you read, from workflow describe")
    .option("--max-cost <usd>", "Most a whole run may cost")
    .option("--cost-policy <policy>", "With --max-cost: strict (default) or estimate")
    .action(authorize);
  command(
    "revoke <skill>",
    "Withdraw an authorization; its runs stop before their next step",
  ).action(revoke);
  command("run <skill>", "Run an authorized workflow and wait for it")
    .option(...INPUT_OPTION)
    .option("--reuse", "Use equal earlier results instead of paying again (version 2)")
    .option("--idempotency-key <key>", "Repeating a run with the same key gets the first one")
    .option("--no-wait", "Print the started run and go on")
    .option(...WAIT_TIMEOUT)
    .action(start);
  command("status <run>", "Move a run on and show its steps")
    .option("--wait", "Wait until the run has ended")
    .option(...WAIT_TIMEOUT)
    .action(status);
  command(
    "record <run>",
    "Print what a run did, as JSON: digest, models, hashes, receipts, cost",
  ).action(record);
  command("cancel <run>", "Stop a run and its jobs").action(cancel);
  command("list", "List your runs and authorizations").action(list);
}
