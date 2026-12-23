/**
 * The part of the media library client about the trash, its rules, cleanups,
 * duplicates and missing files. Runtime-neutral, like remote-library.ts.
 */

import type { LibraryAsset } from "./remote-library.js";

/** What else has to do with a file. */
export interface FileReferences {
  public_links: string[];
  collections: string[];
  used_by_runs: number;
  in_use: boolean;
  versions: number;
  bytes: number;
}

export interface TrashedFile {
  asset: LibraryAsset;
  trashed_at: string;
  /** Earlier than that, a purge needs `skip_wait`. Nothing is deleted by itself. */
  kept_until: string;
  reason: "user" | "cleanup";
  bytes: number;
  versions: number;
  purge_failed: boolean;
}

interface Failure {
  code: string;
  message: string;
}

export interface TrashReport {
  dry_run: boolean;
  trashed: number;
  failed: number;
  bytes: number;
  results: {
    id: string;
    ok: boolean;
    asset: LibraryAsset | null;
    references: FileReferences | null;
    error: Failure | null;
  }[];
}

export interface RestoreReport {
  restored: number;
  failed: number;
  results: {
    id: string;
    ok: boolean;
    asset: LibraryAsset | null;
    alias_dropped: boolean;
    error: Failure | null;
  }[];
}

export interface PurgeReport {
  preview: boolean;
  /** Null: something is in the way, or nothing is left to delete. */
  plan: string | null;
  purged: number;
  failed: number;
  blocked: number;
  bytes: number;
  results: {
    id: string;
    state: "ready" | "blocked" | "purged" | "failed";
    file: TrashedFile | null;
    references: FileReferences | null;
    blockers: Failure[];
  }[];
}

export interface LibraryPolicy {
  scope: string;
  project: string | null;
  trash_days: number;
  draft_days: number | null;
  inherited: boolean;
}

export interface CleanupReport {
  preview: boolean;
  plan: string | null;
  trashed: number;
  bytes: number;
  files: { asset: LibraryAsset; reason: "draft" | "rejected"; bytes: number }[];
  kept: Record<"shared" | "in_use" | "used_by_runs" | "storage_disconnected", number>;
  more: boolean;
}

export interface LibraryCheck {
  id: string;
  state: string;
  objects: number;
  present: number;
  found_again: number;
  missing: number;
  unknown_objects: number;
  changed: number;
  error: string | null;
  started_at: string;
  updated_at: string;
}

type Call = <T>(
  path: string,
  options?: { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown },
) => Promise<T>;

export class RemoteTrash {
  constructor(private readonly call: Call) {}

  private post<T>(path: string, body?: object): Promise<T> {
    return this.call(`/library/${path}`, { method: "POST", body });
  }

  list(page: { cursor?: string; limit?: string } = {}): Promise<{
    files: TrashedFile[];
    next_cursor: string | null;
    total: { files: number; bytes: number };
  }> {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(page)) if (value) query.set(name, value);
    return this.call(`/library/trash${query.size ? `?${query}` : ""}`);
  }

  add(ids: string[], dryRun: boolean): Promise<TrashReport> {
    return this.post("trash", { ids, dry_run: dryRun });
  }

  restore(ids: string[]): Promise<RestoreReport> {
    return this.post("trash/restore", { ids });
  }

  /** Without `plan` a preview. With the plan of that preview the files are gone for good. */
  purge(ids: string[], options: { skipWait: boolean; plan?: string }): Promise<PurgeReport> {
    return this.post("purge", { ids, skip_wait: options.skipWait, plan: options.plan });
  }

  /** Without `plan` a preview; with it, the files of the preview go to the trash. */
  cleanup(options: { project?: string; plan?: string }): Promise<CleanupReport> {
    return this.post("cleanup", options);
  }

  duplicates(page?: string): Promise<{
    groups: {
      sha256: string;
      bytes: number;
      copies: number;
      extra_bytes: number;
      files: LibraryAsset[];
    }[];
    next_page: number | null;
    unchecked: number;
  }> {
    const query = page ? `?${new URLSearchParams({ page })}` : "";
    return this.call(`/library/duplicates${query}`);
  }

  check(): Promise<{
    check: LibraryCheck | null;
    missing: { total: number; files: LibraryAsset[] };
  }> {
    return this.call("/library/check");
  }

  startCheck(): Promise<LibraryCheck> {
    return this.post("check");
  }

  policies(): Promise<{ policies: LibraryPolicy[] }> {
    return this.call("/library/policies");
  }

  setPolicy(
    scope: string,
    change: { trash_days?: number; draft_days?: number | null },
  ): Promise<LibraryPolicy> {
    return this.call(`/library/policies/${encodeURIComponent(scope)}`, {
      method: "PUT",
      body: change,
    });
  }

  resetPolicy(scope: string): Promise<LibraryPolicy> {
    return this.call(`/library/policies/${encodeURIComponent(scope)}`, { method: "DELETE" });
  }
}
