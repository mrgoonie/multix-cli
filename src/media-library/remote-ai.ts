/** The part of the media library client about AI descriptions and search by meaning. Runtime-neutral, like remote-library.ts. */

import type { LibraryAsset } from "./remote-library.js";

export interface AiSettings {
  enabled: boolean;
  /** Search by meaning. */
  semantic_search: boolean;
  embedding_model: string;
  provider: string;
  model: string;
  content: string[];
  language: string;
  monthly_budget_usd: number;
  batch_size: number;
  exclude_projects: string[];
  updated_at: string | null;
}

/** What may be spent in this calendar month; null: this server cannot tell. */
export interface AiMonth {
  limit_usd: number;
  committed_usd: number | null;
  remaining_usd: number | null;
}

export interface AiJob {
  id: string;
  work: string;
  state: "running" | "paused" | "done" | "canceled";
  /** Why it stands still or ended early. */
  reason: string | null;
  detail: string | null;
  provider: string;
  model: string;
  content: string[];
  max_usd: number;
  files: number;
  counts: Record<string, number>;
  /** Files that `retry` would send again. */
  retryable: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface AiJobDetails extends AiJob {
  items: {
    id: string;
    ref: string;
    version: number;
    name: string | null;
    state: string;
    error: string | null;
  }[];
}

export interface AiStatus {
  settings: AiSettings;
  sends_to: string;
  key_saved: boolean;
  month: AiMonth;
  models: { provider: string; model: string; image: boolean }[];
  /** Search by meaning, and how many files it can find. */
  search: {
    enabled: boolean;
    sends_to: string;
    key_saved: boolean;
    prepared: number;
    files: number;
    /** Entries of the prompt library; an older server does not send it. */
    prompts?: { prepared: number; total: number };
    models: { provider: string; model: string }[];
  };
  jobs: AiJob[];
}

export interface AiPreview {
  work: string;
  provider: string;
  model: string;
  sends_to: string;
  content: string[];
  files: number;
  images: number;
  skipped: Record<string, number>;
  more: boolean;
  estimate: {
    expected_usd: number | null;
    highest_usd: number | null;
    rate: { id: string; source: string; checked: string } | null;
    problem: string | null;
  };
  month: AiMonth;
  can_start: boolean;
  blocked_by: string[];
  /** Exactly what is sent for the first file. */
  sample: { id: string; version: number; name: string; text: string; image: boolean } | null;
}

/** Files found by meaning, or by words when `fallback` says why. */
export interface LibrarySearch {
  query: string;
  by: "meaning" | "words";
  fallback: { reason: string; detail: string | null } | null;
  results: { asset: LibraryAsset; score: number | null; words: boolean }[];
  compared: number;
  not_compared: number;
  cost_usd: number | null;
}

/** `similar` is a guess; `copies` have the very same content. */
export interface SimilarFiles {
  id: string;
  problem: string | null;
  similar: { asset: LibraryAsset; score: number | null }[];
  copies: LibraryAsset[];
}

/** Which files: `ids`, or the filters of the file list. */
export type AiRequest = Record<string, string | string[] | boolean | number | undefined>;

type Call = <T>(
  path: string,
  options?: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown },
) => Promise<T>;

export class RemoteAi {
  constructor(private readonly call: Call) {}

  status(): Promise<AiStatus> {
    return this.call("/library/ai");
  }

  updateSettings(change: AiRequest): Promise<AiSettings> {
    return this.call("/library/ai", { method: "PATCH", body: change });
  }

  /** Free: nothing is sent to a model. */
  preview(request: AiRequest): Promise<AiPreview> {
    return this.call("/library/ai/preview", { method: "POST", body: request });
  }

  /** Sends the text of the search to the AI provider the owner turned on. */
  search(request: AiRequest): Promise<LibrarySearch> {
    return this.call("/library/search", { method: "POST", body: request });
  }

  start(request: AiRequest): Promise<AiJob> {
    return this.call("/library/ai/jobs", { method: "POST", body: request });
  }

  job(id: string): Promise<AiJobDetails> {
    return this.call(`/library/ai/jobs/${encodeURIComponent(id)}`);
  }

  control(id: string, action: "pause" | "resume" | "cancel" | "retry"): Promise<AiJobDetails> {
    return this.call(`/library/ai/jobs/${encodeURIComponent(id)}/${action}`, { method: "POST" });
  }

  /** Take back what models wrote; what people wrote stays. */
  clear(): Promise<{ files: number }> {
    return this.call("/library/ai/results", { method: "DELETE" });
  }
}
