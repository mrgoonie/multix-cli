/** One request evaluates all questions against the same ordered inputs. */
import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { run } from "../../../agent/run-state.js";
import { ValidationError } from "../../../core/errors.js";
import { fetchJson } from "../../../core/fetch-json.js";
import { createLogger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { outputStamp } from "../../../core/output-name.js";
import { decisionMedia, decisionMediaInfo, validateDecisionFile } from "../decisions-media.js";
import {
  DECISIONS_URL,
  DECISION_MODELS,
  DEFAULT_DECISION_MODEL,
  type DecisionInput,
  type DecisionQuestion,
  type DecisionResolution,
  decide,
  validateDecisionModel,
  validateDecisionQuestions,
  validateDecisionResolution,
} from "../decisions.js";
import { withGeminiKey } from "../key-pool.js";
import { INLINE_MAX_BYTES } from "../local-files.js";

interface DecideOptions {
  model: string;
  text?: string;
  files?: string[];
  questions: string;
  resolution: DecisionResolution;
  output?: string;
  verbose?: boolean;
}

function parseQuestions(raw: string): Record<string, DecisionQuestion> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    throw new ValidationError("--questions must contain a JSON object keyed by question ID");
  }
  validateDecisionQuestions(parsed);
  return parsed;
}

async function runDecision(opts: DecideOptions): Promise<void> {
  const { model, files = [], text, resolution } = opts;
  validateDecisionModel(model);
  validateDecisionResolution(resolution);
  if (!text?.trim() && !files.length) throw new ValidationError("Provide --text or --files");
  const raw = opts.questions.trim();
  const inline = raw.startsWith("{") ? parseQuestions(raw) : undefined;
  if (!inline && (path.extname(raw).toLowerCase() !== ".json" || /^[a-z]+:\/\//i.test(raw))) {
    throw new ValidationError("--questions expects an inline JSON object or a local .json file");
  }
  const context: DecisionInput[] = text?.trim() ? [{ type: "text", text }] : [];
  // The agent runtime intercepts this preview before network I/O. Never read file
  // contents into a dry-run report, including questions from a local JSON file.
  if (run.dryRun && (files.length || !inline)) {
    const media = files.map((file) => decisionMediaInfo(file, resolution));
    await withGeminiKey((apiKey) =>
      fetchJson({
        url: DECISIONS_URL,
        method: "POST",
        headers: { "x-goog-api-key": apiKey },
        body: { model, input: [...context, ...media], questions: inline ?? "<local JSON file>" },
      }),
    );
    return;
  }
  const questions = inline ?? parseQuestions(fs.readFileSync(raw, "utf8"));
  const sizes = files.map(validateDecisionFile);
  const logger = createLogger({ verbose: !!opts.verbose, stderr: true });
  const result = await withGeminiKey(
    async (apiKey) => {
      const input = [...context];
      // Bound total inline bytes, including when many small files share one request.
      let remaining = INLINE_MAX_BYTES;
      for (const [index, file] of files.entries()) {
        const part = await decisionMedia(file, apiKey, resolution, remaining);
        input.push(part);
        if (part.type !== "text" && part.data) remaining -= sizes[index] ?? 0;
      }
      return decide({ model, questions, input, apiKey });
    },
    { logger },
  );
  const json = JSON.stringify(result);
  // Jobs collect the output directory even when their stdout preview is truncated.
  const output =
    opts.output ??
    (process.env.MULTIX_JOB_OUTPUT === "1"
      ? path.join(getOutputDir(), `gemini_decisions_${outputStamp()}.json`)
      : undefined);
  if (output) {
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    fs.writeFileSync(output, `${json}\n`);
  }
  console.log(json);
}

export function registerDecideCommand(parent: Command): void {
  parent
    .command("decide")
    .description(
      "Evaluate typed questions against shared inputs and return JSON answers, usage and list-price cost",
    )
    .option("--text <str>", "Shared text or serialized JSON (alone or before the files)")
    .option("--files <paths...>", "Ordered local images, audio, videos or PDFs")
    .requiredOption(
      "--questions <json>",
      "Inline JSON or local JSON file mapping IDs to {type, instructions, criteria} (noul, choice or score)",
    )
    .option(
      "--model <id>",
      `Decisions model: ${DECISION_MODELS.join(" or ")}`,
      DEFAULT_DECISION_MODEL,
    )
    .option("--resolution <level>", "Image, video and PDF detail: low, medium or high", "medium")
    .option("--output <path>", "Also save the result JSON to this file")
    .option("-v, --verbose", "Verbose logging on stderr")
    .action(runDecision);
}
