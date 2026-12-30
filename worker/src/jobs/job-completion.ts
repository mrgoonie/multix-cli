/**
 * Consumers of finished jobs. A job Durable Object writes one outbox record
 * per consumer in the same storage write as the final job view, then relays
 * each until its consumer accepts it, with the event outbox's retry schedule
 * (events/event-outbox.ts). The self-hosted executor hands the same records
 * over from its final hook (server/local-jobs.ts), also at least once.
 *
 * To react to finished jobs, add a consumer to COMPLETION_CONSUMERS. Its
 * `deliver` must be idempotent (key it by the job id), and its record must
 * hold only what it needs: no output URLs or keys. One consumer that fails
 * never delays another.
 */

import { type LibrarySettings, libraryEnabled } from "../config.js";
import { RELAY_ATTEMPTS, relayDelaySeconds } from "../events/event-outbox.js";
import { libraryCompletion } from "../library/library-completion.js";
import { logEvent } from "../redaction.js";
import { usageCompletion } from "../usage/usage-completion.js";
import type { JobView } from "./job-protocol.js";

export interface JobCompletion {
  jobId: string;
  userId: string;
  /** CLI command, e.g. "gemini generate"; empty when unknown. */
  command: string;
  /** The final view. */
  view: JobView;
}

export interface CompletionConsumer<Env, Data> {
  /** Stable name: part of the storage key and of pending relay schedules. */
  readonly name: string;
  /** False when its binding is missing on this deployment. */
  enabled(env: Env): boolean;
  /** The record to store and deliver; undefined when this job does not concern it. */
  record(completion: JobCompletion): Data | undefined;
  deliver(env: Env, userId: string, data: Data): Promise<unknown>;
}

export interface CompletionEnv extends LibrarySettings {
  MULTIX_USAGE?: Parameters<typeof usageCompletion.deliver>[0]["MULTIX_USAGE"];
  MULTIX_LIBRARY?: Parameters<typeof libraryCompletion.deliver>[0]["MULTIX_LIBRARY"];
}

export const qaCompletion: CompletionConsumer<CompletionEnv, { jobId: string; digest: string }> = {
  name: "video-qa",
  enabled: (env) => Boolean(env.MULTIX_LIBRARY) && libraryEnabled(env),
  record: ({ jobId, command, view }) => {
    if (view.status !== "succeeded" || !["video judge", "video defects"].includes(command)) return;
    const file = view.result?.files?.find(
      (f) => f.state === "stored" && f.name === "video-qa.json",
    );
    if (file?.sha256) return { jobId, digest: file.sha256 };
  },
  deliver: async (env, user, { jobId, digest }) =>
    env.MULTIX_LIBRARY?.getByName(user).importJobQa(jobId, digest),
};

// biome-ignore lint/suspicious/noExplicitAny: each consumer owns the type of its record.
type AnyConsumer = CompletionConsumer<CompletionEnv, any>;

export const COMPLETION_CONSUMERS: readonly AnyConsumer[] = [
  usageCompletion,
  libraryCompletion,
  qaCompletion,
];

export interface CompletionRecord {
  userId: string;
  data: unknown;
}

export const COMPLETION_PREFIX = "completion:";
export const completionKey = (consumer: string): string => `${COMPLETION_PREFIX}${consumer}`;

/** The records a finished job owes its consumers, by consumer name. */
export function completionRecords(
  env: CompletionEnv,
  completion: JobCompletion,
  consumers: readonly AnyConsumer[] = COMPLETION_CONSUMERS,
): Map<string, CompletionRecord> {
  const records = new Map<string, CompletionRecord>();
  for (const consumer of consumers) {
    if (!consumer.enabled(env)) continue;
    const data = consumer.record(completion);
    if (data !== undefined) records.set(consumer.name, { userId: completion.userId, data });
  }
  return records;
}

export async function deliverCompletion(
  env: CompletionEnv,
  name: string,
  record: CompletionRecord,
  consumers: readonly AnyConsumer[] = COMPLETION_CONSUMERS,
): Promise<void> {
  const consumer = consumers.find((c) => c.name === name);
  // A consumer this version does not know (rollback) or without its binding keeps its record.
  if (!consumer?.enabled(env)) throw new Error("completion consumer unavailable");
  await consumer.deliver(env, record.userId, record.data);
}

export interface CompletionOutboxPort {
  load(consumer: string): Promise<CompletionRecord | undefined>;
  remove(consumer: string): Promise<void>;
  deliver(consumer: string, record: CompletionRecord): Promise<void>;
  scheduleRelay(consumer: string, attempt: number, seconds: number): Promise<void>;
}

/** Hand one consumer its record; a failure is retried with growing delays for the job's retention. */
export async function relayCompletion(
  port: CompletionOutboxPort,
  consumer: string,
  attempt = 1,
): Promise<void> {
  try {
    const record = await port.load(consumer);
    if (!record) return;
    await port.deliver(consumer, record);
    await port.remove(consumer);
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    if (attempt >= RELAY_ATTEMPTS) {
      logEvent("error", "completion_relay_gave_up", { consumer, attempt, error: name });
      return;
    }
    logEvent("warn", "completion_relay_failed", { consumer, attempt, error: name });
    try {
      await port.scheduleRelay(consumer, attempt + 1, relayDelaySeconds(attempt + 1));
    } catch {
      logEvent("error", "completion_relay_unscheduled", { consumer, attempt });
    }
  }
}
