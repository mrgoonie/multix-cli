/** How a video made by multix on this machine was asked for, from the run history. */

import path from "node:path";
import { type HistoryEntry, readHistory } from "../agent/history-store.js";
import { type Generation, MAX_PARAMS_CHARS, MAX_PROMPT_CHARS } from "./analysis-document.js";

/** Options that say where to write or how to show a run, not what to make. */
const NOT_PARAMETERS = new Set(["output", "out-dir", "prompt", "model", "json", "verbose"]);

export function generationOf(entry: HistoryEntry): Generation {
  const params: Record<string, unknown> = {};
  let prompt: string | null = entry.positional_prompt ?? null;
  const argv = entry.argv;
  for (let i = 0; i < argv.length; i++) {
    const match = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(argv[i] ?? "");
    if (!match) continue;
    const name = match[1] as string;
    let value: unknown = match[2];
    if (value === undefined) {
      const next = argv[i + 1];
      value = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    }
    if (name === "prompt") prompt = String(value);
    else if (!NOT_PARAMETERS.has(name)) params[name] = value;
  }
  // Long values (a whole JSON input) are left out rather than making the analysis invalid.
  const fits: Record<string, unknown> = { command: entry.command };
  for (const [name, value] of Object.entries(params)) {
    if (JSON.stringify({ ...fits, [name]: value }).length <= MAX_PARAMS_CHARS / 2) {
      fits[name] = value;
    }
  }
  return {
    provider: entry.provider || null,
    model: entry.model_resolved ?? entry.model ?? null,
    prompt: prompt?.slice(0, MAX_PROMPT_CHARS / 2) ?? null,
    params: fits,
    job_id: entry.job?.id ?? null,
  };
}

/** A download of an earlier job says nothing about the request: take that of the run that sent it. */
export function generationOfRun(entry: HistoryEntry, entries: HistoryEntry[]): Generation {
  const own = generationOf(entry);
  const job = entry.job?.id;
  if (own.prompt || !job) return own;
  const sent = entries.find((e) => e.job?.id === job && generationOf(e).prompt);
  return sent ? generationOf(sent) : own;
}

/**
 * The run that made this file. A path is not enough: another tool may have
 * written over it since, so the recorded checksum has to match.
 */
export function generationFromHistory(
  video: string,
  sha256?: string,
  entries: HistoryEntry[] = readHistory(),
): Generation | null {
  const wanted = path.resolve(video);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as HistoryEntry;
    const made = entry.outputs?.some(
      (o) =>
        path.resolve(entry.cwd, o.path) === wanted && (!sha256 || !o.sha256 || o.sha256 === sha256),
    );
    if (made) return generationOfRun(entry, entries);
  }
  return null;
}
