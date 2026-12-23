/**
 * What an AI model wrote about files, next to what people say about them.
 * People always win: their tags and descriptions are never changed here, and a
 * tag somebody took off a file is not put back.
 */

import type { AiAnswer } from "./ai-request.js";
import type { AiProvider } from "./ai-types.js";
import { MAX_TAGS_PER_ASSET } from "./asset-editor.js";
import type { LibraryIndex } from "./library-index.js";

export interface AiAuthor {
  provider: AiProvider;
  model: string;
  version: number;
  runId: string;
}

export class AiResults {
  constructor(private readonly index: LibraryIndex) {}

  /** Keep an answer. Returns false when the file is gone by now. */
  save(assetId: string, answer: AiAnswer, by: AiAuthor): boolean {
    const { sql } = this.index;
    const asset = this.index.get(assetId);
    if (!asset) return false;
    const at = this.index.now();
    const author = [by.version, by.provider, by.model, by.runId, at];
    if (asset.description?.source !== "user") {
      sql.exec(
        `INSERT OR REPLACE INTO asset_descriptions
           (asset_id, text, source, version, provider, model, run_id, created_at)
         VALUES (?, ?, 'ai', ?, ?, ?, ?, ?)`,
        assetId,
        answer.description,
        ...author,
      );
    }
    // The tags of an earlier answer make room for the new ones.
    this.removeTags(assetId);
    const taken = new Set([
      ...asset.tags.filter((tag) => !asset.aiTags.includes(tag)),
      ...sql
        .exec<{ tag: string }>(
          "SELECT tag FROM ai_tags WHERE asset_id = ? AND removed = 1",
          assetId,
        )
        .map(({ tag }) => tag),
    ]);
    const room = MAX_TAGS_PER_ASSET - (asset.tags.length - asset.aiTags.length);
    for (const tag of answer.tags.filter((t) => !taken.has(t)).slice(0, Math.max(0, room))) {
      sql.exec("INSERT INTO asset_tags (asset_id, tag) VALUES (?, ?)", assetId, tag);
      sql.exec(
        `INSERT INTO ai_tags (asset_id, tag, removed, version, provider, model, run_id, created_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
        assetId,
        tag,
        ...author,
      );
    }
    this.index.refreshSearch(assetId);
    return true;
  }

  private removeTags(assetId: string): void {
    const { sql } = this.index;
    sql.exec(
      `DELETE FROM asset_tags WHERE asset_id = ? AND tag IN
         (SELECT tag FROM ai_tags WHERE asset_id = ? AND removed = 0)`,
      assetId,
      assetId,
    );
    sql.exec("DELETE FROM ai_tags WHERE asset_id = ? AND removed = 0", assetId);
  }

  /** Take back everything a model wrote; returns how many files that changed. */
  clear(): number {
    const { sql } = this.index;
    return sql.transaction(() => {
      const ids = sql
        .exec<{ id: string }>(
          `SELECT asset_id AS id FROM asset_descriptions WHERE source = 'ai'
           UNION SELECT asset_id FROM ai_tags WHERE removed = 0`,
        )
        .map(({ id }) => id);
      sql.exec("DELETE FROM asset_descriptions WHERE source = 'ai'");
      for (const id of ids) {
        this.removeTags(id);
        this.index.refreshSearch(id);
      }
      return ids.length;
    });
  }
}

/** A person changed the description or tags of a file: what they say stays. */
export function noteEdit(
  index: LibraryIndex,
  assetId: string,
  version: number,
  change: { description?: string | null; removed: string[]; added: string[] },
): void {
  const { sql } = index;
  if (change.description === null) {
    sql.exec("DELETE FROM asset_descriptions WHERE asset_id = ?", assetId);
  } else if (change.description !== undefined) {
    sql.exec(
      `INSERT OR REPLACE INTO asset_descriptions
         (asset_id, text, source, version, provider, model, run_id, created_at)
       VALUES (?, ?, 'user', ?, NULL, NULL, NULL, ?)`,
      assetId,
      change.description,
      version,
      index.now(),
    );
  }
  for (const tag of change.removed) {
    sql.exec("UPDATE ai_tags SET removed = 1 WHERE asset_id = ? AND tag = ?", assetId, tag);
  }
  // Added by a person, so it is theirs from now on.
  for (const tag of change.added) {
    sql.exec("DELETE FROM ai_tags WHERE asset_id = ? AND tag = ?", assetId, tag);
  }
}
