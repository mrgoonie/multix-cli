/**
 * multix atlas status <predictionId> — resume an async prediction.
 * One GET by default; --wait polls (bounded) until terminal; --download
 * (implies --wait) saves the outputs. A failed prediction exits non-zero.
 * Atlas documents no cancel endpoint, so none is offered.
 */

import type { Command } from "commander";
import { nameJob, trackInFlight } from "../../../agent/run-state.js";
import { imageFormatOption, noWebpOption } from "../../../core/image-webp-finalize.js";
import { createLogger } from "../../../core/logger.js";
import {
  AtlasPredictionFailedError,
  assertPredictionSucceeded,
  assertValidPredictionId,
} from "../client.js";
import { isFailureStatus } from "../prediction-output.js";
import type { AtlasPrediction } from "../types.js";
import { createAtlasClientFromEnv } from "./env.js";
import {
  type RunCliOpts,
  deliverOrResume,
  deliverPrediction,
  exitOnInterrupt,
  parseTimeoutMs,
  resumeCommand,
} from "./prediction-runner.js";

const STATUS_WAIT_MS = 600_000;

interface StatusFlags extends RunCliOpts {
  wait?: boolean;
}

export function registerAtlasStatusCommand(parent: Command): void {
  parent
    .command("status <predictionId>")
    .description("Get an Atlas Cloud prediction; --wait to poll, --download to save outputs")
    .option("--wait", "Poll until the prediction finishes")
    .option("--wait-timeout <ms>", "Max time to wait (with --wait)", String(STATUS_WAIT_MS))
    .option("--download", "Save outputs when finished (implies --wait)")
    .option("--output <path>", "Output file (single output) or directory (path without extension)")
    .addOption(imageFormatOption())
    .addOption(noWebpOption())
    .option("--no-thumb", "Skip downloading the video thumbnail if present")
    .option("-v, --verbose", "Verbose logging")
    .action(async (predictionId: string, opts: StatusFlags) => {
      const logger = createLogger({ verbose: opts.verbose ?? false });
      const client = createAtlasClientFromEnv();
      assertValidPredictionId(predictionId);
      const wait = Boolean(opts.wait || opts.download);
      // Without --download this command only reads the prediction: its resume does too.
      const resume = resumeCommand(predictionId, { ...opts, download: Boolean(opts.download) });
      let prediction: AtlasPrediction;
      if (wait) {
        // A stopped wait leaves the prediction running: report how to resume it.
        trackInFlight(predictionId, resume);
        prediction = await exitOnInterrupt(
          () =>
            client.waitForPrediction(predictionId, {
              timeoutMs: parseTimeoutMs(opts.waitTimeout, STATUS_WAIT_MS),
              resumeHint: `Resume with: ${resume}`,
              onPoll: (p, n) => logger.debug(`poll ${n}: ${p.status}`),
            }),
          {
            message: `Cancelled while waiting on prediction ${predictionId}; it keeps running. Resume with: ${resume}`,
          },
        );
      } else {
        nameJob(predictionId);
        prediction = await client.getPrediction(predictionId);
      }

      if (!opts.download) {
        console.log(JSON.stringify(prediction, null, 2));
        if (isFailureStatus(prediction.status)) throw new AtlasPredictionFailedError(prediction);
        return;
      }
      assertPredictionSucceeded(prediction);
      await deliverOrResume(
        () =>
          deliverPrediction(prediction, {
            logger,
            opts: { ...opts, download: true },
            predictionId,
          }),
        predictionId,
        resume,
      );
    });
}
