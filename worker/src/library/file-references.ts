/** What else has to do with a file: links, collections, runs and work under way. */

import { EXPECTED_SCAN_DELAY_MS } from "./capture-queue.js";
import type { LibraryIndex } from "./library-index.js";
import { RUN_OF } from "./lineage-reader.js";
import { INPUT_LINK_SECONDS } from "./media-resolver.js";
import type { ShareStore } from "./share-store.js";
import type { ActiveWork, FileReferences } from "./trash-types.js";

export class ReferenceFinder {
  constructor(
    private readonly index: LibraryIndex,
    private readonly shares: ShareStore,
  ) {}

  /** `active` null: only what the library itself knows about work under way. */
  of(id: string, active: ActiveWork | null): FileReferences {
    const { sql } = this.index;
    const versions = sql.exec<{ n: number; bytes: number }>(
      "SELECT count(*) AS n, ifnull(sum(bytes), 0) AS bytes FROM asset_versions WHERE asset_id = ?",
      id,
    )[0];
    const readers = sql.exec<{ n: number }>(
      "SELECT count(DISTINCT run_id) AS n FROM run_inputs WHERE asset_id = ?",
      id,
    )[0];
    return {
      shares: this.shares.showing(id),
      collections: sql
        .exec<{ id: string }>(
          "SELECT collection_id AS id FROM collection_assets WHERE asset_id = ? ORDER BY collection_id",
          id,
        )
        .map((row) => row.id),
      readBy: Number(readers?.n ?? 0),
      running: this.running(id, active),
      versions: Number(versions?.n ?? 0),
      bytes: Number(versions?.bytes ?? 0),
    };
  }

  /**
   * Whether something may still read a file or write a version of it. In doubt
   * it says yes: a run without an end counts until its job must be over.
   */
  private running(id: string, active: ActiveWork | null): boolean {
    const now = this.index.now();
    const { sql } = this.index;
    if (active?.assetIds.includes(id)) return true;
    const since = now - EXPECTED_SCAN_DELAY_MS;
    const checks: [string, ...(string | number)[]][] = [
      [
        `SELECT 1 FROM run_inputs i JOIN runs r ON r.id = i.run_id
         WHERE i.asset_id = ? AND r.finished_at IS NULL AND r.created_at > ? LIMIT 1`,
        id,
        since,
      ],
      [
        "SELECT 1 FROM runs WHERE rerun_asset = ? AND finished_at IS NULL AND created_at > ? LIMIT 1",
        id,
        since,
      ],
      // Its own job is still being scanned for more files.
      [
        `SELECT 1 FROM asset_versions v JOIN captures c ON c.job_id = v.job_id
         WHERE v.asset_id = ? AND c.due_at IS NOT NULL LIMIT 1`,
        id,
      ],
      // A link to it that a job got still works.
      [
        "SELECT 1 FROM asset_uses WHERE asset_id = ? AND kind = 'run' AND used_at > ? LIMIT 1",
        id,
        now - INPUT_LINK_SECONDS * 1000,
      ],
      // A link to store it with still works, so it could come back.
      [
        `SELECT 1 FROM uploads u JOIN asset_versions v
           ON v.binding_id = u.binding_id AND v.object_key = u.object_key
         WHERE v.asset_id = ? AND u.expires_at > ? LIMIT 1`,
        id,
        now,
      ],
      [
        `SELECT 1 FROM asset_versions v WHERE v.asset_id = ?1 AND
           (v.trace_id IN (SELECT value FROM json_each(?2))
             OR (SELECT trace_id FROM runs WHERE id = ${RUN_OF}) IN (SELECT value FROM json_each(?2)))
         LIMIT 1`,
        id,
        JSON.stringify(active?.traceIds ?? []),
      ],
    ];
    return checks.some(([query, ...params]) => sql.exec(query, ...params).length > 0);
  }
}
