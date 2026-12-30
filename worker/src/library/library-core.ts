/**
 * One account's library without its host: the index, the queue of jobs to
 * scan and the backfill over one SQL database, plus the work that is due.
 * AccountLibrary runs it on Durable Object storage; tests run it in memory.
 */

import type { MediaReference } from "../../../src/media-library/media-reference.js";
import type { PromptFilter, PromptRecipe } from "../../../src/prompts/types.js";
import type { Analysis } from "../../../src/video-analysis/analysis-document.js";
import type { QaRun } from "../../../src/video-qa/types.js";
import type { R2Settings } from "../accounts/r2-settings.js";
import type { SqlPort } from "../usage/sql-port.js";
import { AiPlanner } from "./ai-planner.js";
import { AiQueue } from "./ai-queue.js";
import { AiResults } from "./ai-results.js";
import { type AiHost, AiRunner } from "./ai-runner.js";
import {
  AiSearch,
  type PromptSearchAnswer,
  type PromptSearchRequest,
  type SearchAnswer,
  type SearchRequest,
  type SimilarFiles,
} from "./ai-search.js";
import { AiStore } from "./ai-store.js";
import type {
  AiAction,
  AiJob,
  AiJobDetails,
  AiPlan,
  AiPlanRequest,
  AiProblem,
  AiSettings,
  AiSettingsChange,
  AiStartRequest,
} from "./ai-types.js";
import { AnalysisStore, type FoundSegment, type SegmentFilter } from "./analysis-store.js";
import { AssetEditor } from "./asset-editor.js";
import { BackfillStore } from "./backfill-store.js";
import type {
  FileCheck,
  LastBackup,
  Restore,
  RestoreRequest,
  RestoredFile,
  StagedSnapshot,
} from "./backup-types.js";
import { CaptureQueue } from "./capture-queue.js";
import { Cleaner } from "./cleaner.js";
import { type CollectionResult, CollectionStore, savedFilter } from "./collection-store.js";
import { CostStore } from "./cost-store.js";
import type {
  AlertProblem,
  CostAlert,
  CostFiles,
  CostGroup,
  StorageUse,
  StoredRuns,
  UnusedFiles,
} from "./cost-types.js";
import { findDuplicates } from "./duplicate-finder.js";
import { EmbeddingStore } from "./embedding-store.js";
import { ReferenceFinder } from "./file-references.js";
import { type FolderResult, FolderStore } from "./folder-store.js";
import { HostedAnalyses } from "./hosted-analyses.js";
import { importJobQa } from "./import-job-qa.js";
import { LibraryError } from "./library-errors.js";
import { LibraryIndex } from "./library-index.js";
import { type ConnectedStorage, LibraryReconciler } from "./library-reconciler.js";
import { LIBRARY_SCHEMA_VERSION } from "./library-schema.js";
import { PROJECT_ID_RE } from "./library-types.js";
import type {
  Asset,
  AssetChange,
  AssetFilter,
  AssetPage,
  Backfill,
  Collection,
  CollectionDetails,
  EditResult,
  Folder,
  JobCompletionReport,
  JobRegistration,
  LibraryStats,
  Project,
  ReferenceMatch,
  StorageBinding,
  StoredUpload,
  TagCount,
  TargetProblem,
  Upload,
  UploadRequest,
  UseKind,
} from "./library-types.js";
import { LineageStore } from "./lineage-store.js";
import type {
  Lineage,
  LineageProblem,
  ReuseMatch,
  RunDetails,
  RunRegistration,
} from "./lineage-types.js";
import { NONE } from "./organise-input.js";
import { PolicyStore } from "./policy-store.js";
import type { ProjectResult } from "./project-store.js";
import { type PromptPage, type PromptRow, PromptStore } from "./prompt-store.js";
import { Purger } from "./purger.js";
import { type FoundQa, type QaFilter, type QaMatch, QaStore } from "./qa-store.js";
import { RestoreStore } from "./restore-store.js";
import { ShareStore } from "./share-store.js";
import type {
  PasswordCheck,
  Share,
  ShareRequest,
  ShareResult,
  SharedItem,
  SharedPage,
} from "./share-types.js";
import { SnapshotStore } from "./snapshot-store.js";
import { accountName } from "./storage-binding.js";
import { TrashStore } from "./trash-store.js";
import type {
  CleanupRequest,
  CleanupResult,
  DuplicatePage,
  Policy,
  PurgeRequest,
  PurgeResult,
  RestoreResult,
  TrashPage,
  TrashResult,
} from "./trash-types.js";
import { UploadStore } from "./upload-store.js";

export interface LibraryCoreOptions {
  sql: SqlPort;
  analysisDb?: D1Database;
  /** The account id; remembered in the database, so later runs may leave it out. */
  name?: string;
  now?: () => number;
  storage(userId: string): Promise<ConnectedStorage | null>;
  jobPrefix(userId: string, settings: R2Settings, jobId: string): Promise<string>;
  /** What an AI model the owner chose needs of the server; left out, nothing is ever sent. */
  ai?(userId: string): AiHost;
}

/** What requests and other Durable Objects may call; keep arguments and results cloneable. */
export interface LibraryApi {
  /** The outputs are looked for whatever the answer; a problem means that its run is not recorded. */
  registerJob(job: JobRegistration): LineageProblem | null;
  completeJob(report: JobCompletionReport): void;
  startBackfill(binding: StorageBinding, directories: string[], dryRun: boolean): Backfill;
  /** Null when the collection to list does not exist. */
  list(filter?: AssetFilter, cursor?: string | null, limit?: number): AssetPage | null;
  get(id: string): Asset | null;
  /** One answer per reference, in the same order. */
  resolve(references: MediaReference[]): ReferenceMatch[];
  /** `version` left out: the current one. */
  markMissing(id: string, missing: boolean, version?: number): void;
  markUsed(id: string, kind?: UseKind): void;
  /** One result per id, or why files cannot be put there at all. */
  editAssets(ids: string[], change: AssetChange): EditResult[] | TargetProblem;
  tags(): TagCount[];
  folders(): Folder[];
  createFolder(name: string, parentId: string | null): FolderResult;
  updateFolder(id: string, change: { name?: string; parentId?: string | null }): FolderResult;
  removeFolder(id: string): FolderResult;
  projects(): Project[];
  createProject(name: string): ProjectResult;
  renameProject(id: string, name: string): ProjectResult;
  removeProject(id: string): ProjectResult;
  collections(): Collection[];
  collection(id: string): CollectionDetails | null;
  createCollection(name: string, filter: Record<string, unknown> | null): CollectionResult;
  updateCollection(
    id: string,
    change: { name?: string; filter?: Record<string, unknown> },
  ): CollectionResult;
  removeCollection(id: string): CollectionResult;
  /** See UploadStore.begin; `asset` is set when the file is in the library already. */
  beginUpload(
    binding: StorageBinding,
    request: UploadRequest,
  ): { upload: Upload | null; asset: Asset | null } | { problem: LineageProblem } | null;
  getUpload(id: string): Upload | null;
  extendUpload(id: string, expiresAt: number): Upload | null;
  finishUpload(id: string, object: StoredUpload): Upload | null;
  versions(id: string): Asset[];
  /** Null when there is no such file or version; `version` null: the current one. */
  lineage(id: string, version: number | null, depth?: number): Lineage | null;
  saveAnalysis(id: string, version: number, analysis: Analysis): Promise<boolean>;
  saveQa(id: string, version: number, run: QaRun): Promise<boolean>;
  importJobQa(jobId: string, digest: string): Promise<void>;
  qaRuns(
    id: string,
    version: number,
    limit: number,
    key?: string,
    match?: QaMatch,
  ): Promise<QaRun[]>;
  queryQa(filter: QaFilter): Promise<FoundQa[]>;
  analysis(id: string, version: number): Promise<Analysis | null>;
  segments(filter: SegmentFilter): Promise<FoundSegment[]>;
  uses(id: string, version: number | null, limit: number): RunDetails[];
  run(id: string): RunDetails | null;
  /** Runs of one chain (`traceId`), oldest first. */
  trace(traceId: string): RunDetails[];
  /** For runs that are not server jobs; see LineageStore. */
  recordRun(run: RunRegistration): LineageProblem | null;
  /** The prompt library; see PromptStore. */
  searchPrompts(filter: PromptFilter): PromptPage;
  getPrompt(id: string): PromptRow | null;
  /** By meaning where the owner allows it, by words otherwise; see AiSearch. */
  searchPromptsByMeaning(request: PromptSearchRequest): Promise<PromptSearchAnswer>;
  createPrompt(
    id: string,
    recipe: PromptRecipe,
    examples: string[],
  ): { row: PromptRow; created: boolean } | "limit";
  updatePrompt(
    id: string,
    recipe: PromptRecipe,
    examples: string[],
    seen: Pick<PromptRow, "recipe_json" | "examples_json">,
  ): PromptRow | "changed" | null;
  removePrompt(id: string): boolean;
  reusable(fingerprint: string, bindingId: string): ReuseMatch;
  recordReuse(run: RunRegistration, from: string): LineageProblem | null;
  /** What the library adds to the ledger's receipts; see CostStore. */
  costFiles(runIds: string[], labels: string[]): CostFiles;
  costStoredRuns(from: number, to: number): StoredRuns;
  costStorage(
    group: CostGroup,
    from: number,
    to: number,
    keys: string[],
    projectId: string | null,
  ): StorageUse;
  costUnused(
    days: number,
    storage: { bindingId: string; public: boolean } | null,
    options: { projectId: string | null; limit: number },
  ): UnusedFiles;
  saveStorageRate(binding: StorageBinding, usd: number | null): void;
  costAlerts(): CostAlert[];
  saveCostAlert(
    id: string | null,
    alert: Omit<CostAlert, "id" | "createdAt" | "crossedAt">,
  ): CostAlert | { problem: AlertProblem };
  removeCostAlert(id: string): boolean;
  /** True when the limit was not known to be passed before. */
  noteCostAlert(id: string, crossed: boolean): boolean;
  /** Copies of the rows for a backup, and parts of one to restore; see SnapshotStore. */
  stageSnapshot(id: string, projectId: string | null): StagedSnapshot | null;
  snapshotPart(id: string, part: number): string | null;
  stageRestorePart(id: string, part: number, json: string): void;
  dropStage(id: string): void;
  recoveryKey(): string | null;
  saveRecoveryKey(sealed: string, replace: boolean): boolean;
  noteBackup(backup: LastBackup): void;
  forgetBackup(id: string): void;
  /** `damaged`: the parts do not make a whole backup, and nothing was restored. */
  commitRestore(id: string, request: RestoreRequest): Restore | { damaged: string };
  restore(id: string): Restore | null;
  restores(): Restore[];
  restoreFiles(
    id: string,
    states: FileCheck[],
    limit: number,
    after?: { assetId: string; version: number },
  ): RestoredFile[];
  recheckRestore(id: string): Restore | null;
  shares(): Share[];
  createShare(request: ShareRequest): ShareResult;
  revokeShare(id: string): ShareResult;
  /** For visitors of a public link, by the hash of its secret; see ShareStore. */
  sharedPage(tokenHash: string, unlocked: string | null, page: number): SharedPage;
  sharedItem(tokenHash: string, unlocked: string | null, item: string): SharedItem;
  unlockShare(tokenHash: string, password: string): Promise<PasswordCheck>;
  /** One result per id; `dryRun`: only what has to do with each file. */
  trashAssets(ids: string[], dryRun: boolean): TrashResult[];
  restoreAssets(ids: string[]): RestoreResult[];
  trash(cursor: string | null, limit: number): TrashPage;
  duplicates(page: number): DuplicatePage;
  policies(): Policy[];
  /** `change` null: the scope has no rules of its own any more. */
  setPolicy(
    scope: string,
    change: { trashDays?: number; draftDays?: number | null } | null,
  ): { policy: Policy } | { problem: "project_not_found" };
  /** Preview or carry out moving drafts to the trash; see Cleaner. */
  cleanup(request: CleanupRequest): Promise<CleanupResult>;
  /** Preview or carry out deleting files of the trash for good; see Purger. */
  purge(request: PurgeRequest): Promise<PurgeResult>;
  /** Start looking for files the bucket no longer has, or continue. */
  startCheck(binding: StorageBinding): Promise<Backfill>;
  /** Optional help of an AI model; see AiQueue. */
  aiSettings(): AiSettings;
  /** Changes what is given; the rest stays. */
  saveAiSettings(change: AiSettingsChange): AiSettings;
  aiPlan(request: AiPlanRequest): AiPlan | null;
  startAi(request: AiStartRequest): AiJob | AiProblem | null;
  aiJobs(): AiJob[];
  aiJob(id: string): AiJobDetails | null;
  controlAi(id: string, action: AiAction): AiJobDetails | AiProblem;
  clearAi(): number;
  /** Requests to a model about this version of a file. */
  aiRunsOf(id: string, version: number): string[];
  aiCoverage(): { prepared: number; files: number; prompts: { prepared: number; total: number } };
  /** By meaning where the owner allows it, by words otherwise; see AiSearch. Null without that collection. */
  searchFiles(request: SearchRequest): Promise<SearchAnswer | null>;
  similarFiles(id: string, limit: number): SimilarFiles | null;
  /** The last check, and the files that are missing as far as is known. */
  check(): { run: Backfill | null; total: number; files: Asset[] };
  stats(): LibraryStats;
}

export interface LibraryCore {
  readonly api: LibraryApi;
  readonly index: LibraryIndex;
  /** When the next scan is due (epoch ms), if any is. */
  nextDue(): number | null;
  /** Do what is due now. */
  reconcile(): Promise<void>;
}

/** Without a ledger nothing is sent. */
const NO_AI: AiHost = { ledger: () => undefined, key: async () => "blocked" };

function rememberName(sql: SqlPort, name: string | undefined): string {
  const stored = sql.exec<{ value: string }>(
    "SELECT value FROM library_meta WHERE key = 'account'",
  )[0]?.value;
  if (stored !== undefined) return stored;
  if (!name) throw new Error("The library has no account name");
  sql.exec("INSERT INTO library_meta (key, value) VALUES ('account', ?)", name);
  return name;
}

export function createLibraryCore(options: LibraryCoreOptions): LibraryCore {
  const { sql } = options;
  const now = options.now ?? Date.now;
  const index = new LibraryIndex(sql, now);
  const userId = rememberName(sql, options.name);
  const editor = new AssetEditor(index);
  const folders = new FolderStore(sql, now);
  const { projects } = index;
  const collections = new CollectionStore(sql, now, ({ folderId, project }) => {
    if (folderId && folderId !== NONE && !folders.get(folderId)) return "folder_not_found";
    const named = project !== undefined && PROJECT_ID_RE.test(project);
    return named && !projects.get(project) ? "project_not_found" : null;
  });
  const captures = new CaptureQueue(sql, now);
  const backfills = new BackfillStore(sql, now);
  const checks = new BackfillStore(sql, now, "check");
  const lineage = new LineageStore(index);
  const prompts = new PromptStore(sql, now);
  const recovery = new AnalysisStore(index);
  const hosted = options.analysisDb
    ? new HostedAnalyses(index, recovery, options.analysisDb, userId)
    : undefined;
  const analyses = hosted ?? recovery;
  const qa = new QaStore(index, userId, options.analysisDb);
  const costs = new CostStore(sql, now);
  const uploads = new UploadStore(sql, now, index, lineage);
  const snapshots = new SnapshotStore(sql, now);
  const restores = new RestoreStore(sql, now, snapshots);
  const reconciler = new LibraryReconciler({
    userId,
    index,
    captures,
    backfills,
    checks,
    uploads,
    lineage,
    restores,
    storage: () => options.storage(userId),
    jobPrefix: (settings, jobId) => options.jobPrefix(userId, settings, jobId),
  });

  /** What finds the files of a collection, together with `more`; null when it does not exist. */
  const filtersOf = (id: string, more: AssetFilter = {}): AssetFilter[] | null => {
    const collection = collections.get(id);
    if (!collection) return null;
    return collection.filter
      ? [{ ...more, collectionId: undefined }, savedFilter(collection.filter)]
      : [{ ...more, collectionId: id }];
  };
  const aiStore = new AiStore(sql, now);
  const aiResults = new AiResults(index);
  const embeddings = new EmbeddingStore(sql, now);
  const filtersFor = (filter: AssetFilter) =>
    filter.collectionId === undefined ? [filter] : filtersOf(filter.collectionId, filter);
  const planner = new AiPlanner(index, aiStore, embeddings, filtersFor, prompts);
  const ai = new AiQueue(index, aiStore, planner, aiResults, embeddings);
  const aiHost = options.ai?.(userId) ?? NO_AI;
  const aiSearch = new AiSearch({
    index,
    store: aiStore,
    embeddings,
    host: aiHost,
    filtersOf: filtersFor,
    prompts,
  });
  const aiRunner = new AiRunner({
    index,
    store: aiStore,
    planner,
    results: aiResults,
    embeddings,
    host: aiHost,
    storage: () => options.storage(userId),
  });
  const shares = new ShareStore(index, filtersOf);
  const policies = new PolicyStore(index);
  const references = new ReferenceFinder(index, shares);
  const trash = new TrashStore(index, policies, references);
  const cleaner = new Cleaner(index, policies, references, trash);
  const purger = new Purger({
    index,
    trash,
    references,
    storage: () => options.storage(userId),
    accountName: () => accountName(userId),
  });

  /** Whether the places an edit puts files in are there. */
  const targetProblem = (change: AssetChange): TargetProblem | null => {
    if (change.folderId && !folders.get(change.folderId)) return "folder_not_found";
    if (change.projectId && !projects.get(change.projectId)) return "project_not_found";
    for (const id of change.addToCollections ?? []) {
      const collection = collections.get(id);
      if (!collection) return "collection_not_found";
      if (collection.filter) return "wrong_collection_kind";
    }
    return null;
  };

  const api: LibraryApi = {
    registerJob(job) {
      index.saveBinding(job.binding);
      captures.register(job);
      if (!job.run) return null;
      const { jobId: id, command = null, provider, model, project, traceId, run } = job;
      return lineage.record({ id, command, provider, model, project, traceId, ...run });
    },
    completeJob(report) {
      captures.complete(report);
      lineage.complete({ ...report, id: report.jobId, outputs: report.files });
    },
    startBackfill(binding, directories, dryRun) {
      index.saveBinding(binding);
      return backfills.start(binding.id, directories, dryRun);
    },
    list(filter, cursor, limit) {
      const collectionId = filter?.collectionId;
      if (collectionId === undefined) return index.list(filter, cursor, limit);
      const filters = filtersOf(collectionId, filter);
      if (!filters) return null;
      return index.list(filters, cursor, limit);
    },
    get: (id) => index.get(id),
    resolve: (references) => index.resolve(references),
    markMissing: (id, missing, version) => index.markMissing(id, missing, version),
    markUsed: (id, kind) => index.markUsed(id, kind),
    editAssets: (ids, change) => targetProblem(change) ?? editor.edit(ids, change),
    tags: () => editor.tags(),
    folders: () => folders.list(),
    createFolder: (name, parentId) => folders.create(name, parentId),
    updateFolder: (id, change) => folders.update(id, change),
    removeFolder: (id) => folders.remove(id),
    projects: () => projects.list(),
    createProject: (name) => projects.create(name),
    renameProject: (id, name) => projects.rename(id, name),
    removeProject: (id) =>
      sql.transaction(() => {
        policies.remove(id);
        return projects.remove(id);
      }),
    collections: () => collections.list(),
    collection: (id) => collections.details(id, (filter) => index.count(filter)),
    createCollection: (name, filter) => collections.create(name, filter),
    updateCollection: (id, change) => collections.update(id, change),
    removeCollection: (id) =>
      sql.transaction(() => {
        shares.revokeCollection(id);
        return collections.remove(id);
      }),
    beginUpload(binding, request) {
      index.saveBinding(binding);
      const begun = uploads.begin(request);
      if (!begun || "problem" in begun) return begun;
      return { upload: begun.upload, asset: begun.assetId ? index.get(begun.assetId) : null };
    },
    getUpload: (id) => uploads.get(id),
    extendUpload: (id, expiresAt) => uploads.extend(id, expiresAt),
    finishUpload: (id, object) => uploads.finish(id, object),
    versions: (id) => index.versions(id),
    lineage: (id, version, depth) => lineage.graph(id, version, depth),
    saveAnalysis: async (id, version, analysis) => analyses.save(id, version, analysis),
    saveQa: (id, version, run) => qa.save(id, version, run),
    importJobQa: (id, digest) => importJobQa(qa, options, userId, id, digest),
    qaRuns: (id, version, limit, key, match) => qa.runs(id, version, limit, key, match),
    queryQa: (filter) => qa.query(filter),
    analysis: async (id, version) => analyses.get(id, version),
    segments: async (filter) => analyses.search(filter),
    uses: (id, version, limit) => lineage.uses(id, version, limit),
    run: (id) => lineage.run(id),
    trace: (traceId) => lineage.trace(traceId),
    recordRun: (run) => lineage.record(run),
    searchPrompts: (filter) => prompts.search(filter),
    getPrompt: (id) => prompts.get(id),
    searchPromptsByMeaning: (request) => aiSearch.searchPrompts(request),
    createPrompt: (id, recipe, examples) => prompts.create(id, recipe, examples),
    updatePrompt: (id, recipe, examples, seen) => prompts.update(id, recipe, examples, seen),
    removePrompt: (id) => prompts.remove(id),
    reusable: (fingerprint, bindingId) => lineage.reusable(fingerprint, bindingId),
    recordReuse: (run, from) => lineage.recordReuse(run, from),
    costFiles: (runIds, labels) => costs.files(runIds, labels),
    costStoredRuns: (from, to) => costs.storedRuns(from, to),
    costStorage: (group, from, to, keys, projectId) =>
      costs.storage(group, from, to, keys, projectId),
    costUnused: (days, storage, options) => costs.unused(days, storage, options),
    saveStorageRate(binding, usd) {
      index.saveBinding(binding);
      costs.setStorageRate(binding.id, usd);
    },
    costAlerts: () => costs.alerts(),
    saveCostAlert: (id, alert) => costs.saveAlert(id, alert),
    removeCostAlert: (id) => costs.removeAlert(id),
    noteCostAlert: (id, crossed) => costs.noteAlert(id, crossed),
    stageSnapshot(id, projectId) {
      const staged = snapshots.stage(id, projectId);
      const pendingJobs = captures.pending().jobs;
      return staged && { ...staged, pendingJobs, pendingUploads: uploads.pending() };
    },
    snapshotPart: (id, part) => snapshots.part(id, part),
    stageRestorePart: (id, part, json) => snapshots.put(id, part, json),
    dropStage: (id) => snapshots.drop(id),
    recoveryKey: () => snapshots.recoveryKey(),
    saveRecoveryKey: (sealed, replace) => snapshots.saveRecoveryKey(sealed, replace),
    noteBackup: (backup) => snapshots.noteBackup(backup),
    forgetBackup: (id) => snapshots.forgetBackup(id),
    commitRestore(id, request) {
      index.saveBinding(request.connected);
      try {
        return restores.commit(id, request);
      } catch (error) {
        // An error loses its class on the way to the caller.
        if (error instanceof LibraryError) return { damaged: error.message };
        throw error;
      }
    },
    restore: (id) => restores.get(id),
    restores: () => restores.list(),
    restoreFiles: (id, states, limit, after) => restores.files(id, states, limit, after),
    recheckRestore: (id) => restores.recheck(id),
    shares: () => shares.list(),
    createShare: (request) => shares.create(request),
    revokeShare: (id) => shares.revoke(id),
    sharedPage: (hash, unlocked, page) => shares.page(hash, unlocked, page),
    sharedItem: (hash, unlocked, item) => shares.item(hash, unlocked, item),
    unlockShare: (hash, password) => shares.checkPassword(hash, password),
    trashAssets: (ids, dryRun) => trash.add(ids, dryRun),
    restoreAssets: (ids) => trash.restore(ids),
    trash: (cursor, limit) => trash.list(cursor, limit),
    duplicates: (page) => findDuplicates(index, page),
    policies: () => policies.list(),
    setPolicy: (scope, change) => policies.set(scope, change),
    cleanup: (request) => cleaner.run(request),
    async purge(request) {
      const result = await purger.run(request);
      if (hosted && !("problem" in result)) {
        const purged = result.files.filter((f) => f.state === "purged").map((f) => f.id);
        try {
          await hosted.finishPurge(purged);
          await qa.hosted?.finishPurge(purged);
        } catch {
          return { problem: "analysis_pending" };
        }
      }
      return result;
    },
    async startCheck(binding) {
      const folders = index.foldersOf(binding.id, await accountName(userId));
      return checks.start(binding.id, folders, false);
    },
    aiSettings: () => ai.settings(),
    saveAiSettings: (change) => ai.saveSettings(change),
    aiPlan: (request) => ai.plan(request),
    startAi: (request) => ai.start(request),
    aiJobs: () => ai.jobs(),
    aiJob: (id) => ai.job(id),
    controlAi: (id, action) => ai.control(id, action),
    clearAi: () => ai.clear(),
    aiRunsOf: (id, version) => aiStore.charges.runsOf(id, version),
    aiCoverage: () => ai.coverage(),
    searchFiles: (request) => aiSearch.search(request),
    similarFiles: (id, limit) => aiSearch.similar(id, limit),
    check: () => ({ run: checks.latest(), ...trash.missing() }),
    stats() {
      const bySource = index.countBySource();
      const pending = captures.pending();
      return {
        schemaVersion: LIBRARY_SCHEMA_VERSION,
        assets: Object.values(bySource).reduce((a, b) => a + b, 0),
        bySource,
        pendingJobs: pending.jobs,
        failingJobs: pending.failing,
        lastError: pending.lastError,
        skipped: captures.skipped(),
        pendingUploads: uploads.pending(),
        reuse: lineage.reuseStats(),
        backfill: backfills.latest(),
        recoveryKey: snapshots.recoveryKey() !== null,
        lastBackup: snapshots.lastBackup(),
        trash: trash.totals(),
      };
    },
  };

  return {
    api,
    index,
    nextDue() {
      const times = [captures, uploads, backfills, checks, restores, aiRunner]
        .map((queue) => queue.nextDue())
        .filter((t) => t !== null);
      for (const queue of [hosted, qa.hosted]) {
        const pending = queue?.nextDue();
        if (pending != null) times.push(pending);
      }
      return times.length > 0 ? Math.min(...times) : null;
    },
    async reconcile() {
      await reconciler.run();
      await hosted?.drain();
      await qa.hosted?.drain();
      await aiRunner.run();
    },
  };
}
