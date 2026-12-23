/**
 * Projects files belong to. A job or an upload may name its project with a
 * label; the first file with a new label creates the project. Renaming one
 * keeps its id and the labels that lead to it, so files that arrive later with
 * the old label still join it.
 */

import type { SqlPort } from "../usage/sql-port.js";
import type { Project, ProjectProblem } from "./library-types.js";
import { searchable } from "./media-kind.js";
import { nameKey, newId } from "./names.js";

export const MAX_PROJECTS = 500;

export type ProjectResult = { project: Project } | { problem: ProjectProblem };

interface ProjectRow {
  [column: string]: string | number | null;
  id: string;
  name: string;
  created_at: number;
  files: number;
}

const SELECT = `SELECT p.*, (SELECT count(*) FROM assets a
    WHERE a.project_id = p.id AND a.trashed_at IS NULL) AS files FROM projects p`;

const toProject = (row: ProjectRow): Project => ({
  id: row.id,
  name: row.name,
  files: Number(row.files),
  createdAt: row.created_at,
});

export class ProjectStore {
  constructor(
    private readonly sql: SqlPort,
    private readonly now: () => number,
  ) {}

  list(): Project[] {
    return this.sql.exec<ProjectRow>(`${SELECT} ORDER BY p.name_key`).map(toProject);
  }

  get(id: string): Project | null {
    const row = this.sql.exec<ProjectRow>(`${SELECT} WHERE p.id = ?`, id)[0];
    return row ? toProject(row) : null;
  }

  private named(name: string): string | null {
    const row = this.sql.exec<{ id: string }>(
      "SELECT id FROM projects WHERE name_key = ?",
      nameKey(name),
    )[0];
    return row?.id ?? null;
  }

  /** Files that carry `label` from now on belong to this project. */
  private claim(label: string, id: string): void {
    this.sql.exec(
      `INSERT INTO project_labels (label_key, project_id) VALUES (?, ?)
       ON CONFLICT (label_key) DO UPDATE SET project_id = excluded.project_id`,
      nameKey(label),
      id,
    );
  }

  create(name: string): ProjectResult {
    if (this.named(name)) return { problem: "name_taken" };
    const total = Number(this.sql.exec("SELECT count(*) AS n FROM projects")[0]?.n);
    if (total >= MAX_PROJECTS) return { problem: "limit_reached" };
    const id = newId("prj");
    const at = this.now();
    this.sql.exec(
      "INSERT INTO projects (id, name, name_key, search_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      name,
      nameKey(name),
      searchable(name),
      at,
      at,
    );
    this.claim(name, id);
    return { project: this.get(id) as Project };
  }

  /**
   * The project of a recorded label, created when it is new. Null without a
   * label, or when there are too many projects: the file keeps its label.
   */
  forLabel(label: string | null | undefined): string | null {
    if (!label) return null;
    const known = this.sql.exec<{ project_id: string }>(
      "SELECT project_id FROM project_labels WHERE label_key = ?",
      nameKey(label),
    )[0];
    if (known) return known.project_id;
    const created = this.create(label);
    return "project" in created ? created.project.id : null;
  }

  rename(id: string, name: string): ProjectResult {
    const project = this.get(id);
    if (!project) return { problem: "project_not_found" };
    const other = this.named(name);
    if (other !== null && other !== id) return { problem: "name_taken" };
    this.sql.exec(
      "UPDATE projects SET name = ?, name_key = ?, search_text = ?, updated_at = ? WHERE id = ?",
      name,
      nameKey(name),
      searchable(name),
      this.now(),
      id,
    );
    this.claim(name, id);
    return { project: { ...project, name } };
  }

  /** Remove a project; its files stay, are in no project and lose their alias in it. */
  remove(id: string): ProjectResult {
    const project = this.get(id);
    if (!project) return { problem: "project_not_found" };
    this.sql.transaction(() => {
      this.sql.exec("DELETE FROM projects WHERE id = ?", id);
      this.sql.exec("DELETE FROM project_labels WHERE project_id = ?", id);
      this.sql.exec("UPDATE assets SET project_id = NULL, alias = NULL WHERE project_id = ?", id);
    });
    return { project };
  }
}
