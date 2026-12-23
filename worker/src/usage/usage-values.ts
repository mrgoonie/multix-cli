/**
 * Turning untrusted run facts (a job result, a CLI import) into ledger
 * columns: every number, name and id is checked, and anything unexpected
 * becomes null or is dropped.
 */

import { COMMAND_CAPABILITIES } from "../../../src/capabilities/command-capabilities.js";
import { sanitizeText } from "../redaction.js";
import type { CostOutcome } from "./run-cost.js";
import type { SqlValue } from "./sql-port.js";
import type { EVENT_COLUMNS } from "./usage-rows.js";
import type { RunUsage, SettleInput, UsageOutput, UsageSpan } from "./usage-types.js";

export type EventValues = Partial<Record<(typeof EVENT_COLUMNS)[number], SqlValue>>;

/** A caller mistake; its message is safe to return. */
export class UsageInputError extends Error {}

const NAME_RE = /^[A-Za-z0-9._:/ -]{1,128}$/;
export const ERROR_CODE_RE = /^[A-Z0-9_]{1,64}$/;
const PROVIDER_ID_RE = /^[A-Za-z0-9._:/-]{1,200}$/;
const MAX_DEBUG_TEXT = 4096;

export const finite = (n: unknown): number | null =>
  typeof n === "number" && Number.isFinite(n) ? n : null;
export const nonNegative = (n: unknown): number | null => {
  const f = finite(n);
  return f !== null && f >= 0 ? f : null;
};
/** Last instant of the year 9999: later ones do not print as plain dates, or are none at all. */
const MAX_DATE_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
/** Whether `n` is epoch milliseconds of a date that can be shown and exported. */
export const isDateMs = (n: unknown): n is number =>
  Number.isInteger(n) && (n as number) >= 0 && (n as number) <= MAX_DATE_MS;
export const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

export function safeName(value: unknown): string | null {
  return typeof value === "string" && NAME_RE.test(value) ? value : null;
}

function safeMetrics(metrics: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!metrics || typeof metrics !== "object") return out;
  for (const [key, value] of Object.entries(metrics).slice(0, 40)) {
    const n = finite(value);
    if (n !== null && /^[A-Za-z0-9_.:-]{1,80}$/.test(key)) out[key] = n;
  }
  return out;
}

/** Runs the media library makes itself, to describe and compare files; not CLI commands. */
export const LIBRARY_AI_PREFIX = "library-ai ";

/** The main (first) task a command serves in the capabilities catalogue; null for utilities and open-ended commands. */
export function taskOf(command: string): string | null {
  if (command.startsWith(LIBRARY_AI_PREFIX)) return "analysis";
  const task = Object.hasOwn(COMMAND_CAPABILITIES, command)
    ? COMMAND_CAPABILITIES[command]?.tasks[0]
    : undefined;
  return task && task !== "any" ? task : null;
}

/** Usage columns from a CLI usage summary; missing numbers stay null. */
export function usageValues(usage: RunUsage | undefined): EventValues {
  const metrics = safeMetrics(usage?.metrics);
  const characters = Object.entries(metrics).find(([k]) =>
    /(?:^|[._])(?:characters|character_count)$/.test(k),
  );
  return {
    tokens_input: nonNegative(usage?.tokens?.input),
    tokens_output: nonNegative(usage?.tokens?.output),
    tokens_total: nonNegative(usage?.tokens?.total),
    tokens_thinking: nonNegative(usage?.tokens?.thinking),
    characters: characters ? nonNegative(characters[1]) : null,
    metrics_json: Object.keys(metrics).length ? JSON.stringify(metrics) : null,
  };
}

export function outputsValues(outputs: UsageOutput[]): EventValues {
  const audio = outputs.filter((o) => o.mime?.startsWith("audio/") && o.durationS !== undefined);
  return {
    output_count: outputs.length,
    output_bytes: outputs.reduce((sum, o) => sum + o.bytes, 0),
    outputs_json: JSON.stringify(outputs.slice(0, 50)),
    audio_seconds: audio.length ? audio.reduce((s, o) => s + (o.durationS ?? 0), 0) : null,
  };
}

export function providerIds(ids: unknown): string | null {
  if (!Array.isArray(ids)) return null;
  const clean = ids.filter((id): id is string => typeof id === "string" && PROVIDER_ID_RE.test(id));
  return clean.length ? JSON.stringify(clean.slice(0, 20)) : null;
}

/** Cost columns of a finished run; counting across an operation comes after (LedgerStore.reconcile). */
export function costValues(provider: string, outcome: CostOutcome): EventValues {
  return {
    operation_id: outcome.operationId,
    op_role: outcome.role,
    reported_cost_usd: outcome.reportedUsd,
    reported_credits: outcome.reportedCredits,
    credits: outcome.reportedCredits,
    credits_unit: outcome.reportedCredits === null ? null : provider,
    actual_cost_usd: outcome.reportedUsd,
    estimated_cost_usd: outcome.estimatedUsd,
    rate_source: outcome.rateSource,
    rate_version: outcome.rateVersion,
    rate_effective: outcome.rateDate,
    provenance: outcome.provenance,
    charge_state: outcome.charge,
  };
}

/** Redacted stderr tail for the debug log: no URLs' queries, no bearer tokens, at most 4 KB. */
export function debugText(text: string): string {
  const clean = text
    .split("\n")
    .map((line) => sanitizeText(line, []))
    .join("\n");
  return clean.length > MAX_DEBUG_TEXT ? clean.slice(-MAX_DEBUG_TEXT) : clean;
}

/**
 * What a run did with its provider (submit, polls, file downloads), placed at
 * `runStart` and kept inside [`from`, `to`]. Offsets are untrusted.
 */
export function phaseSpans(
  phases: unknown,
  runStart: number,
  from: number,
  to: number,
): UsageSpan[] {
  if (!phases || typeof phases !== "object") return [];
  const inside = (at: number) => Math.min(Math.max(Math.round(at), from), to);
  return PHASES.flatMap((name) => {
    const phase = (phases as Record<string, unknown>)[name];
    if (!Array.isArray(phase)) return [];
    const start = nonNegative(phase[0]);
    const end = nonNegative(phase[1]);
    if (start === null || end === null || end < start) return [];
    return [{ name, start: inside(runStart + start), end: inside(runStart + end) }];
  });
}
const PHASES = ["submit", "poll", "download"] as const;

/** Queue, inputs, CLI (with its provider phases) and upload of a remote job, from its timings. */
export function spans(
  startedAt: number,
  runningAt: number | null,
  input: SettleInput,
): UsageSpan[] {
  const out: UsageSpan[] = [];
  const t = input.timings;
  const total = t ? t.inputsMs + t.cliMs + t.uploadMs : 0;
  const containerStart = runningAt ?? (t ? Math.max(startedAt, input.finishedAt - total) : null);
  if (containerStart !== null && containerStart > startedAt) {
    out.push({ name: "queue", start: startedAt, end: containerStart });
  }
  if (t && containerStart !== null) {
    let at = containerStart;
    for (const [name, ms] of [
      ["inputs", t.inputsMs],
      ["cli", t.cliMs],
      ["upload", t.uploadMs],
    ] as const) {
      out.push({ name, start: at, end: at + ms });
      if (name === "cli" && input.run) {
        // The run ends when its process does; what comes before it is start-up time.
        const runStart = at + ms - input.run.durationMs;
        out.push(...phaseSpans(input.run.http?.phases, runStart, at, at + ms));
      }
      at += ms;
    }
  } else {
    out.push({ name: "run", start: containerStart ?? startedAt, end: input.finishedAt });
  }
  return out;
}
