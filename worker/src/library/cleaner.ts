/**
 * Finds files that the rules of their project call drafts, and moves them to
 * the trash when somebody carries the preview out. It never runs by itself
 * and never deletes anything.
 *
 * A draft is a file that commands made and nobody marked in any way: no
 * favorite, rating, color, tag, folder, alias, collection or review. A file
 * somebody rejected counts too, whatever else it is marked with except as a
 * favorite, by an alias or in a collection.
 */

import type { ReferenceFinder } from "./file-references.js";
import type { LibraryIndex } from "./library-index.js";
import type { PolicyStore } from "./policy-store.js";
import { planOf, planTime } from "./preview-plan.js";
import type { TrashStore } from "./trash-store.js";
import {
  type CleanupPlan,
  type CleanupReason,
  type CleanupRequest,
  type CleanupResult,
  DEFAULT_SCOPE,
  MAX_CLEANUP_FILES,
  daysToMs,
} from "./trash-types.js";

/** Files looked at for one preview; those that have to stay count too. */
const MAX_LOOKED_AT = 2_000;

/** Ends with the last time somebody or something touched the file. */
const UNTOUCHED = `a.trashed_at IS NULL AND a.favorite = 0 AND a.alias IS NULL
  AND NOT EXISTS (SELECT 1 FROM collection_assets c WHERE c.asset_id = a.id)
  AND (a.review = 'rejected' OR (a.review IS NULL AND a.source <> 'uploaded'
    AND a.rating IS NULL AND a.color IS NULL AND a.folder_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM asset_tags t WHERE t.asset_id = a.id)))
  AND max(a.created_at, a.indexed_at, a.updated_at,
    ifnull((SELECT max(used_at) FROM asset_uses u WHERE u.asset_id = a.id), 0))`;

export class Cleaner {
  constructor(
    private readonly index: LibraryIndex,
    private readonly policies: PolicyStore,
    private readonly references: ReferenceFinder,
    private readonly trash: TrashStore,
  ) {}

  async run(request: CleanupRequest): Promise<CleanupResult> {
    const { plan, scope } = request;
    if (scope && scope !== DEFAULT_SCOPE && !this.index.projects.get(scope)) {
      return { problem: "project_not_found" };
    }
    const now = this.index.now();
    const at = plan === null ? now : planTime(plan, now);
    if (at === null) return { problem: "plan_changed" };
    const found = this.find(request, at);
    const facts = factsOf(request, found);
    const current = await planOf("cleanup", at, facts);
    if (plan === null) return { ...found, plan: found.files.length > 0 ? current : null };
    if (plan !== current) return { problem: "plan_changed" };
    // Hashing let other requests in: look once more, now without a pause before the change.
    return this.index.sql.transaction((): CleanupResult => {
      const again = factsOf(request, this.find(request, at));
      if (JSON.stringify(again) !== JSON.stringify(facts)) return { problem: "plan_changed" };
      for (const { asset } of found.files) this.trash.mark(asset.id, "cleanup");
      return { ...found, plan: null };
    });
  }

  private find(request: CleanupRequest, at: number): Omit<CleanupPlan, "plan"> {
    const files: CleanupPlan["files"] = [];
    const kept = { shared: 0, in_use: 0, used_by_runs: 0, storage_disconnected: 0 };
    const candidates = this.candidates(request.scope, at);
    let more = candidates.length > MAX_LOOKED_AT;
    let bytes = 0;
    for (const { id, review } of candidates.slice(0, MAX_LOOKED_AT)) {
      const asset = this.index.get(id);
      if (!asset) continue;
      const references = this.references.of(id, request.active);
      if (references.shares.length > 0) kept.shared++;
      else if (references.running) kept.in_use++;
      else if (references.readBy > 0) kept.used_by_runs++;
      else if (asset.bindingId !== request.bindingId) kept.storage_disconnected++;
      else if (files.length === MAX_CLEANUP_FILES) {
        more = true;
        break;
      } else {
        const reason: CleanupReason = review === "rejected" ? "rejected" : "draft";
        files.push({ asset, reason, bytes: references.bytes });
        bytes += references.bytes;
      }
    }
    return { files, kept, bytes, more };
  }

  private candidates(scope: string | null, at: number) {
    const rules = this.policies.list();
    const limits = Object.fromEntries(
      rules.flatMap(({ scope, draftDays }) =>
        draftDays === null ? [] : [[scope, at - daysToMs(draftDays)]],
      ),
    );
    if (Object.keys(limits).length === 0) return [];
    const own = rules.map((rule) => rule.scope).filter((one) => one !== DEFAULT_SCOPE);
    const ruleOf = `CASE WHEN a.project_id IN (SELECT value FROM json_each(?2)) THEN a.project_id ELSE '${DEFAULT_SCOPE}' END`;
    const within = scope === DEFAULT_SCOPE ? `${ruleOf} = ?3` : "a.project_id = ?3";
    return this.index.sql.exec<{ id: string; review: string | null }>(
      `SELECT a.id, a.review FROM assets a
       WHERE ${UNTOUCHED} <= (SELECT value FROM json_each(?1) WHERE key = ${ruleOf})
         AND ${scope === null ? "?3 IS NULL" : within}
       ORDER BY a.created_at, a.id LIMIT ?4`,
      JSON.stringify(limits),
      JSON.stringify(own),
      scope,
      MAX_LOOKED_AT + 1,
    );
  }
}

const factsOf = (request: CleanupRequest, found: Omit<CleanupPlan, "plan">) => [
  request.scope,
  request.bindingId,
  found.files.map(({ asset, reason, bytes }) => [asset.id, asset.version, reason, bytes]),
];
