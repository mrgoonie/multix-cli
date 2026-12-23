/**
 * The part of the media library client about how files were made and about
 * making one again. Runtime-neutral, like remote-library.ts.
 */

import { pollUntil } from "../core/async-poll.js";
import type { LibraryAsset } from "./remote-library.js";

export interface RunFile {
  asset_id: string;
  version: number;
  ref: string;
  name: string;
  kind: string;
  current: boolean;
}

/** What a run was asked for, read and made; null where nobody recorded it. */
export interface LibraryRun {
  id: string;
  command: string | null;
  provider: string | null;
  model: string | null;
  status: string | null;
  created_at: string;
  prompt: unknown;
  negative_prompt: unknown;
  seed: unknown;
  parameters_known: boolean;
  args: string[] | null;
  options: Record<string, unknown> | null;
  applied: Record<string, unknown> | null;
  redacted: string[];
  receipt_ids: string[];
  cost_usd: number | null;
  rerun_of: string | null;
  reused_from: string | null;
  inputs: {
    position: number;
    input: string;
    file: RunFile | null;
    source: { run_id: string; name: string } | null;
    url: string | null;
  }[];
  outputs: { position: number; name: string; state: string | null; file: RunFile | null }[];
  [field: string]: unknown;
}

export interface LibraryLineage {
  file: LibraryAsset;
  /** `distance`: -1 made the file, 1 read it. */
  runs: (LibraryRun & { distance: number })[];
  truncated: boolean;
}

export interface LibraryComparison {
  a: { asset: LibraryAsset; run: LibraryRun | null };
  b: { asset: LibraryAsset; run: LibraryRun | null };
  same_content: boolean | null;
  differences: { field: string; a: unknown; b: unknown }[];
}

export interface RerunRequest {
  version?: number;
  args?: string[];
  options?: Record<string, string | number | boolean | string[] | null>;
  inputs?: Record<string, string | string[] | null>;
  max_cost_usd?: number;
  cost_policy?: string;
  project?: string;
  reuse?: boolean;
  idempotency_key?: string;
}

export interface RerunPreview {
  file: { id: string; ref: string; name: string; version: number };
  run: LibraryRun | null;
  request: Record<string, unknown> | null;
  problems: { code: string; field?: string; message: string; blocking: boolean }[];
  ready: boolean;
  estimate: unknown;
}

export interface ServerJob {
  job_id: string;
  status: string;
  outputs?: { name: string; url: string; bytes: number }[];
  error?: string;
  replayed?: boolean;
  reuse?: { hit: boolean; reason: string; from_run_id?: string };
  [field: string]: unknown;
}

type Call = <T>(path: string, options?: { method?: "GET" | "POST"; body?: unknown }) => Promise<T>;
/** Seconds the server itself waits for the job before it answers. */
const SERVER_WAIT_SECONDS = 30;

export class RemoteLineage {
  constructor(
    private readonly call: Call,
    /** Path of a file named by its id or any reference, and the version the reference asks for. */
    private readonly filePath: (
      id: string,
      version?: string,
    ) => Promise<{ path: string; query: string }>,
  ) {}

  private async ofFile<T>(
    action: string,
    id: string,
    { version, ...rest }: Record<string, string | undefined> = {},
  ): Promise<T> {
    const { path, query } = await this.filePath(id, version);
    const search = new URLSearchParams(query);
    for (const [name, value] of Object.entries(rest)) if (value) search.set(name, value);
    return this.call(`${path}/${action}${search.size ? `?${search}` : ""}`);
  }

  async versions(id: string): Promise<{
    id: string;
    current_version: number;
    versions: LibraryAsset[];
  }> {
    const { path } = await this.filePath(id);
    return this.call(`${path}/versions`);
  }

  graph(id: string, options?: { version?: string; depth?: string }): Promise<LibraryLineage> {
    return this.ofFile("lineage", id, options);
  }

  uses(
    id: string,
    options?: { version?: string; limit?: string },
  ): Promise<{ id: string; version: number | null; runs: LibraryRun[]; limited: boolean }> {
    return this.ofFile("uses", id, options);
  }

  compare(a: string, b: string): Promise<LibraryComparison> {
    return this.call(`/library/compare?${new URLSearchParams({ a, b })}`);
  }

  run(id: string): Promise<LibraryRun> {
    return this.call(`/library/runs/${encodeURIComponent(id)}`);
  }

  private async rerunCall<T>(id: string, action: string, request: object): Promise<T> {
    const { path, query } = await this.filePath(id);
    const pinned = new URLSearchParams(query).get("version");
    const body: RerunRequest = { ...request };
    if (pinned) body.version ??= Number(pinned);
    return this.call(`${path}/${action}`, { method: "POST", body });
  }

  rerunPreview(id: string, request: RerunRequest): Promise<RerunPreview> {
    return this.rerunCall(id, "rerun-preview", request);
  }

  rerun(id: string, request: RerunRequest): Promise<ServerJob> {
    return this.rerunCall(id, "rerun", { ...request, wait_seconds: SERVER_WAIT_SECONDS });
  }

  /** The job once it has ended. */
  async jobEnd(job: ServerJob, timeoutMs: number): Promise<ServerJob> {
    const ended = (state: ServerJob) => !["starting", "running"].includes(state.status);
    if (ended(job)) return job;
    const last = await pollUntil({
      fetchStatus: () => this.call<ServerJob>(`/jobs/${encodeURIComponent(job.job_id)}`),
      isTerminal: ended,
      timeoutMs,
      resumeHint: `Job ${job.job_id} goes on; its files join the library when it ends.`,
    });
    // How the request was answered is only in the first answer.
    return { ...job, ...last };
  }
}
