/**
 * The part of the media library client about what videos show second by
 * second. Runtime-neutral, like remote-library.ts.
 */

import type { Analysis, Segment } from "../video-analysis/analysis-document.js";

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

  search(filter: Record<string, string | undefined>): Promise<SegmentPage> {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(filter)) if (value) query.set(name, value);
    return this.call(`/library/segments${query.size ? `?${query}` : ""}`);
  }
}
