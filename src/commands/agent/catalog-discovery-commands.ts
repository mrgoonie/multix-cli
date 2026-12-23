/**
 * `multix catalog discover|schema|validate|changes`: what providers list now,
 * a listed model's input schema, a check of a request against it, and what
 * changed between reads. Read-only: nothing here submits a job or spends.
 * The payloads are those of the MCP tool multix_model_discovery and
 * /api/v1/model-discovery (src/catalog/discovery/discovery-query.ts).
 */

import type { Command } from "commander";
import { run } from "../../agent/run-state.js";
import { TASKS } from "../../capabilities/capability-types.js";
import {
  CHANGE_KINDS,
  DEFAULT_LIMIT,
  DISCOVERY_SORTS,
  type DiscoveryQuery,
  MAX_LIMIT,
  OUTPUT_MODALITIES,
  RUN_STATES,
  discoveryQuery,
} from "../../catalog/discovery/discovery-query.js";
import type {
  DiscoveredView,
  DiscoverySourceView,
} from "../../catalog/discovery/discovery-types.js";
import type { InputIssue } from "../../catalog/discovery/input-check.js";
import type { JsonSchema } from "../../catalog/discovery/json-schema.js";
import type { SchemaDiff } from "../../catalog/discovery/schema-diff.js";
import type { SnapshotChange } from "../../catalog/discovery/snapshot.js";
import { ValidationError } from "../../core/errors.js";
import { parseJsonInput } from "../../core/json-input.js";
import { localDiscovery } from "./discovery-cache.js";

interface PageFlags {
  provider?: string;
  query?: string;
  limit: string;
  offset: string;
  refresh?: boolean;
}

function whole(name: string, value: string): number {
  if (!/^\d+$/.test(value)) throw new ValidationError(`${name} must be a whole number.`);
  return Number(value);
}

const pageQuery = (o: PageFlags) => ({
  ...(o.provider ? { provider: o.provider } : {}),
  ...(o.query ? { query: o.query } : {}),
  limit: whole("--limit", o.limit),
  offset: whole("--offset", o.offset),
});

const addPaging = (cmd: Command): Command =>
  cmd
    .option("--limit <n>", `Rows to return (max ${MAX_LIMIT})`, String(DEFAULT_LIMIT))
    .option("--offset <n>", "Rows to skip", "0")
    .option("--refresh", "Read the providers again instead of using the copy on disk");

const load = (q: DiscoveryQuery, refresh?: boolean) =>
  discoveryQuery(q, localDiscovery(refresh ? { refresh } : {}));

function printSources(sources: DiscoverySourceView[]): void {
  for (const s of sources) {
    const detail = [
      s.partial ? "partial" : "",
      s.fetched_at ? `read ${s.fetched_at}` : "",
      s.revision ?? "",
      s.error ?? "",
      s.retry_at ? `next read after ${s.retry_at}` : "",
    ].filter(Boolean);
    console.log(`${s.provider}: ${s.state}, ${s.models} models  ${detail.join("  ")}`);
  }
}

function runText(m: DiscoveredView): string {
  const how = m.run.command ?? m.run.runner;
  return `${m.run.state}${how ? `: multix ${how}` : ""}`;
}

function printModel(m: DiscoveredView): void {
  const what = m.tasks.length
    ? m.tasks.join(", ")
    : `${m.output_modalities.join(", ") || "unknown output"} (${m.category ?? "no category"})`;
  const released = m.released_at ? `  released ${m.released_at.slice(0, 10)}` : "";
  const listed = m.listed === true ? "" : m.listed === false ? "  not listed" : "  unconfirmed";
  console.log(`${m.id}  ${what}  [${runText(m)}]${released}${listed}`);
  const notable = m.retires_at || m.status === "deprecated" || m.run.state === "discovery_only";
  if (notable) console.log(`    ${m.run.reasons.join("; ")}`);
}

function fieldLine(name: string, s: JsonSchema, required: boolean): string {
  const forms = s.anyOf ?? s.oneOf;
  const type = s.type
    ? [s.type].flat().join("|")
    : forms
      ? forms
          .map((f) => (f.type ? [f.type].flat().join("|") : f.enum ? "enum" : "object"))
          .join("|")
      : "any";
  const values = s.enum ?? forms?.flatMap((f) => f.enum ?? []);
  const notes = [
    required ? "required" : "",
    values?.length
      ? `one of ${values.slice(0, 12).map(String).join("|")}${values.length > 12 ? "|…" : ""}`
      : "",
    s.default !== undefined ? `default ${JSON.stringify(s.default)}` : "",
    s.minimum !== undefined ? `min ${s.minimum}` : "",
    s.maximum !== undefined ? `max ${s.maximum}` : "",
    s.maxLength !== undefined ? `max ${s.maxLength} chars` : "",
    s.minItems !== undefined ? `min ${s.minItems} items` : "",
    s.maxItems !== undefined ? `max ${s.maxItems} items` : "",
    s.special_values?.length ? `also ${s.special_values.map(String).join(", ")}` : "",
  ].filter(Boolean);
  return `    ${name} (${type})${notes.length ? `  ${notes.join("; ")}` : ""}`;
}

type SchemaSummary = {
  state: string;
  version: string | null;
  fetched_at: string | null;
  source_url: string | null;
  error?: string;
  problem?: string;
};

function printSchemaSource(s: SchemaSummary): void {
  console.log(
    `  schema: ${s.state}  ${s.version ?? "no version"}${s.fetched_at ? `  read ${s.fetched_at}` : ""}${s.source_url ? `  ${s.source_url}` : ""}${s.error ? `  (${s.error})` : ""}${s.problem ? `  (${s.problem})` : ""}`,
  );
}

const printIssues = (label: string, issues: InputIssue[]) => {
  for (const i of issues) console.log(`  ${label}: ${i.path || "input"} ${i.message}`);
};

/** One argument as it can be pasted into a POSIX shell (display only; nothing runs it). */
const quoted = (arg: string) =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;

export function registerDiscoveryCommands(catalog: Command): void {
  addPaging(
    catalog
      .command("discover")
      .description(
        "Media models fal, Atlas Cloud and WaveSpeedAI list now, and whether multix can run each one (verified, runnable, schema_unread, discovery_only). Free: lists only",
      )
      .option("-t, --task <task>", `Only this task: ${TASKS.join(", ")}`)
      .option("-p, --provider <group>", "Only this provider: fal, atlas, wavespeed")
      .option(
        "--output <modality>",
        `Only this output: ${OUTPUT_MODALITIES.join(", ")} (also finds models whose category names no single task)`,
      )
      .option("--category <name>", "Only this provider category, e.g. text-to-audio")
      .option("--run <state>", `Only this state: ${RUN_STATES.join(", ")}`)
      .option("-q, --query <text>", "Text in the id or name")
      .option("--sort <field>", `${DISCOVERY_SORTS.join(" or ")} (newest first)`, "id"),
  ).action(
    async (
      opts: PageFlags & {
        task?: string;
        output?: string;
        category?: string;
        run?: string;
        sort: string;
      },
    ) => {
      const payload = await load(
        {
          view: "models",
          ...pageQuery(opts),
          ...(opts.task ? { task: opts.task } : {}),
          ...(opts.output ? { output: opts.output } : {}),
          ...(opts.category ? { category: opts.category } : {}),
          ...(opts.run ? { run: opts.run } : {}),
          sort: opts.sort,
        },
        opts.refresh,
      );
      if (run.json) return console.log(JSON.stringify(payload));
      printSources(payload.sources as DiscoverySourceView[]);
      const models = payload.models as DiscoveredView[];
      console.log(`\n${models.length} of ${payload.total} models:`);
      for (const m of models) printModel(m);
      if (models.length) console.log("\nInputs of one model: multix catalog schema <id>");
    },
  );

  catalog
    .command("schema <model>")
    .description(
      "A listed model's input and output schema from the provider (<provider>:<model>): required fields, allowed values, defaults, limits, version",
    )
    .option("--refresh", "Read the provider again instead of using the copy on disk")
    .action(async (model: string, opts: { refresh?: boolean }) => {
      const payload = await load({ view: "schema", model }, opts.refresh);
      if (run.json) return console.log(JSON.stringify(payload));
      const view = payload.model as DiscoveredView;
      printModel(view);
      const input = payload.input_schema as SchemaSummary & {
        required: string[];
        schema: JsonSchema | null;
      };
      printSchemaSource(input);
      for (const [name, s] of Object.entries(input.schema?.properties ?? {})) {
        console.log(fieldLine(name, s, input.required.includes(name)));
      }
      const previous = payload.previous_schema as
        | { version: string; replaced_at: string; diff: SchemaDiff }
        | undefined;
      if (previous) {
        const d = previous.diff;
        console.log(
          `  changed ${previous.replaced_at.slice(0, 10)}${d.breaking ? " (breaking)" : ""}: added ${d.added.join(", ") || "none"}; removed ${d.removed.join(", ") || "none"}; newly required ${d.required_added.join(", ") || "none"}; changed ${d.changed.map((c) => c.path).join(", ") || "none"}`,
        );
      }
    });

  catalog
    .command("validate <model>")
    .description(
      "Check a request against a listed model's schema and show the run it is for, without sending anything (free; fails when the schema refuses the input)",
    )
    .requiredOption("--input <json>", "Model input as JSON, or @path/to/input.json")
    .option("--refresh", "Read the provider again instead of using the copy on disk")
    .action(async (model: string, opts: { input: string; refresh?: boolean }) => {
      const input = parseJsonInput(opts.input);
      const payload = await load({ view: "validate", model, input }, opts.refresh);
      const errors = payload.errors as InputIssue[];
      const refuse = () => {
        const why = errors.slice(0, 3).map((i) => `${i.path || "input"} ${i.message}`);
        const more = errors.length > why.length ? ` (and ${errors.length - why.length} more)` : "";
        throw new ValidationError(
          `The provider's schema refuses this input: ${why.join("; ")}${more}. Nothing was sent.`,
        );
      };
      if (run.json) {
        console.log(JSON.stringify(payload));
        if (payload.valid === false) refuse();
        return;
      }
      const view = payload.model as DiscoveredView;
      printModel(view);
      printSchemaSource(payload.input_schema as SchemaSummary);
      printIssues("error", errors);
      printIssues("warning", payload.warnings as InputIssue[]);
      if (payload.valid === false) refuse();
      console.log(payload.valid ? "Valid. Nothing was sent." : "Not checked: no schema.");
      const dry = payload.dry_run as { argv: string[] } | null;
      if (dry) {
        console.log(`Run (paid; cost unknown here): ${dry.argv.map(quoted).join(" ")}`);
      } else if (payload.valid) console.log(`No run: ${view.run.reasons.join("; ")}`);
    });

  addPaging(
    catalog
      .command("changes")
      .description(
        "Models that providers added, changed, deprecated or removed since multix first read their lists on this machine",
      )
      .option("-p, --provider <group>", "Only this provider: fal, atlas, wavespeed")
      .option("--kind <kind>", `Only ${CHANGE_KINDS.join(", ")}`)
      .option("--since <age>", "Only changes newer than 30m, 12h, 7d or an ISO date")
      .option("-q, --query <text>", "Text in the model id"),
  ).action(async (opts: PageFlags & { kind?: string; since?: string }) => {
    const payload = await load(
      {
        view: "changes",
        ...pageQuery(opts),
        ...(opts.kind ? { kind: opts.kind } : {}),
        ...(opts.since ? { since: opts.since } : {}),
      },
      opts.refresh,
    );
    if (run.json) return console.log(JSON.stringify(payload));
    printSources(payload.sources as DiscoverySourceView[]);
    const changes = payload.changes as SnapshotChange[];
    if (changes.length === 0) console.log("\nNo changes observed yet.");
    for (const c of changes) {
      const fields = c.fields
        ?.map((f) => `${f.field}: ${JSON.stringify(f.from)} -> ${JSON.stringify(f.to)}`)
        .join("; ");
      console.log(`${c.at}  ${c.kind.padEnd(10)} ${c.id}${fields ? `  ${fields}` : ""}`);
    }
  });
}
