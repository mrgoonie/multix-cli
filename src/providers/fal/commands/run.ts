/**
 * multix fal run <model> — generic runner for any fal.ai model.
 * Submits, polls to completion, then prints or downloads any media URLs found
 * in the result payload. `--file field=path` uploads local media to fal
 * storage first and puts its URL in the input; `--detach` returns as soon as
 * fal has queued the job, printing a receipt for `fal status` / `fal result`.
 * `--detach` and `--receipt` save that receipt to disk (see request-receipt.ts).
 */

import path from "node:path";
import type { Command } from "commander";
import { run } from "../../../agent/run-state.js";
import { assertFalKlingInput, klingPreviewRun } from "../../../budget/kling-preview-cost.js";
import { checkModelInput, findModelCapability } from "../../../capabilities/model-registry.js";
import { ValidationError } from "../../../core/errors.js";
import { type Logger, createLogger } from "../../../core/logger.js";
import { getOutputDir } from "../../../core/output-dir.js";
import { createFalClient, requireFalKey } from "../client.js";
import { applyFileFlags, parseFileFlags, previewReferenceFiles } from "../local-files.js";
import {
  type FalReceipt,
  buildReceipt,
  persistReceipt,
  resumeCommand,
} from "../request-receipt.js";
import {
  downloadResultMedia,
  extractMediaUrls,
  parseInputArg,
  printFalDownloads,
  submitFalRequest,
  waitForFalResult,
} from "../run-helpers.js";
import type { FalSubmitResponse } from "../types.js";

interface RunFlags {
  input?: string;
  file: string[];
  detach?: boolean;
  receipt?: string;
  download: boolean;
  outputDir?: string;
  waitTimeout: string;
  verbose?: boolean;
}

const collect = (value: string, previous: string[]) => [...previous, value];

/**
 * For a model in the verified registry, warn about input fields its schema
 * does not have, missing required ones and values outside its listed choices.
 * Warnings only: fal itself validates, and its schema may have grown since.
 */
function warnOnModelInput(model: string, input: Record<string, unknown>, logger: Logger): void {
  const cap = findModelCapability(model, "fal");
  if (!cap) return;
  const check = checkModelInput(cap, input);
  const inspect = `see multix models --model ${model}`;
  if (check.unsupported.length) {
    logger.warn(`${model} does not take: ${check.unsupported.join(", ")} (${inspect})`);
  }
  if (check.missing.length) logger.warn(`${model} needs: ${check.missing.join(", ")} (${inspect})`);
  for (const bad of check.invalid) {
    logger.warn(
      `${model} ${bad.field}=${JSON.stringify(bad.value)} is not one of its listed values (${inspect})`,
    );
  }
}

export function registerFalRunCommand(parent: Command): void {
  parent
    .command("run <model>")
    .description("Run any fal.ai model by id (e.g. fal-ai/flux/schnell)")
    .option("--input <json>", "JSON input, or @path/to/file.json")
    .option(
      "--file <field=path>",
      "Upload a local media file to fal storage and set its URL at this input field (repeatable; field[]=path appends)",
      collect,
      [],
    )
    .option("--detach", "Return after fal queues the job; print a receipt instead of waiting")
    .option(
      "--receipt <path>",
      "Save the request receipt to this file (--detach saves to ~/.multix/fal/requests/ by default)",
    )
    .option("--no-download", "Skip downloading media; print result JSON only")
    .option(
      "--output-dir <dir>",
      "Download media here (default MULTIX_OUTPUT_DIR or ./multix-output)",
    )
    .option("--wait-timeout <ms>", "Polling timeout in milliseconds", "480000")
    .option("-v, --verbose", "Verbose logging")
    .action(async (model: string, opts: RunFlags) => {
      // stdout carries only the result (JSON, receipt or saved paths); progress goes to stderr.
      const logger = createLogger({ verbose: opts.verbose ?? false, stderr: true });
      if (opts.input === undefined && opts.file.length === 0) {
        throw new ValidationError("Provide --input <json> and/or --file <field=path>");
      }
      let input = opts.input === undefined ? {} : parseInputArg(opts.input);
      const fileFlags = parseFileFlags(opts.file);
      const kling = klingPreviewRun("fal run", model);
      const refs = kling?.operation === "reference-to-video";
      if (kling) {
        const preview =
          refs && fileFlags.length ? await previewReferenceFiles(input, fileFlags) : input;
        assertFalKlingInput(kling, preview);
        if (refs && run.dryRun) input = preview;
        if (kling.operation === "draft-completion") {
          if (fileFlags.length) throw new ValidationError("Draft completion accepts only draft_id");
          input = { draft_id: input.draft_id };
        } else if (!refs && fileFlags.some((f) => f.field[0] === "image_urls")) {
          throw new ValidationError("Use reference-to-video for image_urls");
        }
      }
      const client = createFalClient();
      if (!refs || !run.dryRun) await applyFileFlags(input, fileFlags, requireFalKey(), logger);
      warnOnModelInput(model, input, logger);

      logger.info(`Submitting to ${model}...`);
      let receipt: FalReceipt | undefined;
      // Runs as soon as fal returns a request_id, so a job that is queued (and
      // billed) stays resumable even if a later check on the response fails.
      const onAccepted = (accepted: FalSubmitResponse) => {
        logger.info(`fal accepted request ${accepted.request_id}`);
        receipt = buildReceipt({
          model,
          requestId: accepted.request_id,
          status: accepted.status,
          input,
        });
        if (opts.detach || opts.receipt) receipt = persistReceipt(receipt, opts.receipt, logger);
      };
      const submit = await submitFalRequest(client, model, input, logger, onAccepted);

      if (opts.detach && receipt) {
        logger.success(`Queued fal request ${submit.request_id}`);
        logger.info(`Check: ${receipt.status_command}`);
        logger.info(`Fetch: ${receipt.result_command}`);
        console.log(JSON.stringify(receipt, null, 2));
        return;
      }

      const result = await waitForFalResult({
        client,
        model,
        submit,
        logger,
        waitTimeoutMs: Number.parseInt(opts.waitTimeout, 10) || 480_000,
        resume: resumeCommand(model, submit.request_id, {
          outputDir: opts.outputDir ? path.resolve(opts.outputDir) : undefined,
          download: opts.download !== false,
        }),
      });

      if (opts.download === false) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      const urls = extractMediaUrls(result);
      if (urls.length === 0) {
        logger.warn("No media URLs found in result; printing raw JSON.");
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      const outDir = opts.outputDir ? path.resolve(opts.outputDir) : getOutputDir();
      const saved = await downloadResultMedia(urls, outDir, submit.request_id, logger);
      if (saved.length === 0) {
        logger.error(`Found ${urls.length} media URL(s) but none downloaded successfully.`);
        process.exit(1);
      }
      printFalDownloads(result, saved);
    });
}
