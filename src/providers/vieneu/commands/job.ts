/**
 * VieNeu async TTS jobs: wait, download and report. `multix vieneu job status
 * <jobId...>` resumes a job from an earlier run (one id: GET /v1/tts/{id};
 * several: one batch GET /v1/tts?ids=). Polling is free and not throttled by
 * VieNeu; the wait still backs off and honours Retry-After.
 */

import path from "node:path";
import type { Command } from "commander";
import { run } from "../../../agent/run-state.js";
import { pollUntil } from "../../../core/async-poll.js";
import { ProviderJobFailedError, ValidationError } from "../../../core/errors.js";
import { type Logger, createLogger } from "../../../core/logger.js";
import { parseWaitTimeoutMs } from "../../../core/wait-timeout.js";
import { requireVieneuClient } from "../client.js";
import {
  type VieneuClientOptions,
  type VieneuJob,
  getVieneuJob,
  getVieneuJobs,
} from "../cloud-client.js";
import { VIENEU_JOB_TERMINAL, VIENEU_MAX_BATCH_IDS } from "../models.js";
import {
  copyToOutput,
  downloadJobAudio,
  durationOf,
  extensionOf,
  sha256File,
} from "./audio-output.js";
import { requireCloudMode } from "./options.js";

export const DEFAULT_JOB_WAIT_MS = 1_800_000;

export interface VieneuJobResult {
  job_id: string;
  status: string;
  voice: string | null;
  text_length: number | null;
  queue_position: number | null;
  estimated_wait_s: number | null;
  error: string | null;
  /** Seconds until the signed audio URL expires (the URL itself is never printed). */
  audio_url_expires_in_s: number | null;
  format: string | null;
  mime: string | null;
  sample_rate_hz: number | null;
  bytes: number | null;
  sha256: string | null;
  duration_s: number | null;
  path: string | null;
  output: string | null;
  resume: string | null;
  warnings: string[];
}

export function resumeCommand(jobId: string, output?: string): string {
  const out = output ? ` --output ${JSON.stringify(output)}` : "";
  return `multix vieneu job status ${jobId} --wait${out}`;
}

/** Report a job; download its audio when it is completed. A failed job throws. */
export async function settleJob(job: VieneuJob, output?: string): Promise<VieneuJobResult> {
  if (job.status === "failed") {
    throw new ProviderJobFailedError(
      `VieNeu job ${job.jobId} failed: ${job.error ?? "no reason given"} (a failed job is refunded)`,
      "vieneu",
    );
  }
  const base: VieneuJobResult = {
    job_id: job.jobId,
    status: job.status,
    voice: job.voiceId,
    text_length: job.textLength,
    queue_position: job.queuePosition,
    estimated_wait_s: job.estimatedWaitSeconds,
    error: job.error,
    audio_url_expires_in_s: job.audioUrlExpiresIn,
    format: null,
    mime: null,
    sample_rate_hz: null,
    bytes: null,
    sha256: null,
    duration_s: job.duration,
    path: null,
    output: null,
    resume: job.status === "completed" ? null : resumeCommand(job.jobId, output),
    warnings: [],
  };
  if (job.status !== "completed" || !job.audioUrl) return base;
  let audio: Awaited<ReturnType<typeof downloadJobAudio>>;
  try {
    audio = await downloadJobAudio(job.audioUrl, job.jobId);
  } catch (error) {
    if (error instanceof Error) {
      error.message += ` (job ${job.jobId} is completed; download again with: ${resumeCommand(job.jobId, output)})`;
    }
    throw error;
  }
  // The job route picks the format, so --output takes the extension of the audio it returned.
  const ext = extensionOf(audio.path);
  const warnings: string[] = [];
  let target = output;
  if (output) {
    const given = extensionOf(output);
    const fits = given === ext || (ext === "ogg" && given === "opus");
    if (!fits) {
      target = given
        ? `${output.slice(0, -given.length - 1)}.${ext}`
        : `${output.replace(/\.$/, "")}.${ext}`;
      if (given) {
        warnings.push(
          `VieNeu returned ${audio.format}, so --output was saved as ${path.basename(target)} instead of ${path.basename(output)}`,
        );
      }
    }
  }
  return {
    ...base,
    format: audio.format,
    mime: audio.mime,
    sample_rate_hz: audio.sample_rate_hz,
    bytes: audio.bytes,
    sha256: sha256File(audio.path),
    duration_s: job.duration ?? durationOf(audio.path, audio.format, audio.bytes, null),
    path: audio.path,
    output: copyToOutput(audio.path, target),
    warnings,
  };
}

/** Poll one job until it completes or fails (bounded by `timeoutMs`). */
export async function waitForJob(
  client: VieneuClientOptions,
  jobId: string,
  timeoutMs: number,
  logger: Logger,
  output?: string,
): Promise<VieneuJob> {
  return pollUntil({
    fetchStatus: ({ remainingMs }) =>
      getVieneuJob({ ...client, jobId, timeoutMs: Math.min(remainingMs, 60_000) }),
    isTerminal: (job) => VIENEU_JOB_TERMINAL.has(job.status),
    timeoutMs,
    intervalMs: 2000,
    maxIntervalMs: 15_000,
    onPoll: (job, attempt) =>
      logger.debug(
        `VieNeu job ${job.jobId} ${job.status}${job.queuePosition !== null ? ` queue ${job.queuePosition}` : ""} (poll ${attempt})`,
      ),
    resumeHint: `Resume with: ${resumeCommand(jobId, output)}`,
  });
}

/** Poll several jobs with one batch request per round until every known job is terminal. */
async function waitForJobs(
  client: VieneuClientOptions,
  ids: string[],
  timeoutMs: number,
): Promise<{ jobs: VieneuJob[]; missing: string[] }> {
  return pollUntil({
    fetchStatus: ({ remainingMs }) =>
      getVieneuJobs({ ...client, jobIds: ids, timeoutMs: Math.min(remainingMs, 60_000) }),
    isTerminal: (batch) => batch.jobs.every((job) => VIENEU_JOB_TERMINAL.has(job.status)),
    timeoutMs,
    intervalMs: 2000,
    maxIntervalMs: 15_000,
    resumeHint: `Resume with: multix vieneu job status ${ids.join(" ")} --wait`,
  });
}

interface JobStatusOptions {
  mode?: string;
  wait?: boolean;
  waitTimeout: string;
  output?: string;
  verbose?: boolean;
}

export function registerVieneuJobCommand(parent: Command): void {
  const job = parent.command("job").description("VieNeu Cloud async TTS jobs");
  job
    .command("status")
    .description(
      "Status of async TTS jobs; downloads the audio of completed ones (--wait polls until done)",
    )
    .argument("<jobIds...>", `Job ids from vieneu tts --async (1 to ${VIENEU_MAX_BATCH_IDS})`)
    .option("--mode <mode>", "Only cloud (hosted VieNeu Cloud API v4)", "cloud")
    .option("--wait", "Poll until every job completes or fails")
    .option("--wait-timeout <ms>", "Polling timeout in milliseconds", String(DEFAULT_JOB_WAIT_MS))
    .option("--output <path>", "Copy the audio to this path (one job id only)")
    .option("-v, --verbose", "Verbose logging")
    .action(async (jobIds: string[], opts: JobStatusOptions) => {
      requireCloudMode(opts.mode, "Async jobs");
      const logger = createLogger({ verbose: opts.verbose ?? false, stderr: run.json });
      const ids = [...new Set(jobIds.map((id) => id.trim()).filter(Boolean))];
      if (ids.length === 0 || ids.length > VIENEU_MAX_BATCH_IDS) {
        throw new ValidationError(`Give 1 to ${VIENEU_MAX_BATCH_IDS} job ids`);
      }
      if (opts.output && ids.length > 1) {
        throw new ValidationError("--output takes one job id; each job's audio is saved anyway");
      }
      const timeoutMs = parseWaitTimeoutMs(opts.waitTimeout);
      const client = requireVieneuClient();
      let jobs: VieneuJob[];
      let missing: string[] = [];
      if (ids.length === 1) {
        const id = ids[0] as string;
        jobs = [
          opts.wait
            ? await waitForJob(client, id, timeoutMs, logger, opts.output)
            : await getVieneuJob({ ...client, jobId: id }),
        ];
      } else {
        const batch = opts.wait
          ? await waitForJobs(client, ids, timeoutMs)
          : await getVieneuJobs({ ...client, jobIds: ids });
        jobs = batch.jobs;
        missing = batch.missing;
      }
      const results: VieneuJobResult[] = [];
      const failed: string[] = [];
      for (const item of jobs) {
        if (item.status === "failed") {
          failed.push(`${item.jobId}: ${item.error ?? "no reason given"}`);
          continue;
        }
        results.push(await settleJob(item, opts.output));
      }
      if (ids.length === 1 && failed.length === 1) {
        await settleJob(jobs[0] as VieneuJob);
      }
      const payload = { provider: "vieneu", mode: "cloud", jobs: results, failed, missing };
      if (run.json) {
        console.log(JSON.stringify(payload));
      } else {
        for (const r of results) {
          const where = r.path ? ` -> ${r.path}` : r.resume ? ` (resume: ${r.resume})` : "";
          console.log(`${r.job_id}  ${r.status}${where}`);
          if (r.output) logger.success(`Copied to: ${r.output}`);
          for (const w of r.warnings) logger.warn(w);
        }
        for (const f of failed) logger.warn(`failed ${f}`);
        for (const m of missing) logger.warn(`not found (unknown id or another account): ${m}`);
      }
      if (failed.length > 0 || missing.length > 0) process.exitCode = 1;
    });
}
