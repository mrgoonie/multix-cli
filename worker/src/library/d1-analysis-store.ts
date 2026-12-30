/** Video analyses in a shared D1 database, scoped to the authenticated account. */

import {
  ANALYSIS_FORMAT,
  type Analysis,
  type Segment,
} from "../../../src/video-analysis/analysis-document.js";
import { foldText, queryWords, segmentText } from "../../../src/video-analysis/segment-match.js";
import type { FoundSegment, SegmentFilter } from "./analysis-store.js";

export interface AnalysisSource {
  assetId: string;
  version: number;
  createdAt: number;
  analysis: Analysis;
}

/** Current, visible files selected by the library, in newest-analysis-first order. */
export type AnalysisFile = {
  assetId: string;
  version: number;
  name: string;
  projectName: string | null;
  searchText: string;
};

// D1 limits a single string to 2 MB. A full analysis may exceed that, but a
// validated segment and its folded text fit comfortably in a chunk.
const CHUNK_BYTES = 1_000_000;

function* segmentChunks(segments: Segment[]) {
  const encoder = new TextEncoder();
  let rows: string[] = [];
  let bytes = 2;
  let position = 0;
  for (const segment of segments) {
    const row = JSON.stringify([segment, segmentText(segment)]);
    const size = encoder.encode(row).byteLength + 1;
    if (rows.length && bytes + size > CHUNK_BYTES) {
      yield { position, json: `[${rows.join(",")}]` };
      position += rows.length;
      rows = [];
      bytes = 2;
    }
    rows.push(row);
    bytes += size;
  }
  if (rows.length) yield { position, json: `[${rows.join(",")}]` };
}

// Start from the authorized files so SQLite probes both primary keys instead
// of scanning all segments in the account. JSON lists keep the bind count fixed.
const MATCHING_SEGMENTS = `FROM json_each(?1) f
  CROSS JOIN video_analyses a
  CROSS JOIN video_segments s
  WHERE a.account_id = ?2 AND a.asset_id = f.value ->> 'assetId' AND a.version = f.value ->> 'version'
    AND s.account_id = a.account_id AND s.asset_id = a.asset_id AND s.version = a.version
    AND (?3 IS NULL OR a.provider = ?3) AND (?4 IS NULL OR a.model = ?4)
    AND s.end_s - s.start_s >= ?5
    AND (?6 IS NULL OR s.verdict IN (SELECT value FROM json_each(?6)))
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?7) w
      WHERE instr(s.search_text, w.value) = 0
        AND instr(f.value ->> 'searchText', w.value) = 0
        AND instr(a.context_text, w.value) = 0
    )`;

const COUNT = ["SELECT count(*) AS n", MATCHING_SEGMENTS].join("\n");
const SEARCH = [
  `SELECT a.asset_id AS assetId, a.version, f.value ->> 'name' AS name,
     f.value ->> 'projectName' AS projectName, a.provider, a.model, s.position, s.segment_json`,
  MATCHING_SEGMENTS,
  "ORDER BY CAST(f.key AS INTEGER), s.position LIMIT ?8 OFFSET ?9",
].join("\n");

export class D1AnalysisStore {
  constructor(
    private readonly db: D1Database,
    private readonly account: string,
  ) {}

  private deletion(assetId: string, version: number) {
    return this.db
      .prepare("DELETE FROM video_analyses WHERE account_id = ? AND asset_id = ? AND version = ?")
      .bind(this.account, assetId, version);
  }

  async remove(assetId: string, version: number): Promise<void> {
    await this.deletion(assetId, version).run();
  }

  /** Cascading delete and replacement share a transaction, even for multi-chunk reports. */
  async put({ assetId, version, createdAt, analysis }: AnalysisSource): Promise<void> {
    const { generation, analyzer, summary, segments } = analysis;
    const statements = [
      this.deletion(assetId, version),
      this.db
        .prepare(
          `INSERT INTO video_analyses (account_id, asset_id, version, summary, generation_json,
             analyzer_json, provider, model, context_text, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          this.account,
          assetId,
          version,
          summary,
          JSON.stringify(generation),
          JSON.stringify(analyzer),
          generation.provider,
          generation.model,
          foldText(generation.prompt ?? ""),
          createdAt,
        ),
    ];
    const insert = this.db.prepare(
      `INSERT INTO video_segments (account_id, asset_id, version, position, start_s, end_s,
         verdict, segment_json, search_text)
       SELECT ?, ?, ?, ? + key, value ->> '$[0].start_s', value ->> '$[0].end_s',
         value ->> '$[0].verdict', value -> 0, value ->> 1 FROM json_each(?)`,
    );
    for (const chunk of segmentChunks(segments)) {
      statements.push(insert.bind(this.account, assetId, version, chunk.position, chunk.json));
    }
    await this.db.batch(statements);
  }

  async get(assetId: string, version: number): Promise<Analysis | null> {
    // Read metadata and ranges from the same snapshot without repeating the prompt per range.
    const [header, ranges] = (await this.db.batch([
      this.db
        .prepare(
          `SELECT summary, generation_json, analyzer_json FROM video_analyses
           WHERE account_id = ? AND asset_id = ? AND version = ?`,
        )
        .bind(this.account, assetId, version),
      this.db
        .prepare(
          `SELECT segment_json FROM video_segments
           WHERE account_id = ? AND asset_id = ? AND version = ? ORDER BY position`,
        )
        .bind(this.account, assetId, version),
    ])) as [
      D1Result<{ summary: string; generation_json: string; analyzer_json: string }>,
      D1Result<{ segment_json: string }>,
    ];
    const row = header.results[0];
    if (!row) return null;
    return {
      format: ANALYSIS_FORMAT,
      summary: row.summary,
      generation: JSON.parse(row.generation_json),
      analyzer: JSON.parse(row.analyzer_json),
      segments: ranges.results.map((s) => JSON.parse(s.segment_json)),
    };
  }

  private parameters(filter: SegmentFilter, files: AnalysisFile[]) {
    return [
      JSON.stringify(filter.assetId ? files.filter((f) => f.assetId === filter.assetId) : files),
      this.account,
      filter.provider ?? null,
      filter.model ?? null,
      filter.minSeconds ?? 0,
      filter.verdicts?.length ? JSON.stringify(filter.verdicts) : null,
      JSON.stringify(queryWords(filter.q)),
    ];
  }

  async count(filter: SegmentFilter, files: AnalysisFile[]): Promise<number> {
    if (!files.length) return 0;
    const count = await this.db
      .prepare(COUNT)
      .bind(...this.parameters(filter, files))
      .first<number>("n");
    return count ?? 0;
  }

  async search(filter: SegmentFilter, files: AnalysisFile[]): Promise<FoundSegment[]> {
    if (!files.length) return [];
    const { results } = await this.db
      .prepare(SEARCH)
      .bind(...this.parameters(filter, files), filter.limit, filter.offset)
      .all<Omit<FoundSegment, "segment"> & { segment_json: string }>();
    return results.map(({ segment_json, ...row }) => ({
      ...row,
      segment: JSON.parse(segment_json),
    }));
  }
}
