import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { run } from "../../agent/run-state.js";
import { ValidationError } from "../../core/errors.js";
import { fetchJson } from "../../core/fetch-json.js";
import { getOutputDir } from "../../core/output-dir.js";
import { describeFile, uploadLocalFile } from "../../media-library/file-upload.js";
import { decisionMediaInfo } from "../../providers/gemini/decisions-media.js";
import {
  DECISIONS_URL,
  DEFAULT_DECISION_MODEL,
  type DecisionQuestion,
  validateDecisionResolution,
} from "../../providers/gemini/decisions.js";
import { requireGeminiKeys } from "../../providers/gemini/key-pool.js";
import { assertUploadable } from "../../video-analysis/save-to-library.js";
import { frameRubric } from "../../video-qa/hybrid-settings.js";
import { RUBRIC_VERSION, filmQuestions, judgeVideo } from "../../video-qa/judge.js";
import { type Evidence, detailLevel, selectFootage, summarize } from "../../video-qa/selection.js";
import { KEY, validateAction } from "../../video-qa/validation.js";
import { validateProject } from "../agent/history-sync.js";
import { URL_OPTION, connect } from "../library/library-client.js";
import { localReports, readReport, writeReport } from "./qa-files.js";

interface JudgeCli {
  model: string;
  preset: string;
  rubric?: string;
  rubricJson?: string;
  prompt?: string;
  action?: string;
  reference?: string[];
  storyboard?: string;
  resolution: string;
  windowSeconds: string;
  adaptive?: boolean;
  hybrid?: boolean;
  frameQuestions?: string;
  refresh?: boolean;
  save?: boolean;
  url?: string;
  project?: string;
  detail?: string;
}
function output(value: unknown) {
  console.log(JSON.stringify(value, null, run.json ? undefined : 2));
}
async function judge(file: string, opts: JudgeCli, defects: boolean) {
  const { model, preset, prompt, resolution } = opts;
  if (model !== DEFAULT_DECISION_MODEL) throw new ValidationError("Film QA uses gemini-decision-2");
  validateDecisionResolution(resolution);
  const action = opts.action === undefined ? undefined : validateAction(opts.action);
  const adaptive = defects || !!opts.adaptive;
  const detail = detailLevel(opts.detail);
  const windowSeconds = Number(opts.windowSeconds);
  if (!(windowSeconds >= 0.25 && windowSeconds <= 30))
    throw new ValidationError("--window-seconds must be 0.25 to 30");
  const references = [...(opts.reference ?? []), ...(opts.storyboard ? [opts.storyboard] : [])];
  if (opts.rubric && opts.rubricJson) throw new ValidationError("Supply one rubric");
  let custom: Record<string, DecisionQuestion> | undefined;
  if (opts.rubricJson !== undefined || (opts.rubric !== undefined && !run.dryRun)) {
    try {
      custom = JSON.parse(opts.rubricJson ?? fs.readFileSync(opts.rubric as string, "utf8"));
    } catch {
      throw new ValidationError("Provide a readable JSON rubric");
    }
    if (!custom) throw new ValidationError("Expected a rubric object");
  }
  const { hybrid, frameQuestions } = opts;
  const settings = {
    model,
    preset,
    prompt,
    action,
    resolution,
    windowSeconds,
    adaptive,
    custom,
    hybrid,
    frameQuestions,
  };
  const questions = run.dryRun && opts.rubric ? "<local rubric>" : filmQuestions(settings);
  if (!(run.dryRun && opts.rubric && hybrid)) frameRubric(hybrid, frameQuestions, custom);
  if (run.dryRun) {
    await fetchJson({
      url: DECISIONS_URL,
      method: "POST",
      headers: { "x-goog-api-key": requireGeminiKeys()[0]?.value ?? "" },
      body: {
        model,
        questions,
        input: [file, ...references].map((f) => decisionMediaInfo(f, resolution)),
        windowSeconds,
        adaptive,
        hybrid,
        frameQuestions,
      },
    });
    return;
  }
  const project = validateProject(opts.project);
  const library = opts.save ? connect(opts, "library:write") : undefined;
  const source = await describeFile(file);
  if (library) assertUploadable(file, source.bytes);
  const fingerprints = await Promise.all(
    references.map(async (f) => (await describeFile(f)).sha256),
  );
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({ settings, version: RUBRIC_VERSION, source: source.sha256, fingerprints }),
    )
    .digest("hex");
  const hosted = process.env.MULTIX_JOB_OUTPUT === "1";
  const prior =
    hosted || opts.refresh ? undefined : (await localReports(file, { fingerprint }))[0]?.run;
  // A forced rerun must not overwrite the prior judgement, locally or on D1.
  const key =
    prior?.key ??
    (opts.refresh || hosted
      ? createHash("sha256")
          .update(fingerprint + randomUUID())
          .digest("hex")
      : fingerprint);
  const report =
    prior ??
    (await judgeVideo({
      ...settings,
      file,
      apiKey: requireGeminiKeys()[0]?.value ?? "",
      references,
      key,
      sha256: source.sha256,
      maxCostUsd: run.maxCost,
    }));
  const sidecar = hosted
    ? path.join(getOutputDir(), "video-qa.json")
    : `${file}.${fingerprint}${key === fingerprint ? "" : `.${key}`}.qa.json`;
  if (!prior) {
    if (report.hybrid) run.filmCostUsd = report.hybrid.total_cost_usd;
    if ((await describeFile(file)).sha256 !== source.sha256)
      throw new ValidationError("Video changed during QA");
    for (const [index, reference] of references.entries()) {
      if ((await describeFile(reference)).sha256 !== fingerprints[index])
        throw new ValidationError("A reference changed during QA");
    }
    writeReport(sidecar, report);
  }
  let saved: { id: string; version: number; key: string } | undefined;
  if (library) {
    if (prior && (await describeFile(file)).sha256 !== report.sha256)
      throw new ValidationError("Video changed during QA");
    const { asset } = await uploadLocalFile(
      library,
      { ...source, path: file, name: path.basename(file) },
      { source: "uploaded", project },
    );
    saved = await library.analyses.saveQa(asset.id, report, String(asset.version));
  }
  output({
    sidecar: hosted ? "video-qa.json" : sidecar,
    cached: !!prior,
    saved,
    qa: summarize(report, detail),
  });
}
export interface SelectionOptions {
  url?: string;
  project?: string;
  action?: string;
  preset?: string;
  key?: string;
  version?: string;
  limit?: string;
  top?: string;
  minSeconds?: string;
  handleFrames?: string;
  planner?: boolean;
  cursor?: string;
}
export async function selectQa(
  op: "search" | "rank" | "salvage",
  target: string | undefined,
  opts: SelectionOptions,
) {
  const { project, preset, key, version, cursor, limit, top, minSeconds, handleFrames, planner } =
    opts;
  const action = opts.action === undefined ? undefined : validateAction(opts.action);
  if (op === "search" && !action)
    throw new ValidationError("Supply an observed action for --verified");
  if (target && fs.existsSync(target)) {
    if (project || cursor || version)
      throw new ValidationError("Project, cursor and version require a library");
    const files = new Map<string, Evidence>();
    for (const entry of await localReports(target, { action, preset, key })) {
      if (!files.has(entry.ref)) files.set(entry.ref, entry);
    }
    output(
      selectFootage([...files.values()], op, {
        min_seconds: Number(minSeconds ?? 0),
        top: Number(top ?? limit ?? 20),
        handle_frames: handleFrames === undefined ? undefined : Number(handleFrames),
        verified: !!action,
        planner,
      }),
    );
    return;
  }
  const page = await connect(opts, "library:read").analyses.selectQa({
    id: target,
    op,
    action,
    project,
    preset,
    version,
    key,
    cursor,
    limit,
    top,
    min_seconds: minSeconds,
    handle_frames: handleFrames,
    planner: planner ? "true" : undefined,
  });
  output(page);
}

export function registerQaCommands(video: Command) {
  for (const op of ["judge", "defects"] as const) {
    video
      .command(`${op} <video>`)
      .description(
        op === "judge"
          ? "Score time ranges with Gemini Decisions (paid)"
          : "Inspect suspect ranges with an adaptive frame pass (paid)",
      )
      .option("--model <id>", "Film QA model", DEFAULT_DECISION_MODEL)
      .option("--preset <name>", "Film QA preset", "cinematic")
      .option("--rubric <file>", "Additional Decisions questions in local JSON")
      .option("--rubric-json <json>", "Additional Decisions questions inline")
      .option("--reference <files...>", "Reference images or PDFs")
      .option("--storyboard <file>", "Storyboard image or PDF")
      .option("--prompt <brief>", "What should happen in this shot")
      .option("--action <text>", "Check an exact action for verified search")
      .option("--resolution <level>", "low, medium, high", "medium")
      .option("--window-seconds <n>", "Coarse window length in seconds", "2")
      .option("--hybrid", "Check FFmpeg events and ask Helium to review uncertain frames")
      .option(
        "--frame-questions <ids>",
        "Comma-separated custom choice IDs to judge on individual midpoint frames with --hybrid",
      )
      .option("--adaptive", "Recheck suspicious windows at higher temporal resolution")
      .option("--save", "Save this video and QA to the library")
      .option("--refresh", "New paid evaluation, preserving the previous record")
      .option("--project <name>", "Project for --save")
      .option("--detail <level>", "compact, standard or full")
      .option(...URL_OPTION)
      .action((file, opts) => judge(file, opts, op === "defects"));
  }
  video
    .command("qa-save <report>")
    .description("Attach a QA JSON report to a matching video version")
    .requiredOption("--id <id>", "Library video id or pinned ref")
    .option("--version <n>", "Specific version")
    .option(...URL_OPTION)
    .action(async (file, opts) => {
      const report = readReport(file);
      output(await connect(opts, "library:write").analyses.saveQa(opts.id, report, opts.version));
    });
  video
    .command("qa-history <video>")
    .description("Read local or library QA history without running a model")
    .option("--version <n>", "Specific version")
    .option("--key <digest>", "Specific judgement")
    .option("--limit <n>", "Number of runs, 1 to 20")
    .option("--detail <level>", "compact, standard or full")
    .option(...URL_OPTION)
    .action(async (target, opts) => {
      const detail = detailLevel(opts.detail);
      const { key, version, limit } = opts;
      if (key && !KEY.test(key)) throw new ValidationError("Invalid key");
      if (fs.existsSync(target)) {
        const n = Number(limit ?? 5);
        if (version || !Number.isInteger(n) || n < 1 || n > 20)
          throw new ValidationError("Local history accepts a limit of 1 to 20, no version");
        const entries = await localReports(target, { key });
        output({ ref: target, runs: entries.slice(0, n).map((e) => summarize(e.run, detail)) });
      } else
        output(
          await connect(opts, "library:read").analyses.qaHistory(target, {
            key,
            version,
            limit,
            detail,
          }),
        );
    });
  for (const op of ["rank", "salvage"] as const) {
    video
      .command(`${op} [target]`)
      .description("Select reusable footage from a file, folder or library")
      .option("--action <text>", "Require observed action")
      .option("--preset <name>", "QA preset")
      .option("--top <n>", "Maximum results")
      .option("--min-seconds <n>", "Minimum usable duration")
      .option("--handle-frames <n>", "Trim this many frames at unsafe edges")
      .option("--planner", "Also export planner takes")
      .option("--project <name>", "Library project")
      .option("--key <digest>", "Specific judgement")
      .option("--version <n>", "Specific version")
      .option("--limit <n>", "Videos per library page, up to 20")
      .option("--cursor <cursor>", "Next library page")
      .option(...URL_OPTION)
      .action((target, opts) => selectQa(op, target, opts));
  }
}
