/**
 * The part of the media library client about what videos show second by
 * second. Runtime-neutral, like remote-library.ts.
 */

import type { Analysis, Segment } from "../video-analysis/analysis-document.js";
import type { selectFootage } from "../video-qa/selection.js";
import type { QaRun } from "../video-qa/types.js";

export interface LibrarySegment extends Segment {
  asset_id: string;
  version: number;
  ref: string;
  name: string;
  project: string | null;
  provider: string | null;
  model: string | null;
  position: number;
}

export interface SegmentPage {
  segments: LibrarySegment[];
  next_cursor: string | null;
}

export type StoredAnalysis = Analysis & {
  id: string;
  version: number;
  ref: string;
  name: string;
};

type Call = <T>(path: string, options?: { method?: "GET" | "PUT"; body?: unknown }) => Promise<T>;
type FilePath = (id: string, version?: string) => Promise<{ path: string; query: string }>;

export class RemoteAnalyses {
  constructor(
    private readonly call: Call,
    private readonly filePath: FilePath,
  ) {}

  private async path(id: string, version?: string): Promise<string> {
    const { path, query } = await this.filePath(id, version);
    return `${path}/analysis${query ? `?${query}` : ""}`;
  }

  async save(
    id: string,
    analysis: Analysis,
    version?: string,
  ): Promise<{ id: string; version: number; segments: number }> {
    return this.call(await this.path(id, version), { method: "PUT", body: analysis });
  }

  async get(id: string, version?: string): Promise<StoredAnalysis> {
    return this.call(await this.path(id, version));
  }

  async saveQa(
    id: string,
    run: QaRun,
    version?: string,
  ): Promise<{ id: string; version: number; key: string }> {
    const { path, query } = await this.filePath(id, version);
    return this.call(`${path}/qa?${query}`, { method: "PUT", body: run });
  }

  async qaHistory(
    id: string,
    filter: Record<string, string | undefined> = {},
  ): Promise<{ ref: string; runs: unknown[] }> {
    const { path, query } = await this.filePath(id);
    const params = new URLSearchParams(query);
    for (const [k, v] of Object.entries(filter)) if (v) params.set(k, v);
    return this.call(`${path}/qa?${params}`);
  }
  async selectQa(
    filter: Record<string, string | undefined>,
  ): Promise<ReturnType<typeof selectFootage> & { next_cursor: string | null }> {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v) query.set(k, v);
    return this.call(`/library/video-qa?${query}`);
  }

  search(filter: Record<string, string | undefined>): Promise<SegmentPage> {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(filter)) if (value) query.set(name, value);
    return this.call(`/library/segments${query.size ? `?${query}` : ""}`);
  }
}
