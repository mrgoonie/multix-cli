/**
 * Files on their way into the bucket. An upload is recorded before a link to
 * store it is handed out and becomes one library file when it is finished, so
 * repeating any step never makes a second file, and an upload nobody finishes
 * is settled later (library-reconciler.ts): adopted when the whole file did
 * arrive, removed from the bucket otherwise.
 *
 * States: `pending`, `cleaning` (refused or expired; its object is still to be
 * deleted), `failed` and `done`.
 */

import { type SqlPort, type SqlRow, v } from "../usage/sql-port.js";
import { retryDelay } from "./capture-queue.js";
import type { LibraryIndex } from "./library-index.js";
import type {
  StoredUpload,
  Upload,
  UploadError,
  UploadRequest,
  UploadState,
} from "./library-types.js";
import type { LineageStore } from "./lineage-store.js";
import type { LineageProblem } from "./lineage-types.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** An upload may start just before its link expires and then take this long. */
export const UPLOAD_GRACE_MS = 24 * HOUR;
/** Uploads under way at once per account. */
export const MAX_PENDING_UPLOADS = 100;
const KEEP_FINISHED_MS = 90 * DAY;
const MAX_ATTEMPTS = 125;

interface UploadRow extends SqlRow {
  id: string;
  binding_id: string;
  object_key: string;
  state: UploadState;
  name: string;
  bytes: number;
  mime: string;
  sha256: string | null;
  duration_s: number | null;
  source: Upload["source"];
  command: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
  run_id: string | null;
  asset_id: string | null;
  error: UploadError | null;
  attempts: number;
  expires_at: number;
}

const toUpload = (row: UploadRow): Upload => ({
  id: row.id,
  bindingId: row.binding_id,
  key: row.object_key,
  state: row.state,
  name: row.name,
  bytes: row.bytes,
  mime: row.mime,
  sha256: row.sha256,
  durationS: row.duration_s,
  source: row.source,
  command: row.command,
  provider: row.provider,
  model: row.model,
  project: row.project,
  runId: row.run_id,
  assetId: row.asset_id,
  error: row.error,
  expiresAt: row.expires_at,
});

export class UploadStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
    private readonly index: LibraryIndex,
    private readonly lineage: LineageStore,
  ) {}

  /**
   * Start an upload, or return the one already under way for the same file
   * (same name, size and SHA-256), or the library file it already became.
   * Null when the account has too many uploads under way; a problem when the run it says it
   * came from cannot be recorded.
   */
  begin(
    request: UploadRequest,
  ): { upload: Upload | null; assetId: string | null } | { problem: LineageProblem } | null {
    const at = this.now();
    const { bindingId, name, bytes, sha256 } = request;
    if (sha256) {
      const assetId = this.index.findSame(bindingId, name, bytes, sha256);
      if (assetId) return { upload: null, assetId };
      const pending = this.sql.exec<{ id: string }>(
        `SELECT id FROM uploads WHERE state = 'pending' AND binding_id = ? AND sha256 = ?
           AND bytes = ? AND name = ?`,
        bindingId,
        sha256,
        bytes,
        name,
      )[0];
      if (pending) return { upload: this.extend(pending.id, request.expiresAt), assetId: null };
    }
    const open = this.sql.exec<{ n: number }>(
      "SELECT count(*) AS n FROM uploads WHERE state = 'pending'",
    )[0];
    if (Number(open?.n ?? 0) >= MAX_PENDING_UPLOADS) return null;
    const { run } = request;
    if (run) {
      const { command = null, provider, model, project } = request;
      const problem = this.lineage.record({
        ...run,
        command,
        provider,
        model,
        project,
        request: null,
      });
      if (problem) return { problem };
    }
    const id = `up_${crypto.randomUUID().replace(/-/g, "")}`;
    this.sql.exec(
      `INSERT INTO uploads (id, binding_id, object_key, state, name, bytes, mime, sha256,
         duration_s, source, command, provider, model, project, run_id, expires_at, due_at, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      bindingId,
      `${request.folder}/${id}/${request.objectName}`,
      name,
      bytes,
      request.mime,
      v(sha256),
      v(request.durationS),
      request.source,
      v(request.command),
      v(request.provider),
      v(request.model),
      v(request.project),
      run?.id ?? null,
      request.expiresAt,
      request.expiresAt + UPLOAD_GRACE_MS,
      at,
      at,
    );
    return { upload: this.get(id), assetId: null };
  }

  /** A new link was handed out: wait for it before settling the upload. */
  extend(id: string, expiresAt: number): Upload | null {
    this.sql.exec(
      `UPDATE uploads SET expires_at = max(expires_at, ?), due_at = max(due_at, ?), updated_at = ?
       WHERE id = ? AND state = 'pending'`,
      expiresAt,
      expiresAt + UPLOAD_GRACE_MS,
      this.now(),
      id,
    );
    return this.get(id);
  }

  get(id: string): Upload | null {
    const row = this.sql.exec<UploadRow>("SELECT * FROM uploads WHERE id = ?", id)[0];
    return row ? toUpload(row) : null;
  }

  /**
   * The file is in the bucket: add it to the library, or refuse it when it is
   * not the announced one. Repeating it returns the same library file.
   */
  finish(id: string, object: StoredUpload): Upload | null {
    const upload = this.get(id);
    if (upload?.state !== "pending") return upload;
    const wrong =
      object.bytes !== upload.bytes ||
      (object.sha256 !== null && upload.sha256 !== null && object.sha256 !== upload.sha256);
    if (wrong) return this.refuse(id, "content_mismatch");
    this.sql.transaction(() => {
      const { assetId } = this.index.record({
        ...upload,
        sha256: upload.sha256 ?? object.sha256,
        etag: object.etag,
        storedAt: object.lastModified ?? this.now(),
      });
      this.sql.exec(
        "UPDATE uploads SET state = 'done', asset_id = ?, due_at = NULL, updated_at = ? WHERE id = ?",
        assetId,
        this.now(),
        id,
      );
    });
    return this.get(id);
  }

  /** Give the upload up. From here on it cannot be finished, so its object can be deleted. */
  refuse(id: string, error: UploadError): Upload | null {
    const at = this.now();
    this.sql.exec(
      `UPDATE uploads SET state = 'cleaning', error = ?, attempts = 0, due_at = ?, updated_at = ?
       WHERE id = ? AND state = 'pending'`,
      error,
      at,
      at,
      id,
    );
    return this.get(id);
  }

  due(limit: number): Upload[] {
    return this.sql
      .exec<UploadRow>(
        "SELECT * FROM uploads WHERE due_at IS NOT NULL AND due_at <= ? ORDER BY due_at LIMIT ?",
        this.now(),
        limit,
      )
      .map(toUpload);
  }

  /** Its object is deleted. While a link still works a late upload may bring it back, so look again. */
  cleaned(upload: Upload): void {
    const again = upload.expiresAt + UPLOAD_GRACE_MS;
    const at = this.now();
    const last = at >= again;
    this.sql.exec(
      "UPDATE uploads SET state = ?, due_at = ?, updated_at = ? WHERE id = ? AND state = 'cleaning'",
      last ? "failed" : "cleaning",
      last ? null : again,
      at,
      upload.id,
    );
  }

  /** The bucket could not be reached: try again later, for about 30 days. */
  retry(id: string): void {
    const at = this.now();
    const row = this.sql.exec<UploadRow>("SELECT * FROM uploads WHERE id = ?", id)[0];
    if (!row) return;
    const giveUp = row.attempts + 1 >= MAX_ATTEMPTS;
    this.sql.exec(
      `UPDATE uploads SET attempts = attempts + 1, due_at = ?, updated_at = ?,
         state = CASE WHEN ? THEN 'failed' ELSE state END,
         error = CASE WHEN ? THEN coalesce(error, 'expired') ELSE error END
       WHERE id = ? AND state IN ('pending', 'cleaning')`,
      giveUp ? null : at + retryDelay(row.attempts),
      at,
      giveUp ? 1 : 0,
      giveUp ? 1 : 0,
      id,
    );
  }

  pending(): number {
    return Number(
      this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM uploads WHERE state = 'pending'")[0]
        ?.n ?? 0,
    );
  }

  nextDue(): number | null {
    return (
      this.sql.exec<{ at: number | null }>(
        "SELECT min(due_at) AS at FROM uploads WHERE due_at IS NOT NULL",
      )[0]?.at ?? null
    );
  }

  /** Forget finished uploads after a while; their files stay in the library. */
  prune(): void {
    this.sql.exec(
      "DELETE FROM uploads WHERE due_at IS NULL AND updated_at < ?",
      this.now() - KEEP_FINISHED_MS,
    );
  }
}
