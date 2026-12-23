/**
 * How long files stay in the trash and which ones a cleanup suggests, for a
 * project or for all others. A rule only says what is suggested or allowed:
 * nothing here deletes or moves a file by itself.
 */

import type { LibraryIndex } from "./library-index.js";
import { DEFAULT_SCOPE, DEFAULT_TRASH_DAYS, type Policy } from "./trash-types.js";

interface PolicyRow {
  [column: string]: string | number | null;
  scope: string;
  trash_days: number | null;
  draft_days: number | null;
  name: string | null;
}

const SELECT = `SELECT p.scope, p.trash_days, p.draft_days, j.name FROM library_policies p
  LEFT JOIN projects j ON j.id = p.scope`;

export class PolicyStore {
  constructor(private readonly index: LibraryIndex) {}

  /** The rules of a project (null: files in no project), its own or the default ones. */
  of(projectId: string | null): Policy {
    const own = projectId && this.row(projectId);
    if (own) return own;
    const fallback = this.row(DEFAULT_SCOPE) ?? {
      scope: DEFAULT_SCOPE,
      projectName: null,
      trashDays: DEFAULT_TRASH_DAYS,
      draftDays: null,
      inherited: true,
    };
    if (projectId === null) return fallback;
    const projectName = this.index.projects.get(projectId)?.name ?? null;
    return { ...fallback, scope: projectId, projectName, inherited: true };
  }

  private row(scope: string): Policy | null {
    const row = this.index.sql.exec<PolicyRow>(`${SELECT} WHERE p.scope = ?`, scope)[0];
    return row ? toPolicy(row) : null;
  }

  /** The default first, then the projects that have rules of their own. */
  list(): Policy[] {
    const own = this.index.sql
      .exec<PolicyRow>(`${SELECT} WHERE p.scope <> ? ORDER BY j.name_key`, DEFAULT_SCOPE)
      .map(toPolicy);
    return [this.of(null), ...own];
  }

  /** `null` resets the scope to the rules it would have without its own. */
  set(
    scope: string,
    change: { trashDays?: number; draftDays?: number | null } | null,
  ): { policy: Policy } | { problem: "project_not_found" } {
    const projectId = scope === DEFAULT_SCOPE ? null : scope;
    if (projectId && !this.index.projects.get(projectId)) return { problem: "project_not_found" };
    if (change === null) {
      this.remove(scope);
    } else {
      const before = this.of(projectId);
      this.index.sql.exec(
        `INSERT INTO library_policies (scope, trash_days, draft_days, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (scope) DO UPDATE SET trash_days = excluded.trash_days,
           draft_days = excluded.draft_days, updated_at = excluded.updated_at`,
        scope,
        change.trashDays ?? before.trashDays,
        change.draftDays === undefined ? before.draftDays : change.draftDays,
        this.index.now(),
      );
    }
    return { policy: this.of(projectId) };
  }

  remove(scope: string): void {
    this.index.sql.exec("DELETE FROM library_policies WHERE scope = ?", scope);
  }
}

const toPolicy = (row: PolicyRow): Policy => ({
  scope: row.scope,
  projectName: row.name,
  trashDays: row.trash_days ?? DEFAULT_TRASH_DAYS,
  draftDays: row.draft_days,
  inherited: false,
});
