import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "../../core/errors.js";
import { describeFile } from "../../media-library/file-upload.js";
import type { Evidence } from "../../video-qa/selection.js";
import type { QaRun } from "../../video-qa/types.js";
import { QA_MAX_BYTES, parseQaRun } from "../../video-qa/validation.js";

const suffix = /\.([0-9a-f]{64})(?:\.([0-9a-f]{64}))?\.qa\.json$/;

export function readReport(file: string) {
  if (fs.statSync(file).size > QA_MAX_BYTES + 1) throw new ValidationError("QA report too large");
  return parseQaRun(JSON.parse(fs.readFileSync(file, "utf8")));
}

export function writeReport(file: string, report: QaRun) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report), { flag: "wx" });
}

function* sidecars(dir: string, recursive: boolean): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isFile() && suffix.test(file)) yield file;
    if (
      recursive &&
      entry.isDirectory() &&
      !entry.name.startsWith(".") &&
      entry.name !== "node_modules"
    )
      yield* sidecars(file, true);
  }
}

/** Stale sidecars stay in place, but never select footage from a replaced file. */
export async function localReports(
  target: string,
  filter: { action?: string; preset?: string; key?: string; fingerprint?: string },
): Promise<Evidence[]> {
  const folder = fs.statSync(target).isDirectory();
  const files = sidecars(folder ? target : path.dirname(target), folder);
  const result: Evidence[] = [];
  const fingerprints = new Map<string, string>();
  for (const file of files) {
    const match = suffix.exec(file);
    if (!match || (filter.fingerprint && match[1] !== filter.fingerprint)) continue;
    const ref = file.slice(0, match.index);
    if ((!folder && path.resolve(ref) !== path.resolve(target)) || !fs.existsSync(ref)) continue;
    const report = readReport(file);
    if (
      report.key !== (match[2] ?? match[1]) ||
      (filter.key && report.key !== filter.key) ||
      (filter.preset && report.preset !== filter.preset) ||
      (filter.action && filter.action.toLowerCase() !== report.action?.toLowerCase())
    )
      continue;
    if (!fingerprints.has(ref)) fingerprints.set(ref, (await describeFile(ref)).sha256);
    if (report.sha256 === fingerprints.get(ref))
      result.push({ ref, name: path.basename(ref), run: report });
  }
  return result.sort((a, b) => b.run.created_at.localeCompare(a.run.created_at));
}
