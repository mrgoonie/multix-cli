/**
 * Seedance video generation — async ARK tasks API.
 *   POST /contents/generations/tasks   → { id }
 *   GET  /contents/generations/tasks/{id} → status + content.video_url
 *
 * Param encoding:
 *   - flags (default): append `--rs 1080p --dur 8 --rt 16:9 ...` inside content[0].text
 *   - structured: the request fields `resolution`, `ratio`, `duration`, ...
 * Audio is always the top-level `generate_audio` field.
 */

import { ProviderJobFailedError } from "../../../core/errors.js";
import { downloadFile } from "../../../core/http-client.js";
import type { Logger } from "../../../core/logger.js";
import { failureReason, poll, toPollJobError } from "../../leonardo/poll.js";
import type { BytePlusClient } from "../client.js";
import { BYTEPLUS_DEFAULTS, type VideoParamsMode, bytePlusVideoParamsMode } from "../models.js";
import type {
  ResolvedRef,
  VideoContentItem,
  VideoTaskRequest,
  VideoTaskResponse,
  VideoTaskStatus,
} from "../types.js";

export interface BuildVideoBodyOptions {
  model: string;
  prompt: string;
  resolution?: string;
  duration?: number;
  aspectRatio?: string;
  audio?: boolean;
  seed?: number;
  negativePrompt?: string;
  cameraFixed?: boolean;
  references?: ResolvedRef[];
  paramsMode?: VideoParamsMode;
}

function buildFlagSuffix(opts: BuildVideoBodyOptions): string {
  const parts: string[] = [];
  if (opts.resolution) parts.push(`--rs ${opts.resolution}`);
  if (opts.duration !== undefined) parts.push(`--dur ${opts.duration}`);
  if (opts.aspectRatio) parts.push(`--rt ${opts.aspectRatio}`);
  if (opts.cameraFixed !== undefined) parts.push(`--cf ${opts.cameraFixed}`);
  if (opts.seed !== undefined) parts.push(`--seed ${opts.seed}`);
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

export function buildVideoTaskBody(opts: BuildVideoBodyOptions): VideoTaskRequest {
  const mode = opts.paramsMode ?? bytePlusVideoParamsMode();
  // The API has no negative prompt field, so it is part of the text in both modes.
  const negative = opts.negativePrompt ? ` negative: "${opts.negativePrompt}"` : "";
  const text = `${opts.prompt}${mode === "flags" ? buildFlagSuffix(opts) : ""}${negative}`;

  const content: VideoContentItem[] = [{ type: "text", text }];

  for (const ref of opts.references ?? []) {
    // BytePlus reads `role` beside the media object, not inside it.
    const role = ref.role ? { role: ref.role } : {};
    if (ref.kind === "image") {
      content.push({ type: "image_url", image_url: { url: ref.url }, ...role });
    } else if (ref.kind === "video") {
      content.push({ type: "video_url", video_url: { url: ref.url }, ...role });
    } else {
      content.push({ type: "audio_url", audio_url: { url: ref.url }, ...role });
    }
  }

  const body: VideoTaskRequest = { model: opts.model, content };
  // Audio is a request field, not a text command (`--wm` in the text is the watermark).
  if (opts.audio !== undefined) body.generate_audio = opts.audio;

  if (mode === "structured") {
    if (opts.resolution) body.resolution = opts.resolution;
    if (opts.aspectRatio) body.ratio = opts.aspectRatio;
    if (opts.duration !== undefined) body.duration = opts.duration;
    if (opts.seed !== undefined) body.seed = opts.seed;
    if (opts.cameraFixed !== undefined) body.camera_fixed = opts.cameraFixed;
  }

  return body;
}

export async function submitVideoTask(
  client: BytePlusClient,
  body: VideoTaskRequest,
  logger?: Logger,
): Promise<VideoTaskResponse> {
  return client.post<VideoTaskResponse>("/contents/generations/tasks", body, logger);
}

export async function getVideoTaskStatus(
  client: BytePlusClient,
  id: string,
  logger?: Logger,
): Promise<VideoTaskStatus> {
  return client.get<VideoTaskStatus>(`/contents/generations/tasks/${id}`, undefined, logger);
}

export interface WaitForVideoOptions {
  intervalMs?: number;
  maxAttempts?: number;
  waitTimeoutMs?: number;
  logger?: Logger;
}

export async function waitForVideoTask(
  client: BytePlusClient,
  id: string,
  opts: WaitForVideoOptions = {},
): Promise<VideoTaskStatus> {
  const intervalMs = opts.intervalMs ?? 4000;
  const maxAttempts =
    opts.maxAttempts ??
    (opts.waitTimeoutMs ? Math.max(1, Math.ceil(opts.waitTimeoutMs / intervalMs)) : 120);
  return poll<VideoTaskStatus>({
    fetch: () => getVideoTaskStatus(client, id, opts.logger),
    done: (v) => v.status === "succeeded",
    failed: (v) => v.status === "failed" || v.status === "cancelled",
    intervalMs,
    maxAttempts,
    onTick: (attempt, v) => opts.logger?.debug(`attempt ${attempt} — status: ${v.status}`),
  });
}

/**
 * Map a failed or timed-out BytePlus task wait (video or 3D) onto the CLI
 * errors. Only a "failed" status is the provider failing the job; a
 * "cancelled" task is reported as a non-terminal job failure.
 */
export function toTaskWaitError(error: unknown, taskId: string, resumeCommand: string): unknown {
  return toPollJobError(error, {
    provider: "byteplus",
    noun: "Task",
    id: taskId,
    resumeCommand,
    describe: (value) => {
      const task = (value ?? {}) as { status?: unknown; error?: unknown };
      return {
        status: task.status,
        reason: failureReason(task.error),
        terminal: task.status === "failed",
      };
    },
  });
}

/**
 * A task that succeeded but returned no output URL: the provider did not fail
 * it, but there is nothing to download, so it is a non-terminal job failure.
 * The task payload stays out of the message (it echoes the prompt and signed URLs).
 */
export function missingTaskOutputError(taskId: string, output: string): ProviderJobFailedError {
  return new ProviderJobFailedError(
    `BytePlus task ${taskId} succeeded but returned no ${output}; inspect it with: multix byteplus status ${taskId}`,
    "byteplus",
    { terminal: false },
  );
}

export async function downloadVideo(
  url: string,
  outputPath: string,
  logger?: Logger,
): Promise<void> {
  await downloadFile(url, outputPath);
  logger?.success(`Saved ${outputPath}`);
}
