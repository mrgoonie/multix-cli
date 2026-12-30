/**
 * `multix video`: what generated videos show second by second, so that the
 * good ranges of a flawed clip can be found and cut out again.
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { run } from "../../agent/run-state.js";
import { ProviderError, ValidationError } from "../../core/errors.js";
import { createLogger } from "../../core/logger.js";
import { describeFile } from "../../media-library/file-upload.js";
import { requireGeminiKeys } from "../../providers/gemini/key-pool.js";
import {
  type Analysis,
  type Generation,
  VERDICTS,
  type Verdict,
  parseGeneration,
} from "../../video-analysis/analysis-document.js";
import {
  SIDECAR_SUFFIX,
  analyzeVideoFile,
  assertVideo,
  readSidecar,
  sidecarPath,
  writeSidecar,
} from "../../video-analysis/analyze-file.js";
import { generationFromHistory } from "../../video-analysis/generation-from-history.js";
import {
  REVIEW_FPS_DEFAULT,
  REVIEW_FPS_MAX,
  REVIEW_MODEL_DEFAULT,
} from "../../video-analysis/review-request.js";
import { assertUploadable, saveToLibrary } from "../../video-analysis/save-to-library.js";
import { matchesSegment } from "../../video-analysis/segment-match.js";
import { validateProject } from "../agent/history-sync.js";
import { URL_OPTION, connect, print } from "../library/library-client.js";

import { type SelectionOptions, registerQaCommands, selectQa } from "./qa.js";

interface AnalyzeCliOptions {
  prompt?: string;
  promptFile?: string;
  genProvider?: string;
  genModel?: string;
  param?: string[];
  jobId?: string;
  model: string;
  fps: string;
  language: string;
  save?: boolean;
  project?: string;
  url?: string;
  verbose?: boolean;
}

const clock = (seconds: number): string => seconds.toFixed(2);

function parseParams(pairs: string[] = []): Record<string, string> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf("=");
      if (at < 1) throw new ValidationError(`--param must be name=value, got "${pair}"`);
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
}

function parseFps(value: string): number {
  const fps = Number(value);
  if (!Number.isFinite(fps) || fps <= 0 || fps > REVIEW_FPS_MAX) {
    throw new ValidationError(`--fps must be above 0 and at most ${REVIEW_FPS_MAX}`);
  }
  return fps;
}

/** What the options say, over what the run history knows about a file multix made. */
function generationFor(video: string, sha256: string, opts: AnalyzeCliOptions): Generation {
  const known = generationFromHistory(video, sha256);
  const prompt = opts.promptFile ? fs.readFileSync(opts.promptFile, "utf8") : opts.prompt;
  return parseGeneration({
    provider: opts.genProvider ?? known?.provider,
    model: opts.genModel ?? known?.model,
    prompt: prompt ?? known?.prompt,
    params: { ...known?.params, ...parseParams(opts.param) },
    job_id: opts.jobId ?? known?.job_id,
  });
}

const segmentLine = (s: Analysis["segments"][number]): string =>
  `  ${clock(s.start_s)}-${clock(s.end_s)}  ${s.verdict.padEnd(5)}  ${s.description}${
    s.issues.length ? `  [${s.issues.map((i) => `${i.type}: ${i.note}`).join("; ")}]` : ""
  }`;

async function analyze(videos: string[], opts: AnalyzeCliOptions): Promise<void> {
  const fps = parseFps(opts.fps);
  const project = validateProject(opts.project);
  // Everything that can be refused is refused before the first paid request.
  for (const video of videos) assertVideo(video);
  const prepared = [];
  for (const video of videos) {
    const { sha256, bytes } = await describeFile(video);
    if (opts.save) assertUploadable(video, bytes);
    prepared.push({ video, generation: generationFor(video, sha256, opts) });
  }
  requireGeminiKeys();
  const library = opts.save ? connect(opts, "library:write") : null;
  const logger = createLogger({ verbose: opts.verbose ?? false });

  const results = [];
  const unsaved: string[] = [];
  for (const { video, generation } of prepared) {
    const analysis = await analyzeVideoFile(video, {
      generation,
      model: opts.model,
      fps,
      language: opts.language,
      logger,
    });
    const sidecar = await writeSidecar(video, analysis);
    // The sidecar is on disk first, so a failed upload costs no second analysis.
    let ref: string | null = null;
    if (library) {
      try {
        ref = await saveToLibrary(library, video, analysis, project);
      } catch (error) {
        unsaved.push(`${video}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    results.push({ video, sidecar, ref, analysis });
    if (!run.json) {
      console.log(`${video}\n${analysis.summary}`);
      for (const s of analysis.segments) console.log(segmentLine(s));
      console.log(`Saved ${sidecar}${ref ? ` and ${ref}` : ""}`);
    }
  }
  if (unsaved.length) {
    throw new ProviderError(
      `Analyzed, but not saved to the library (send later with multix video save): ${unsaved.join("; ")}`,
      "multix",
    );
  }
  if (run.json) console.log(JSON.stringify({ videos: results }));
}

async function save(sidecars: string[], opts: { project?: string; url?: string }): Promise<void> {
  const project = validateProject(opts.project);
  const read = sidecars.map((file) => readSidecar(file));
  for (const { video, sha256 } of read) {
    assertVideo(video);
    const now = await describeFile(video);
    assertUploadable(video, now.bytes);
    if (sha256 && sha256 !== now.sha256) {
      throw new ValidationError(`${video} changed since it was analyzed; analyze it again`);
    }
  }
  const library = connect(opts, "library:write");
  const saved = [];
  for (const { video, analysis } of read) {
    const ref = await saveToLibrary(library, video, analysis, project);
    saved.push({ video, ref });
    if (!run.json) console.log(`${ref}  ${video}`);
  }
  if (run.json) console.log(JSON.stringify({ videos: saved }));
}

interface SearchCliOptions extends SelectionOptions {
  verified?: boolean;
  verdict?: string;
  minSeconds?: string;
  provider?: string;
  genModel?: string;
  project?: string;
  local?: string;
  limit?: string;
  cursor?: string;
  url?: string;
}

function parseVerdicts(value: string | undefined): Verdict[] | undefined {
  if (!value) return undefined;
  const names = value.split(",").map((name) => name.trim()) as Verdict[];
  if (names.some((name) => !VERDICTS.includes(name))) {
    throw new ValidationError(`--verdict must be of: ${VERDICTS.join(", ")}`);
  }
  return names;
}

/** Sidecars under a folder; folders that start with a dot and node_modules are left out. */
function findSidecars(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const skip = entry.name.startsWith(".") || entry.name === "node_modules";
      return skip ? [] : findSidecars(full);
    }
    return entry.name.endsWith(SIDECAR_SUFFIX) ? [full] : [];
  });
}

function searchLocal(q: string, opts: SearchCliOptions): void {
  if (opts.project || opts.cursor) {
    throw new ValidationError("--project and --cursor search the library, not --local");
  }
  const dir = opts.local as string;
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new ValidationError(`Not a folder: ${dir}`);
  }
  const query = {
    q,
    verdicts: parseVerdicts(opts.verdict),
    minSeconds: opts.minSeconds ? Number(opts.minSeconds) : undefined,
  };
  const limit = Number(opts.limit ?? 50);
  const found = [];
  const unreadable = [];
  for (const sidecar of findSidecars(dir).sort()) {
    let read: ReturnType<typeof readSidecar>;
    try {
      read = readSidecar(sidecar);
    } catch {
      unreadable.push(sidecar);
      continue;
    }
    const { video, analysis } = read;
    const { provider, model, prompt } = analysis.generation;
    if (opts.provider && provider !== opts.provider) continue;
    if (opts.genModel && model !== opts.genModel) continue;
    const context = `${path.basename(video)} ${prompt ?? ""}`;
    for (const segment of analysis.segments) {
      if (matchesSegment(segment, query, context)) {
        found.push({ video, provider, model, ...segment });
      }
    }
  }
  const segments = found.slice(0, limit);
  print({ segments, total: found.length, unreadable }, [
    ...segments.map((s) => `${s.video}${segmentLine(s)}`),
    ...(segments.length ? [] : ["No ranges found."]),
    ...(found.length > limit ? [`${found.length - limit} more: raise --limit`] : []),
    ...unreadable.map((file) => `Cannot read ${file}`),
  ]);
}

async function search(words: string[], opts: SearchCliOptions): Promise<void> {
  const q = words.join(" ");
  if (opts.verified) {
    if (opts.verdict || opts.provider || opts.genModel)
      throw new ValidationError(
        "--verified selects Decisions QA. Use --preset or --project to filter",
      );
    return selectQa("search", opts.local, { ...opts, action: opts.action ?? q });
  }
  if (opts.action || opts.preset || opts.planner || opts.top || opts.handleFrames)
    throw new ValidationError("Use --verified for Decisions QA");
  if (opts.local) return searchLocal(q, opts);
  parseVerdicts(opts.verdict);
  const page = await connect(opts, "library:read").analyses.search({
    q,
    verdict: opts.verdict,
    min_seconds: opts.minSeconds,
    provider: opts.provider,
    model: opts.genModel,
    project: opts.project,
    limit: opts.limit,
    cursor: opts.cursor,
  });
  print(page, [
    ...page.segments.map((s) => `${s.ref}  ${s.name}${segmentLine(s)}`),
    ...(page.segments.length ? [] : ["No ranges found."]),
    ...(page.next_cursor ? [`More: add --cursor ${page.next_cursor}`] : []),
  ]);
}

async function show(target: string, opts: { url?: string }): Promise<void> {
  let analysis: Analysis;
  if (fs.existsSync(target)) {
    const file = target.endsWith(SIDECAR_SUFFIX) ? target : sidecarPath(target);
    ({ analysis } = readSidecar(file));
  } else {
    analysis = await connect(opts, "library:read").analyses.get(target);
  }
  print(analysis, [analysis.summary, ...analysis.segments.map(segmentLine)]);
}

export function registerVideoCommands(program: Command): void {
  const video = program
    .command("video")
    .description("Analyze generated videos and find reusable time ranges in them");

  registerQaCommands(video);
  video
    .command("analyze <videos...>")
    .description(
      "Judge a video range by range with Gemini and write <video>.analysis.json beside it (paid)",
    )
    .option("--prompt <text>", "Prompt the video was made from (default: from multix history)")
    .option("--prompt-file <path>", "Read that prompt from a file")
    .option("--gen-provider <name>", "Provider that made the video, e.g. kling")
    .option("--gen-model <id>", "Model that made the video")
    .option("--param <name=value...>", "Other settings it was made with")
    .option("--job-id <id>", "Job or task id of the provider")
    .option("--model <id>", "Gemini model that analyzes", REVIEW_MODEL_DEFAULT)
    .option(
      "--fps <n>",
      `Frames per second it looks at, up to ${REVIEW_FPS_MAX}`,
      `${REVIEW_FPS_DEFAULT}`,
    )
    .option("--language <name>", "Language of the descriptions and notes", "English")
    .option("--save", "Also upload the video and keep the analysis in your media library")
    .option("--project <label>", "With --save: project label of the file")
    .option(...URL_OPTION)
    .option("-v, --verbose", "Verbose logging")
    .action(analyze);

  video
    .command("save <analyses...>")
    .description("Upload analyzed videos and their .analysis.json files to your media library")
    .option("--project <label>", "Project label of the files")
    .option(...URL_OPTION)
    .action(save);

  video
    .command("search [words...]")
    .description("Find time ranges by what they show, in your media library or in a folder")
    .option("--verified", "Only spans with a positively observed action in Decisions QA")
    .option("--action <text>", "Exact action previously checked")
    .option("--preset <name>", "Filter by QA preset")
    .option("--planner", "Include planner takes")
    .option("--top <n>", "Maximum matching spans")
    .option("--handle-frames <n>", "Trim unsafe boundaries by this many frames")
    .option("--verdict <list>", "pass, minor and/or fail, separated by commas")
    .option("--min-seconds <n>", "Ranges at least this long")
    .option("--provider <name>", "Provider that made the video")
    .option("--gen-model <id>", "Model that made the video")
    .option("--project <name>", "Project id or name (library only)")
    .option("--local <dir>", "Search the .analysis.json files under this folder; sends nothing")
    .option("--limit <n>", "Ranges to show (default 50)")
    .option("--cursor <cursor>", "next_cursor of the previous page (library only)")
    .option(...URL_OPTION)
    .action(search);

  video
    .command("show <video>")
    .description("Show one analysis: a local video or .analysis.json, or a library file id")
    .option(...URL_OPTION)
    .action(show);
}
