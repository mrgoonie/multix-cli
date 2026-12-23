/** The part of the media library client about backups and restores. Runtime-neutral, like remote-library.ts. */

export interface UploadLink {
  method: string;
  url: string;
  headers: Record<string, string>;
  expires_at: string;
}

export interface BackupSummary {
  id: string;
  created_at: string;
  age_seconds: number;
  /** False: it was cut off and cannot be restored. */
  complete: boolean;
  bytes: number;
  parts: number;
}

export interface BackupList {
  recovery_key: { configured: boolean; key_id: string | null };
  folder: string;
  latest_age_seconds: number | null;
  backups: BackupSummary[];
  truncated: boolean;
}

/** What a backup holds. */
export interface BackupContents {
  id: string;
  created_at: string;
  age_seconds: number;
  schema_version: number;
  /** Null: the whole library. */
  project: { id: string; name: string } | null;
  counts: Record<string, number>;
  /** Media files, counting every version. */
  files: number;
  file_bytes: number;
  parts: number;
}

export interface MadeBackup extends BackupContents {
  key_id: string;
  folder: string;
  bytes: number;
  seconds: number;
  not_included: { pending_jobs: number; pending_uploads: number };
}

export interface CheckedBackup extends BackupContents {
  preview: true;
  storage: {
    id: string;
    endpoint: string;
    bucket: string;
    files: number;
    bytes: number;
    action: "same" | "connected" | "keep" | "unknown";
  }[];
}

export interface BackupMediaFile {
  asset_id: string;
  version: number;
  bytes: number;
  sha256: string | null;
}

export interface Restore {
  id: string;
  backup_id: string;
  state: "checking" | "complete" | "partial";
  snapshot: {
    created_at: string;
    age_seconds: number;
    project: { id: string; name: string } | null;
  };
  report: {
    tables: Record<string, { in_backup: number; added: number; unchanged: number; kept: number }>;
    renamed: { id: string; from: string; to: string }[];
    aliases_dropped: { asset_id: string; alias: string }[];
    conflicts: { asset_id: string; version: number; reason: string }[];
    conflict_count: number;
    moved: number;
    disconnected: number;
  };
  files: {
    total: number;
    waiting: number;
    ok: number;
    size_only: number;
    missing: number;
    different: number;
    disconnected: number;
  };
  recovery_seconds: number | null;
  error: string | null;
}

export type StorageChoice = "connected" | "keep";

export interface RestoreInput {
  backup_id: string;
  path?: string;
  recovery_key?: string;
  storage_map?: StorageChoice | Record<string, StorageChoice>;
}

interface FilePage<T> {
  files: T[];
  next_cursor: string | null;
}

type Call = <T>(
  path: string,
  options?: { method?: "GET" | "POST" | "DELETE"; body?: unknown; timeoutMs?: number },
) => Promise<T>;

/** Making and restoring a backup writes or reads all of it before the server answers. */
const LONG_CALL_MS = 15 * 60_000;

const backup = (id: string) => `/library/backups/${encodeURIComponent(id)}`;
const restore = (id: string) => `/library/restores/${encodeURIComponent(id)}`;

export class RemoteBackups {
  constructor(private readonly call: Call) {}

  /** `recovery_key` is null unless the server made a new one; it is never shown again. */
  setRecoveryKey(input: { recovery_key?: string; replace?: boolean } = {}): Promise<{
    key_id: string;
    recovery_key: string | null;
  }> {
    return this.call("/library/recovery-key", { method: "POST", body: input });
  }

  list(): Promise<BackupList> {
    return this.call("/library/backups");
  }

  create(projectId?: string): Promise<MadeBackup> {
    const body = { project_id: projectId };
    return this.call("/library/backups", { method: "POST", body, timeoutMs: LONG_CALL_MS });
  }

  remove(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.call(backup(id), { method: "DELETE" });
  }

  /** Links to its encrypted files. */
  links(
    id: string,
  ): Promise<BackupSummary & { files: { name: string; bytes: number; url: string }[] }> {
    return this.call(`${backup(id)}/download`);
  }

  /** The media files it is about, page by page; `url` null: in a bucket that is not connected. */
  mediaFiles(id: string): AsyncGenerator<BackupMediaFile & { url: string | null }> {
    return this.pages(`${backup(id)}/files`);
  }

  /** Links to send its encrypted files with, at most 100 at a time. */
  sendLinks(
    id: string,
    files: { name: string; bytes: number; sha256: string }[],
  ): Promise<{ files: { name: string; send: UploadLink }[] }> {
    return this.call(`${backup(id)}/upload`, { method: "POST", body: { files } });
  }

  /** Read and verify a backup without restoring it. */
  check(input: RestoreInput): Promise<CheckedBackup> {
    const body = { ...input, preview: true };
    return this.call("/library/restores", { method: "POST", body, timeoutMs: LONG_CALL_MS });
  }

  restore(input: RestoreInput): Promise<Restore> {
    return this.call("/library/restores", { method: "POST", body: input, timeoutMs: LONG_CALL_MS });
  }

  restores(): Promise<{ restores: Restore[] }> {
    return this.call("/library/restores");
  }

  restored(id: string): Promise<Restore> {
    return this.call(restore(id));
  }

  /** Restored files the bucket does not have, with links to send them to. */
  missing(id: string): AsyncGenerator<BackupMediaFile & { name: string; send: UploadLink }> {
    return this.pages(`${restore(id)}/missing`);
  }

  /** Look for the missing files again. */
  recheck(id: string): Promise<Restore> {
    return this.call(`${restore(id)}/check`, { method: "POST" });
  }

  private async *pages<T>(path: string): AsyncGenerator<T> {
    for (let cursor: string | null = ""; cursor !== null; ) {
      const page: FilePage<T> = await this.call(
        cursor ? `${path}?${new URLSearchParams({ cursor })}` : path,
      );
      yield* page.files;
      cursor = page.next_cursor;
    }
  }
}
