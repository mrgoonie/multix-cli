/**
 * Deletes files for good: the only code that removes the object of a library
 * file from the bucket. It takes files by id that are in the trash already,
 * and only together with the plan of a preview, so nothing is deleted that
 * nobody saw and nothing if something changed since.
 *
 * Before the first deletion it looks at everything again: links, runs, jobs
 * and workflows under way, other files at the same place, the connected
 * bucket and the objects themselves. Any doubt or storage error stops the
 * whole request. Then it writes down which objects go, deletes them, and only
 * then forgets the file. A file whose object could not be deleted stays in
 * the trash; nothing tries again by itself. A deletion that stood still for so
 * long that the file could be restored has lost it, and stops.
 */

import { logEvent } from "../redaction.js";
import { R2RequestError } from "../storage/r2-client.js";
import type { ReferenceFinder } from "./file-references.js";
import type { LibraryIndex } from "./library-index.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import { planOf, planTime } from "./preview-plan.js";
import type { TrashStore } from "./trash-store.js";
import type { PurgeBlocker, PurgeFile, PurgeRequest, PurgeResult } from "./trash-types.js";

interface StoredVersion {
  [column: string]: string | number | null;
  asset_id: string;
  version: number;
  binding_id: string;
  object_key: string;
  bytes: number;
  etag: string | null;
}

/** Everything the library knows about a file besides its row in `assets`. */
const PER_FILE = [
  "asset_versions",
  "asset_tags",
  "asset_descriptions",
  "ai_tags",
  "asset_embeddings",
  "asset_uses",
  "asset_analyses",
  "asset_segments",
  "asset_qa_runs",
  "collection_assets",
];

export interface PurgerDeps {
  index: LibraryIndex;
  trash: TrashStore;
  references: ReferenceFinder;
  /** Null when the account has no storage configured; throws when its settings cannot be read. */
  storage(): Promise<ConnectedStorage | null>;
  /** Name of the account's own folders: a key outside them is somebody else's. */
  accountName(): Promise<string>;
}

/** One file of a deletion, as its rows in `purged_objects` name it. */
interface Claim {
  id: string;
  startedAt: number;
}

export class Purger {
  constructor(private readonly deps: PurgerDeps) {}

  private get sql() {
    return this.deps.index.sql;
  }

  async run(request: PurgeRequest): Promise<PurgeResult> {
    const { index } = this.deps;
    let storage: ConnectedStorage | null;
    try {
      storage = await this.deps.storage();
    } catch {
      return { problem: "storage_error" };
    }
    if (!storage) return { problem: "storage_not_configured" };
    const account = await this.deps.accountName();
    const now = index.now();
    const at = request.plan === null ? now : planTime(request.plan, now);
    if (at === null) return { problem: "plan_changed" };
    const look = () => this.look(request, at, storage.binding.id, account);

    const files = look();
    // A repeated request finds its work done.
    const left = files.filter((file) => file.state !== "purged");
    if (left.length === 0) return { plan: null, files };
    const plan = await planOf("purge", at, this.facts(request, storage, files));
    const ready = left.every((file) => file.state === "ready");
    if (request.plan === null) return { plan: ready ? plan : null, files };
    if (plan !== request.plan) return { problem: "plan_changed" };

    const versions = left.flatMap(({ id }) => this.versions(id));
    const changed = new Set<string>();
    const gone = new Set<string>();
    try {
      for (const version of versions) {
        const head = await storage.client.headObject(storage.binding.bucket, version.object_key);
        if (!head) gone.add(version.object_key);
        else if (head.bytes !== version.bytes || differs(head.etag, version.etag)) {
          changed.add(version.asset_id);
        }
      }
    } catch (error) {
      if (error instanceof R2RequestError) return { problem: "storage_error" };
      throw error;
    }
    if (changed.size > 0) {
      const blocked = files.map(
        (file): PurgeFile =>
          changed.has(file.id) ? { ...file, state: "blocked", blockers: ["object_changed"] } : file,
      );
      return { problem: "purge_blocked", files: blocked };
    }

    // Other requests ran meanwhile. From this look to the note there is no pause.
    const startedAt = index.now();
    const claimed = this.sql.transaction(() => {
      const before = JSON.stringify(this.facts(request, storage, files));
      if (JSON.stringify(this.facts(request, storage, look())) !== before) return false;
      for (const version of versions) this.note(version, startedAt);
      return true;
    });
    if (!claimed) return { problem: "plan_changed" };

    const failed = new Set<string>();
    for (const { id } of left) {
      // After the first failure the bucket is not asked again.
      const claim: Claim = { id, startedAt };
      if (failed.size > 0) this.giveUp(claim);
      if (failed.size > 0 || !(await this.remove(claim, gone, storage))) failed.add(id);
    }
    return {
      plan: null,
      files: files.map((file) => ({ ...file, state: failed.has(file.id) ? "failed" : "purged" })),
    };
  }

  private versions(id: string): StoredVersion[] {
    return this.sql.exec<StoredVersion>(
      `SELECT asset_id, version, binding_id, object_key, bytes, etag FROM asset_versions
       WHERE asset_id = ? ORDER BY version`,
      id,
    );
  }

  private look(request: PurgeRequest, at: number, bindingId: string, account: string): PurgeFile[] {
    return request.ids.map((id): PurgeFile => {
      const file = this.deps.trash.get(id);
      if (!file) {
        const purged = this.wasPurged(id);
        return {
          id,
          file,
          references: null,
          blockers: purged ? [] : ["not_in_trash"],
          state: purged ? "purged" : "blocked",
        };
      }
      const references = this.deps.references.of(id, request.active);
      const versions = this.versions(id);
      const reasons: [PurgeBlocker, boolean][] = [
        ["trash_window", !request.skipWait && at < file.keptUntil],
        ["shared", references.shares.length > 0],
        ["in_use", references.running],
        ["storage_disconnected", versions.some((v) => v.binding_id !== bindingId)],
        ["shared_object", versions.some((v) => this.isShared(v, account))],
        ["purge_running", this.deps.trash.purgeState(id) === "running"],
      ];
      const blockers = reasons.filter(([, applies]) => applies).map(([reason]) => reason);
      return { id, file, references, blockers, state: blockers.length > 0 ? "blocked" : "ready" };
    });
  }

  private wasPurged(id: string): boolean {
    const known = this.sql.exec("SELECT 1 FROM assets WHERE id = ?", id).length > 0;
    const query = "SELECT 1 FROM purged_objects WHERE asset_id = ? AND state = 'done' LIMIT 1";
    return !known && this.sql.exec(query, id).length > 0;
  }

  /** The object is outside the account's folder, or another file is stored at a place with the same name. */
  private isShared({ asset_id, object_key }: StoredVersion, account: string): boolean {
    if (!object_key.includes(`/${account}/`)) return true;
    // One bucket may be known under two addresses, so the address does not count.
    const query = "SELECT 1 FROM asset_versions WHERE object_key = ? AND asset_id <> ? LIMIT 1";
    return this.sql.exec(query, object_key, asset_id).length > 0;
  }

  /** Everything a preview shows and a deletion relies on. */
  private facts(request: PurgeRequest, storage: ConnectedStorage, files: PurgeFile[]) {
    return [
      storage.binding.id,
      request.skipWait,
      files.map(({ id, file, references, blockers, state }) => [
        id,
        state,
        blockers,
        file?.trashedAt ?? null,
        references,
        this.versions(id).map((v) => [v.version, v.object_key, v.bytes, v.etag]),
      ]),
    ];
  }

  private note(version: StoredVersion, startedAt: number): void {
    this.sql.exec(
      `INSERT INTO purged_objects (binding_id, object_key, asset_id, bytes, state, started_at)
       VALUES (?, ?, ?, ?, 'deleting', ?)
       ON CONFLICT (binding_id, object_key) DO UPDATE SET state = 'deleting',
         started_at = excluded.started_at, finished_at = NULL`,
      version.binding_id,
      version.object_key,
      version.asset_id,
      version.bytes,
      startedAt,
    );
  }

  /**
   * Whether the file is still in the trash and this deletion's to delete. A restore, and a later
   * deletion, are possible once this one has said nothing for a while: then it is not. Saying yes
   * starts that while anew.
   */
  private holds(claim: Claim): boolean {
    const { sql } = this;
    return sql.transaction(() => {
      const mine = sql.exec(
        `SELECT 1 FROM purged_objects p JOIN assets a ON a.id = p.asset_id
         WHERE p.asset_id = ? AND p.state = 'deleting' AND p.started_at = ?
           AND a.trashed_at IS NOT NULL LIMIT 1`,
        claim.id,
        claim.startedAt,
      );
      if (mine.length === 0) return false;
      const now = this.deps.index.now();
      sql.exec(
        "UPDATE purged_objects SET started_at = ? WHERE asset_id = ? AND state = 'deleting'",
        now,
        claim.id,
      );
      claim.startedAt = now;
      return true;
    });
  }

  private giveUp({ id, startedAt }: Claim): void {
    this.sql.exec(
      `UPDATE purged_objects SET state = 'failed'
       WHERE asset_id = ? AND state = 'deleting' AND started_at = ?`,
      id,
      startedAt,
    );
  }

  /** Delete the objects of one file, then the file. False: it stays in the library. */
  private async remove(
    claim: Claim,
    gone: Set<string>,
    storage: ConnectedStorage,
  ): Promise<boolean> {
    const { id } = claim;
    const lost = (): false => {
      logEvent("warn", "library_purge_lost", { asset: id });
      return false;
    };
    try {
      for (const { object_key: key, version } of this.versions(id)) {
        if (!this.holds(claim)) return lost();
        if (!gone.has(key)) await storage.client.deleteObject(storage.binding.bucket, key);
        this.deps.index.markMissing(id, true, version);
      }
    } catch (error) {
      this.giveUp(claim);
      logEvent("warn", "library_purge_failed", {
        asset: id,
        status: error instanceof R2RequestError ? error.status : 0,
      });
      if (error instanceof R2RequestError) return false;
      throw error;
    }
    if (!this.holds(claim)) return lost();
    this.sql.transaction(() => {
      this.sql.exec(
        "UPDATE purged_objects SET state = 'done', finished_at = ? WHERE asset_id = ?",
        this.deps.index.now(),
        id,
      );
      this.sql.exec(
        `INSERT OR REPLACE INTO analysis_pending (asset_id, version)
         SELECT asset_id, version FROM asset_analyses WHERE asset_id = ?
         AND EXISTS (SELECT 1 FROM library_meta WHERE key = 'd1_video_qa')`,
        id,
      );
      this.sql.exec(
        `INSERT OR REPLACE INTO qa_pending (asset_id, version, run_key)
         SELECT asset_id, version, run_key FROM asset_qa_runs WHERE asset_id = ?
         AND EXISTS (SELECT 1 FROM library_meta WHERE key = 'd1_video_qa')`,
        id,
      );
      for (const table of PER_FILE) {
        this.sql.exec(`DELETE FROM ${table} WHERE asset_id = ?`, id);
      }
      this.sql.exec("DELETE FROM share_items WHERE asset_id = ?", id);
      this.sql.exec("DELETE FROM assets WHERE id = ?", id);
    });
    return true;
  }
}

/** Compared only when both are known. */
const differs = (now: string | null, known: string | null): boolean =>
  now !== null && known !== null && now !== known;
