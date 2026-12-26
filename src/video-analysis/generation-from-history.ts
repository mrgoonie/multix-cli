/** How a video made by multix on this machine was asked for, from the run history. */

import path from "node:path";
import { type HistoryEntry, readHistory } from "../agent/history-store.js";
import type { Generation } from "./analysis-document.js";

/** Options that say where to write or how to show a run, not what to make. */
const NOT_PARAMETERS = new Set(["output", "out-dir", "prompt", "model", "json", "verbose"]);

export function generationOf(entry: HistoryEntry): Generation {
  const params: Record<string, unknown> = {};
  let prompt: string | null = null;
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
  return {
    provider: entry.provider || null,
    model: entry.model_resolved ?? entry.model ?? null,
    prompt,
    params: { command: entry.command, ...params },
    job_id: entry.job?.id ?? null,
  };
}

export function generationFromHistory(
  video: string,
  entries: HistoryEntry[] = readHistory(),
): Generation | null {
  const wanted = path.resolve(video);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as HistoryEntry;
    if (entry.ok && entry.outputs?.some((o) => path.resolve(entry.cwd, o.path) === wanted)) {
      return generationOf(entry);
    }
  }
  return null;
}
