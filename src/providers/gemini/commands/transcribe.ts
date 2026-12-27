/**
 * multix gemini transcribe — transcribe audio/video files with Gemini.
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { ValidationError } from "../../../core/errors.js";
import { FILES_API_MAX_BYTES } from "../../../core/limits.js";
import { createLogger } from "../../../core/logger.js";
import { type FileInput, labelError } from "../../../core/stdin-file.js";
import { type ContentPart, extractText, generateContent } from "../client.js";
import { withGeminiKey } from "../key-pool.js";
import {
  inlinePart,
  resolveGeminiInputs,
  shouldUseFileApi,
  uploadLocalFile,
} from "../local-files.js";
import { ANALYSIS_MODEL_DEFAULT, getDefaultModel } from "../models.js";
import { formatResults } from "../result-formatter.js";
import type { AnalysisResult, OutputFormat } from "../result-formatter.js";
import { getMimeType } from "../task-resolver.js";
import {
  GEMINI_LIVE_TRANSCRIBE_MODELS,
  GEMINI_TRANSCRIBE_MODEL,
  extractTranscription,
} from "../transcription.js";

const TRANSCRIBE_MODEL_HELP = `Gemini model: ${ANALYSIS_MODEL_DEFAULT} (default), ${GEMINI_TRANSCRIBE_MODEL} (recorded audio with word timestamps in --format json)`;

function recordingMimeType(input: FileInput): string {
  const file = fs.statSync(input.path);
  if (!file.isFile() || !file.size) {
    throw new ValidationError(`Expected a non-empty audio file: ${input.label}`);
  }
  if (file.size > FILES_API_MAX_BYTES) {
    throw new ValidationError(
      `Audio file exceeds the Gemini Files API limit of 2 GB: ${input.label}`,
    );
  }
  // The dedicated model names M4A differently from the general multimodal API.
  const ext = path.extname(input.path).toLowerCase();
  if (ext === ".m4a") return "audio/m4a";
  if (ext === ".opus") return "audio/opus";
  const mimeType = getMimeType(input.path);
  if (!mimeType.startsWith("audio/")) {
    throw new ValidationError(
      `${GEMINI_TRANSCRIBE_MODEL} requires recorded audio (MP3, WAV, AAC, FLAC, OGG, AIFF, M4A or Opus). For video use --model ${ANALYSIS_MODEL_DEFAULT}. Unsupported file: ${input.label}`,
    );
  }
  return mimeType;
}

export function registerTranscribeCommand(parent: Command): void {
  parent
    .command("transcribe")
    .description("Transcribe audio or video files with Gemini")
    .requiredOption(
      "--files <paths...>",
      "Audio/video file paths to transcribe (use - to read piped stdin)",
    )
    .option("--stdin-ext <ext>", "Extension for piped stdin when auto-detection fails (e.g. mp3)")
    .option(
      "--prompt <text>",
      "Prompt for multimodal models only",
      "Generate a transcript with timestamps",
    )
    .option("--model <id>", TRANSCRIBE_MODEL_HELP)
    .option("--format <fmt>", "Output format: text|json|csv|markdown", "text")
    .option("--output <path>", "Write results to file")
    .option("-v, --verbose", "Verbose logging")
    .action(
      async (
        opts: {
          files: string[];
          stdinExt?: string;
          prompt: string;
          model?: string;
          format: OutputFormat;
          output?: string;
          verbose?: boolean;
        },
        cmd: Command,
      ) => {
        const logger = createLogger({ verbose: opts.verbose ?? false });
        const model = (opts.model ?? getDefaultModel("transcribe")).replace(/^models\//, "");
        const dedicated = model === GEMINI_TRANSCRIBE_MODEL;
        if (dedicated && cmd.getOptionValueSource("prompt") === "cli") {
          throw new ValidationError(
            `${model} only accepts audio. Remove --prompt or use --model ${ANALYSIS_MODEL_DEFAULT}.`,
          );
        }
        if (GEMINI_LIVE_TRANSCRIBE_MODELS.includes(model)) {
          throw new ValidationError(
            `${model} requires the Live API. For files use --model ${GEMINI_TRANSCRIBE_MODEL}.`,
          );
        }

        const { inputs, cleanup } = await resolveGeminiInputs(opts.files, {
          stdinExt: opts.stdinExt,
        });

        const results: AnalysisResult[] = [];
        try {
          // Check every input before paying for the first file in a mixed batch.
          const mimeTypes = dedicated ? inputs.map(recordingMimeType) : [];
          for (const [i, input] of inputs.entries()) {
            const { path: filePath, label } = input;
            const mimeType = mimeTypes[i];
            logger.debug(`[${i + 1}/${inputs.length}] Transcribing: ${label}`);

            try {
              // One key per file: an uploaded file only exists for the key that uploaded it.
              const resp = await withGeminiKey(
                async (apiKey) => {
                  let media: ContentPart;

                  if (shouldUseFileApi(filePath)) {
                    logger.debug("File >20MB — using Files API");
                    const ref = await uploadLocalFile(filePath, { logger, apiKey, mimeType });
                    media = { fileData: { mimeType: ref.mimeType, fileUri: ref.uri } };
                  } else {
                    media = inlinePart(filePath, mimeType);
                  }

                  return generateContent(
                    {
                      model,
                      contents: [{ parts: dedicated ? [media] : [{ text: opts.prompt }, media] }],
                      generationConfig: dedicated
                        ? { audioTranscriptionConfig: { wordTimestamp: true } }
                        : undefined,
                    },
                    { apiKey, timeoutMs: dedicated ? 600_000 : undefined },
                  );
                },
                { logger },
              );

              results.push({
                file: label,
                status: "success",
                ...(dedicated
                  ? extractTranscription(resp, opts.format === "json")
                  : { response: extractText(resp) }),
              });
            } catch (e) {
              const msg = labelError(e instanceof Error ? e.message : String(e), input);
              logger.error(`Failed: ${label} — ${msg}`);
              results.push({ file: label, status: "error", error: msg });
            }
          }

          formatResults(results, opts.format, opts.output);
        } finally {
          cleanup();
        }

        const failed = results.filter((r) => r.status === "error").length;
        if (failed > 0) process.exit(1);
      },
    );
}
