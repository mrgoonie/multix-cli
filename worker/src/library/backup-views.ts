/** Restores as clients see them. */

import type { Restore } from "./backup-types.js";

const iso = (time: number): string => new Date(time).toISOString();

export function restoreView(restore: Restore) {
  const { files, report, startedAt, restoredAt, finishedAt } = restore;
  const { waiting, ...found } = files;
  const left = files.missing + files.different;
  const conflicts = report.conflict_count;
  return {
    id: restore.id,
    backup_id: restore.backupId,
    /**
     * `checking`: the library is back and its files are being looked up;
     * `complete`: everything is there; `partial`: see `files` and `report`.
     */
    state:
      restore.state === "checking"
        ? ("checking" as const)
        : left + conflicts + report.disconnected > 0
          ? ("partial" as const)
          : ("complete" as const),
    snapshot: {
      created_at: iso(restore.snapshotAt),
      /** How old the backup was when it was restored: changes since then are not in it. */
      age_seconds: Math.max(0, Math.round((startedAt - restore.snapshotAt) / 1000)),
      schema_version: restore.schemaVersion,
      project: restore.project,
    },
    report,
    files: {
      total: Object.values(files).reduce((sum, n) => sum + n, 0),
      waiting,
      ...found,
      /** Files that stay in a bucket which is not connected; nobody looked for them. */
      disconnected: report.disconnected,
    },
    started_at: iso(startedAt),
    restored_at: iso(restoredAt),
    finished_at: finishedAt === null ? null : iso(finishedAt),
    /** From the request to the last file looked up; null until then. */
    recovery_seconds: finishedAt === null ? null : (finishedAt - startedAt) / 1000,
    error: restore.error,
  };
}
export type RestoreView = ReturnType<typeof restoreView>;
