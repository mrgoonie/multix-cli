/**
 * The trash, rules, cleanups, duplicates, missing files and deleting for
 * good. Part of LibraryService, with the same rules: it checks input, shapes
 * answers and raises LibraryError.
 *
 * Only `purge` removes anything from the bucket, and the route or page that
 * calls it has to check that the caller may.
 */

import type { AccountLibraryStub } from "./account-library.js";
import { bad, flag, isEmpty, text, wholeNumber } from "./input-checks.js";
import { LibraryError, type LibraryErrorCode } from "./library-errors.js";
import { DEFAULT_ASSET_PAGE, MAX_ASSET_PAGE, isAssetCursor } from "./library-index.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import { type Asset, type Backfill, PROJECT_ID_RE } from "./library-types.js";
import { type AssetView, assetView, parseAssetId } from "./library-views.js";
import { NONE } from "./organise-input.js";
import {
  type ActiveWork,
  type CleanupPlan,
  DEFAULT_SCOPE,
  type FileReferences,
  MAX_POLICY_DAYS,
  MAX_PURGE_FILES,
  MAX_PURGE_OBJECTS,
  type Policy,
  type PurgeBlocker,
  type PurgeFile,
  type TrashedFile,
} from "./trash-types.js";

const PLAN_CHANGED =
  "Something changed since this preview, or it is older than an hour, so nothing was done: preview it again";

export const PURGE_BLOCKER_TEXT: Record<PurgeBlocker, string> = {
  not_in_trash: "it is not in the trash",
  trash_window: "it has not been in the trash long enough: wait, or pass skip_wait",
  shared: "a public link shows it: revoke the link first",
  in_use:
    "a job, a workflow or the link of a recent upload may still use it: wait until that ended",
  shared_object: "another file may be stored in the same object",
  storage_disconnected: "it is in a bucket that is not connected",
  object_changed: "the bucket has other content in its place",
  purge_running: "it is being deleted already",
};

const iso = (time: number): string => new Date(time).toISOString();

interface StorageAccess {
  connected(): Promise<ConnectedStorage | null>;
  /** Fails when there is none. */
  required(): Promise<ConnectedStorage>;
}

const referencesView = (r: FileReferences) => ({
  /** Working public links that show it. */
  public_links: r.shares,
  collections: r.collections,
  /** Runs that read it; what they made stays, and shows this input as gone. */
  used_by_runs: r.readBy,
  /** A job or workflow under way may still read it, or an upload link still write it. */
  in_use: r.running,
  versions: r.versions,
  /** Bytes of all its versions. */
  bytes: r.bytes,
});
export type ReferencesView = ReturnType<typeof referencesView>;

const policyView = (policy: Policy) => ({
  /** Project id, or `default` for files whose project has no rules of its own. */
  scope: policy.scope,
  project: policy.projectName,
  trash_days: policy.trashDays,
  /** null: a cleanup never suggests unmarked files. */
  draft_days: policy.draftDays,
  /** true: nobody set rules for this scope, and these count for it. */
  inherited: policy.inherited,
});
export type PolicyView = ReturnType<typeof policyView>;

function checkView(run: Backfill) {
  return {
    id: run.id,
    state: run.state,
    /** Objects in your folders of the bucket. */
    objects: run.scanned,
    present: run.existing + run.added,
    /** Files that were marked missing and are back. */
    found_again: run.added,
    missing: run.missing,
    /** Objects that are not in the library; nothing is done with them. */
    unknown_objects: run.excluded,
    /** Files whose object has another size now. */
    changed: run.conflicts,
    error: run.error,
    started_at: iso(run.startedAt),
    updated_at: iso(run.updatedAt),
  };
}

export class LibraryTrash {
  constructor(
    private readonly index: AccountLibraryStub,
    private readonly storage: StorageAccess,
    /** Fails when it cannot be told, so that nothing is deleted on a guess. */
    private readonly activeWork: () => Promise<ActiveWork>,
  ) {}

  /** Ids of files; one that is malformed is a file that is not found. */
  private ids(value: unknown, max: number): string[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > max) {
      return bad(`ids must be a list of 1 to ${max} file ids`);
    }
    return [...new Set(value.map((id) => parseAssetId(id) ?? String(id).slice(0, 128)))];
  }

  private fileView(file: TrashedFile, storage: ConnectedStorage | null) {
    return {
      asset: assetView(file.asset, storage),
      trashed_at: iso(file.trashedAt),
      /** From then on it can be deleted for good without skip_wait; nothing does so by itself. */
      kept_until: iso(file.keptUntil),
      /** `user`, or `cleanup` when a cleanup put it there. */
      reason: file.reason,
      bytes: file.bytes,
      versions: file.versions,
      /** An earlier try to delete it for good did not finish: try again, or restore it. */
      purge_failed: file.purgeFailed,
    };
  }

  /** Newest first. */
  async list(input: { cursor?: unknown; limit?: unknown } = {}) {
    const cursor = text(input.cursor, "cursor", 128) ?? null;
    if (cursor !== null && !isAssetCursor(cursor)) {
      bad("cursor is not valid: pass next_cursor of the previous page unchanged");
    }
    const limit = isEmpty(input.limit)
      ? DEFAULT_ASSET_PAGE
      : wholeNumber(input.limit, "limit", 1, MAX_ASSET_PAGE);
    const [page, storage, { trash }] = await Promise.all([
      this.index.trash(cursor, limit),
      this.storage.connected(),
      this.index.stats(),
    ]);
    return {
      files: page.files.map((file) => this.fileView(file, storage)),
      next_cursor: page.nextCursor,
      total: trash,
    };
  }

  /** Put files in the trash, or with `dry_run` only say what has to do with them. */
  async add(input: { ids?: unknown; dry_run?: unknown }) {
    const ids = this.ids(input.ids, MAX_ASSET_PAGE);
    const dryRun = isEmpty(input.dry_run) ? false : flag(input.dry_run, "dry_run");
    const [answers, storage] = await Promise.all([
      this.index.trashAssets(ids, dryRun),
      this.storage.connected(),
    ]);
    const results = answers.map(({ id, asset, references }) => ({
      id,
      ok: asset !== null,
      asset: asset && assetView(asset, storage),
      references: references && referencesView(references),
      error: asset ? null : failure("not_found", "File not found"),
    }));
    const done = results.filter((result) => result.ok);
    return {
      dry_run: dryRun,
      trashed: dryRun ? 0 : done.length,
      failed: results.length - done.length,
      /** What the files take up in the bucket; the trash frees nothing. */
      bytes: done.reduce((sum, { references }) => sum + (references?.bytes ?? 0), 0),
      results,
    };
  }

  /** The files come back under the same id, with everything that was said about them. */
  async restore(input: { ids?: unknown }) {
    const ids = this.ids(input.ids, MAX_ASSET_PAGE);
    const [answers, storage] = await Promise.all([
      this.index.restoreAssets(ids),
      this.storage.connected(),
    ]);
    const results = answers.map(({ id, asset, aliasDropped, problem }) => ({
      id,
      ok: asset !== null,
      asset: asset && assetView(asset, storage),
      /** Another file of its project took its alias meanwhile. */
      alias_dropped: aliasDropped,
      error:
        problem === "purge_running"
          ? failure(problem, "This file is being deleted for good right now")
          : problem && failure(problem, "This file is not in the trash"),
    }));
    const restored = results.filter((result) => result.ok).length;
    return { restored, failed: results.length - restored, results };
  }

  async duplicates(input: { page?: unknown } = {}) {
    const page = isEmpty(input.page) ? 1 : wholeNumber(input.page, "page", 1, 100_000);
    const [found, storage] = await Promise.all([
      this.index.duplicates(page),
      this.storage.connected(),
    ]);
    return {
      groups: found.groups.map(({ sha256, bytes, copies, files }) => ({
        sha256,
        bytes,
        copies,
        /** What all copies but one take up. */
        extra_bytes: bytes * (copies - 1),
        files: files.map((file) => assetView(file, storage)),
      })),
      next_page: found.more ? page + 1 : null,
      /** Files whose checksum is not known, so nobody can tell. */
      unchecked: found.unchecked,
    };
  }

  async policies() {
    return { policies: (await this.index.policies()).map(policyView) };
  }

  private scope(value: unknown): string {
    if (value === DEFAULT_SCOPE) return DEFAULT_SCOPE;
    if (isEmpty(value)) bad(`Say which rules: a project id, or ${DEFAULT_SCOPE}`);
    if (typeof value === "string" && PROJECT_ID_RE.test(value)) return value;
    throw new LibraryError("project_not_found", "Project not found");
  }

  private async change(...args: Parameters<AccountLibraryStub["setPolicy"]>): Promise<PolicyView> {
    const result = await this.index.setPolicy(...args);
    if ("problem" in result) throw new LibraryError(result.problem, "Project not found");
    return policyView(result.policy);
  }

  /** What is left out stays as it is. */
  async setPolicy(scope: unknown, input: { trash_days?: unknown; draft_days?: unknown }) {
    const { trash_days: trash, draft_days: draft } = input;
    if (trash === undefined && draft === undefined) bad("Give trash_days, draft_days or both");
    const days = (value: unknown, name: string) => wholeNumber(value, name, 1, MAX_POLICY_DAYS);
    return this.change(this.scope(scope), {
      ...(trash === undefined ? {} : { trashDays: days(trash, "trash_days") }),
      ...(draft === undefined
        ? {}
        : { draftDays: draft === null || draft === NONE ? null : days(draft, "draft_days") }),
    });
  }

  /** The scope has no rules of its own any more. */
  async resetPolicy(scope: unknown): Promise<PolicyView> {
    return this.change(this.scope(scope), null);
  }

  private planInput(value: unknown): string | null {
    return text(value, "plan", 100) ?? null;
  }

  private async active(): Promise<ActiveWork> {
    try {
      return await this.activeWork();
    } catch {
      throw new LibraryError(
        "unavailable",
        "It cannot be told which workflows are under way, so nothing was done: try again shortly",
      );
    }
  }

  /**
   * Which files the rules call drafts; with the `plan` of that preview, move
   * exactly those to the trash. The bucket is asked first, because a file
   * whose storage cannot be reached is not judged.
   */
  async cleanup(input: { project?: unknown; plan?: unknown }) {
    const plan = this.planInput(input.plan);
    const scope = isEmpty(input.project) ? null : this.scope(input.project);
    const [storage, active] = await Promise.all([this.storage.required(), this.active()]);
    try {
      await storage.client.listObjects(storage.binding.bucket, "", { maxKeys: 1 });
    } catch {
      throw storageError();
    }
    const result = await this.index.cleanup({
      scope,
      bindingId: storage.binding.id,
      active,
      plan,
    });
    if ("problem" in result) {
      throw result.problem === "plan_changed"
        ? new LibraryError("plan_changed", PLAN_CHANGED)
        : new LibraryError(result.problem, "Project not found");
    }
    return cleanupView(result, plan === null, storage);
  }

  /**
   * What deleting these files of the trash for good would remove; with the
   * `plan` of that preview, do it. All of them or, when anything is in the
   * way, none.
   */
  async purge(input: { ids?: unknown; skip_wait?: unknown; plan?: unknown }) {
    const ids = this.ids(input.ids, MAX_PURGE_FILES);
    const skipWait = isEmpty(input.skip_wait) ? false : flag(input.skip_wait, "skip_wait");
    const plan = this.planInput(input.plan);
    const [storage, active] = await Promise.all([this.storage.required(), this.active()]);
    const result = await this.index.purge({ ids, skipWait, active, plan });
    if ("problem" in result) {
      if (result.problem === "plan_changed") throw new LibraryError("plan_changed", PLAN_CHANGED);
      if (result.problem === "storage_error") throw storageError();
      if (result.problem === "purge_blocked") throw blocked(result.files ?? []);
      if (result.problem === "analysis_pending") {
        throw new LibraryError(
          "unavailable",
          "File deletion reached storage, but video analysis deletion is pending. The library will retry.",
        );
      }
      throw new LibraryError(result.problem, "No output storage is set up");
    }
    const { files } = result;
    const objects = files.reduce((sum, { file }) => sum + (file?.versions ?? 0), 0);
    if (plan === null && files.length > 1 && objects > MAX_PURGE_OBJECTS) {
      bad(
        `These files have ${objects} versions together, and one request deletes at most ${MAX_PURGE_OBJECTS}: name fewer files`,
      );
    }
    const count = (state: PurgeFile["state"]) => files.filter((f) => f.state === state).length;
    return {
      preview: plan === null,
      /** Pass it to delete them; null: something is in the way, or there is nothing left to delete. */
      plan: result.plan,
      purged: count("purged"),
      failed: count("failed"),
      blocked: count("blocked"),
      /** Freed in the bucket; in a preview, what would be. */
      bytes: files
        .filter((f) => f.state === "ready" || f.state === "purged")
        .reduce((sum, { file }) => sum + (file?.bytes ?? 0), 0),
      results: files.map(({ id, file, references, blockers, state }) => ({
        id,
        /** `ready`, `blocked`, `purged`, or `failed`: it is still in the trash. */
        state,
        file: file && this.fileView(file, storage),
        references: references && referencesView(references),
        blockers: blockers.map((code) => ({ code, message: PURGE_BLOCKER_TEXT[code] })),
      })),
    };
  }

  /** Look for files that the bucket no longer has; continues an unfinished check. */
  async startCheck() {
    const storage = await this.storage.required();
    return checkView(await this.index.startCheck(storage.binding));
  }

  /** The last check, and what is missing as far as is known. */
  async check() {
    const [{ run, total, files }, storage] = await Promise.all([
      this.index.check(),
      this.storage.connected(),
    ]);
    return {
      check: run && checkView(run),
      missing: { total, files: files.map((file: Asset): AssetView => assetView(file, storage)) },
    };
  }
}

const failure = (code: LibraryErrorCode, message: string) => ({ code, message });
const storageError = () =>
  new LibraryError("storage_error", "The bucket did not answer, so nothing was done: try again");

function blocked(files: PurgeFile[]): LibraryError {
  const reasons = files.flatMap(({ id, blockers }) =>
    blockers.map((code) => `${id}: ${PURGE_BLOCKER_TEXT[code]}`),
  );
  return new LibraryError("purge_blocked", `Nothing was deleted. ${reasons.join("; ")}`);
}

function cleanupView(result: CleanupPlan, preview: boolean, storage: ConnectedStorage) {
  return {
    preview,
    /** Pass it to move the files to the trash; null: nothing to move. */
    plan: result.plan,
    trashed: preview ? 0 : result.files.length,
    /** What the files take up; the trash frees nothing. */
    bytes: result.bytes,
    files: result.files.map(({ asset, reason, bytes }) => ({
      asset: assetView(asset, storage),
      /** `draft`: nobody marked it; `rejected`: somebody rejected it. */
      reason,
      bytes,
    })),
    /** Files the rules name that stay, by reason. */
    kept: result.kept,
    /** There are more; preview again after this one. */
    more: result.more,
  };
}

export type CleanupView = ReturnType<typeof cleanupView>;
export type PurgeView = Awaited<ReturnType<LibraryTrash["purge"]>>;
export type TrashList = Awaited<ReturnType<LibraryTrash["list"]>>;

type Outcome = { id: string; ok: boolean };
/** What the activity log says it was done to: the file, or how many files. */
export function trashTarget({ results }: { results: Outcome[] }): string {
  const done = results.filter((result) => result.ok);
  return done.length === 1 ? (done[0] as Outcome).id : `${done.length} files`;
}

/** Files a request deleted for good; the activity log names each of them. */
export const purgedIds = (answer: PurgeView): string[] =>
  answer.preview ? [] : answer.results.filter((r) => r.state === "purged").map((r) => r.id);
