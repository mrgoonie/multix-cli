/**
 * Video analyses in the index: one per version of a file, and one row per time
 * range so that ranges can be searched. Saving again replaces the analysis.
 */

import {
  ANALYSIS_FORMAT,
  type Analysis,
  type Segment,
  type Verdict,
} from "../../../src/video-analysis/analysis-document.js";
import { foldText, queryWords, segmentText } from "../../../src/video-analysis/segment-match.js";
import type { LibraryIndex } from "./library-index.js";

export interface SegmentFilter {
  q?: string;
  verdicts?: Verdict[];
  minSeconds?: number;
  provider?: string;
  model?: string;
  assetId?: string;
  /** A project id or the label files carry. */
  project?: string;
  limit: number;
  offset: number;
}

export interface FoundSegment {
  assetId: string;
  version: number;
  name: string;
  projectName: string | null;
  provider: string | null;
  model: string | null;
  position: number;
  segment: Segment;
}

export class AnalysisStore {
  constructor(private readonly index: LibraryIndex) {}

  private get sql() {
    return this.index.sql;
  }

  /** False when the library has no such version. */
  save(assetId: string, version: number, analysis: Analysis): boolean {
    const file = this.sql.exec(
      "SELECT a.id FROM assets a JOIN asset_versions v ON v.asset_id = a.id WHERE a.id = ? AND v.version = ? AND a.trashed_at IS NULL",
      assetId,
      version,
    )[0];
    if (!file) return false;
    const { generation, analyzer, summary, segments } = analysis;
    this.sql.transaction(() => {
      for (const table of ["asset_analyses", "asset_segments"]) {
        this.sql.exec(`DELETE FROM ${table} WHERE asset_id = ? AND version = ?`, assetId, version);
      }
      this.sql.exec(
        `INSERT INTO asset_analyses (asset_id, version, summary, generation_json, analyzer_json,
           provider, model, context_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        assetId,
        version,
        summary,
        JSON.stringify(generation),
        JSON.stringify(analyzer),
        generation.provider,
        generation.model,
        foldText(generation.prompt ?? ""),
        this.index.now(),
      );
      segments.forEach((segment, position) => {
        this.sql.exec(
          `INSERT INTO asset_segments (asset_id, version, position, start_s, end_s, verdict,
             segment_json, search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          assetId,
          version,
          position,
          segment.start_s,
          segment.end_s,
          segment.verdict,
          JSON.stringify(segment),
          segmentText(segment),
        );
      });
      this.sql.exec(
        `INSERT OR REPLACE INTO analysis_pending (asset_id, version)
         SELECT ?, ? FROM library_meta WHERE key = 'd1_video_qa'`,
        assetId,
        version,
      );
    });
    return true;
  }

  get(assetId: string, version: number): Analysis | null {
    const row = this.sql.exec<{
      summary: string;
      generation_json: string;
      analyzer_json: string;
    }>(
      "SELECT summary, generation_json, analyzer_json FROM asset_analyses WHERE asset_id = ? AND version = ?",
      assetId,
      version,
    )[0];
    if (!row) return null;
    const segments = this.sql.exec<{ segment_json: string }>(
      "SELECT segment_json FROM asset_segments WHERE asset_id = ? AND version = ? ORDER BY position",
      assetId,
      version,
    );
    return {
      format: ANALYSIS_FORMAT,
      summary: row.summary,
      segments: segments.map((s) => JSON.parse(s.segment_json)),
      generation: JSON.parse(row.generation_json),
      analyzer: JSON.parse(row.analyzer_json),
    };
  }

  /** Ranges of current versions of files that are not in the trash, newest analysis first. */
  search(filter: SegmentFilter): FoundSegment[] {
    const where = ["a.trashed_at IS NULL", "s.version = a.current_version"];
    const values: (string | number)[] = [];
    const add = (sql: string, ...more: (string | number)[]) => {
      where.push(sql);
      values.push(...more);
    };
    for (const word of queryWords(filter.q)) {
      add("instr(s.search_text || ' ' || a.search_text || ' ' || x.context_text, ?) > 0", word);
    }
    if (filter.verdicts?.length) {
      add(`s.verdict IN (${filter.verdicts.map(() => "?").join(", ")})`, ...filter.verdicts);
    }
    if (filter.minSeconds) add("s.end_s - s.start_s >= ?", filter.minSeconds);
    if (filter.provider) add("x.provider = ?", filter.provider);
    if (filter.model) add("x.model = ?", filter.model);
    if (filter.assetId) add("a.id = ?", filter.assetId);
    if (filter.project) add("(a.project_id = ? OR a.project = ?)", filter.project, filter.project);
    const rows = this.sql.exec<{
      asset_id: string;
      version: number;
      name: string;
      project: string | null;
      provider: string | null;
      model: string | null;
      position: number;
      segment_json: string;
    }>(
      `SELECT s.asset_id, s.version, a.name, coalesce(p.name, a.project) AS project, x.provider,
         x.model, s.position, s.segment_json
       FROM asset_segments s
       JOIN asset_analyses x ON x.asset_id = s.asset_id AND x.version = s.version
       JOIN assets a ON a.id = s.asset_id
       LEFT JOIN projects p ON p.id = a.project_id
       WHERE ${where.join(" AND ")}
       ORDER BY x.created_at DESC, s.asset_id, s.position
       LIMIT ? OFFSET ?`,
      ...values,
      filter.limit,
      filter.offset,
    );
    return rows.map((row) => ({
      assetId: row.asset_id,
      version: row.version,
      name: row.name,
      projectName: row.project,
      provider: row.provider,
      model: row.model,
      position: row.position,
      segment: JSON.parse(row.segment_json),
    }));
  }
}
