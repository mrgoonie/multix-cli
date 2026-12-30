/**
 * Durable Object holding one account's media library index in its own SQLite
 * database (`MULTIX_LIBRARY.getByName(userId)`), so no query can reach another
 * account's files. The name always comes from the authenticated user.
 *
 * It stores no storage credentials: when a scan is due, the alarm reads the account's
 * storage settings again, and works only while they point at the bucket the
 * files are in.
 */

import { DurableObject } from "cloudflare:workers";
import { accountAllowed } from "../accounts/allowlist.js";
import { importEncryptionKey } from "../accounts/provider-secret-crypto.js";
import { type R2Settings, r2Prefix, requireReadableR2Settings } from "../accounts/r2-settings.js";
import { resolveAppContext } from "../app-context.js";
import { type WorkerEnv, libraryEnabled } from "../config.js";
import { R2Client } from "../storage/r2-client.js";
import { durableSqlPort } from "../usage/sql-port.js";
import type { AiHost } from "./ai-runner.js";
import { type LibraryCore, createLibraryCore } from "./library-core.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import { accountFolder, storageBindingOf } from "./storage-binding.js";

const STORAGE_TIMEOUT_MS = 30_000;
const DISABLED_RECHECK_MS = 60 * 60_000;

/** RPC surface of AccountLibrary: every LibraryCore operation, awaited. */
export type AccountLibraryStub = {
  [K in keyof LibraryCore["api"]]: LibraryCore["api"][K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never;
};

export interface AccountLibraryNamespace {
  getByName(name: string): AccountLibraryStub;
}

export interface AccountLibraryEnv {
  ACCOUNTS_KV: KVNamespace;
  SECRETS_ENCRYPTION_KEY?: string;
  MULTIX_LIBRARY_ENABLED?: string;
  MULTIX_VIDEO_QA?: D1Database;
}

/** The storage an account has configured now, with a client for it; null without any, an error when that cannot be told. */
export async function connectedStorage(
  env: AccountLibraryEnv,
  userId: string,
  fetch?: ConstructorParameters<typeof R2Client>[0]["fetch"],
): Promise<ConnectedStorage | null> {
  const key = await importEncryptionKey(env.SECRETS_ENCRYPTION_KEY);
  const settings = await requireReadableR2Settings(env.ACCOUNTS_KV, key, userId);
  if (!settings) return null;
  return {
    settings,
    binding: await storageBindingOf(settings),
    client: new R2Client({ ...settings, fetch, timeoutMs: STORAGE_TIMEOUT_MS }),
  };
}

export const jobPrefixOf =
  (userId: string) =>
  async (settings: R2Settings, jobId: string): Promise<string> =>
    `${await accountFolder(userId, r2Prefix(settings))}/${jobId}`;

/** The account's ledger and saved keys, read again for each file. */
function aiHostOf(env: WorkerEnv, userId: string): AiHost {
  return {
    ledger: () => env.MULTIX_USAGE?.getByName(userId),
    async key(name) {
      const app = await resolveAppContext(env, {});
      const owner = await app?.accounts.get(userId);
      if (!app || !owner || !(await accountAllowed(app.env, owner))) return "blocked";
      return { key: (await app.accounts.providerKeys(userId))[name] ?? null };
    },
  };
}

export class AccountLibrary extends DurableObject<AccountLibraryEnv> implements AccountLibraryStub {
  private core: LibraryCore | undefined;

  private library(): LibraryCore {
    if (this.core) return this.core;
    const sql = durableSqlPort(this.ctx.storage);
    this.core = createLibraryCore({
      sql,
      // An alarm may run without the object's name, so the first call stores it.
      name: this.ctx.id.name,
      analysisDb: this.env.MULTIX_VIDEO_QA,
      storage: (userId) => connectedStorage(this.env, userId),
      jobPrefix: (userId, settings, jobId) => jobPrefixOf(userId)(settings, jobId),
      ai: (userId) => aiHostOf(this.env as WorkerEnv, userId),
    });
    // A read can be the first activation after adding D1 to an existing library.
    if (this.env.MULTIX_VIDEO_QA && this.core.nextDue() !== null) this.ctx.waitUntil(this.arm());
    return this.core;
  }

  /** Make sure the alarm rings when the next scan is due. */
  private async arm(): Promise<void> {
    const due = this.library().nextDue();
    if (due === null) return;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > due) await this.ctx.storage.setAlarm(Math.max(due, Date.now()));
  }

  override async alarm(): Promise<void> {
    if (!libraryEnabled(this.env)) {
      await this.ctx.storage.setAlarm(Date.now() + DISABLED_RECHECK_MS);
      return;
    }
    await this.library().reconcile();
    await this.arm();
  }

  private async write<T>(result: T): Promise<T> {
    await this.arm();
    return result;
  }

  async registerJob(...a: Parameters<LibraryCore["api"]["registerJob"]>) {
    return this.write(this.library().api.registerJob(...a));
  }
  async completeJob(...a: Parameters<LibraryCore["api"]["completeJob"]>) {
    return this.write(this.library().api.completeJob(...a));
  }
  async startBackfill(...a: Parameters<LibraryCore["api"]["startBackfill"]>) {
    return this.write(this.library().api.startBackfill(...a));
  }
  async beginUpload(...a: Parameters<LibraryCore["api"]["beginUpload"]>) {
    return this.write(this.library().api.beginUpload(...a));
  }
  async extendUpload(...a: Parameters<LibraryCore["api"]["extendUpload"]>) {
    return this.write(this.library().api.extendUpload(...a));
  }
  async finishUpload(...a: Parameters<LibraryCore["api"]["finishUpload"]>) {
    return this.write(this.library().api.finishUpload(...a));
  }
  async saveAiSettings(...a: Parameters<LibraryCore["api"]["saveAiSettings"]>) {
    return this.write(this.library().api.saveAiSettings(...a));
  }
  async startAi(...a: Parameters<LibraryCore["api"]["startAi"]>) {
    return this.write(this.library().api.startAi(...a));
  }
  async controlAi(...a: Parameters<LibraryCore["api"]["controlAi"]>) {
    return this.write(this.library().api.controlAi(...a));
  }
  async clearAi() {
    return this.library().api.clearAi();
  }
  async aiPlan(...a: Parameters<LibraryCore["api"]["aiPlan"]>) {
    return this.library().api.aiPlan(...a);
  }
  async aiJob(...a: Parameters<LibraryCore["api"]["aiJob"]>) {
    return this.library().api.aiJob(...a);
  }
  async aiRunsOf(...a: Parameters<LibraryCore["api"]["aiRunsOf"]>) {
    return this.library().api.aiRunsOf(...a);
  }
  async searchFiles(...a: Parameters<LibraryCore["api"]["searchFiles"]>) {
    return this.write(await this.library().api.searchFiles(...a));
  }
  async similarFiles(...a: Parameters<LibraryCore["api"]["similarFiles"]>) {
    return this.library().api.similarFiles(...a);
  }
  async aiCoverage() {
    return this.library().api.aiCoverage();
  }
  async aiSettings() {
    return this.library().api.aiSettings();
  }
  async aiJobs() {
    return this.library().api.aiJobs();
  }
  async getUpload(...a: Parameters<LibraryCore["api"]["getUpload"]>) {
    return this.library().api.getUpload(...a);
  }
  async list(...a: Parameters<LibraryCore["api"]["list"]>) {
    return this.library().api.list(...a);
  }
  async get(...a: Parameters<LibraryCore["api"]["get"]>) {
    return this.library().api.get(...a);
  }
  async resolve(...a: Parameters<LibraryCore["api"]["resolve"]>) {
    return this.library().api.resolve(...a);
  }
  async markMissing(...a: Parameters<LibraryCore["api"]["markMissing"]>) {
    return this.library().api.markMissing(...a);
  }
  async editAssets(...a: Parameters<LibraryCore["api"]["editAssets"]>) {
    return this.library().api.editAssets(...a);
  }
  async createFolder(...a: Parameters<LibraryCore["api"]["createFolder"]>) {
    return this.library().api.createFolder(...a);
  }
  async updateFolder(...a: Parameters<LibraryCore["api"]["updateFolder"]>) {
    return this.library().api.updateFolder(...a);
  }
  async removeFolder(...a: Parameters<LibraryCore["api"]["removeFolder"]>) {
    return this.library().api.removeFolder(...a);
  }
  async markUsed(...a: Parameters<LibraryCore["api"]["markUsed"]>) {
    return this.library().api.markUsed(...a);
  }
  async createProject(...a: Parameters<LibraryCore["api"]["createProject"]>) {
    return this.library().api.createProject(...a);
  }
  async renameProject(...a: Parameters<LibraryCore["api"]["renameProject"]>) {
    return this.library().api.renameProject(...a);
  }
  async removeProject(...a: Parameters<LibraryCore["api"]["removeProject"]>) {
    return this.library().api.removeProject(...a);
  }
  async collection(...a: Parameters<LibraryCore["api"]["collection"]>) {
    return this.library().api.collection(...a);
  }
  async createCollection(...a: Parameters<LibraryCore["api"]["createCollection"]>) {
    return this.library().api.createCollection(...a);
  }
  async updateCollection(...a: Parameters<LibraryCore["api"]["updateCollection"]>) {
    return this.library().api.updateCollection(...a);
  }
  async removeCollection(...a: Parameters<LibraryCore["api"]["removeCollection"]>) {
    return this.library().api.removeCollection(...a);
  }
  async projects() {
    return this.library().api.projects();
  }
  async collections() {
    return this.library().api.collections();
  }
  async tags() {
    return this.library().api.tags();
  }
  async folders() {
    return this.library().api.folders();
  }
  async versions(...a: Parameters<LibraryCore["api"]["versions"]>) {
    return this.library().api.versions(...a);
  }
  async lineage(...a: Parameters<LibraryCore["api"]["lineage"]>) {
    return this.library().api.lineage(...a);
  }
  async saveAnalysis(...a: Parameters<LibraryCore["api"]["saveAnalysis"]>) {
    return this.withAnalysisAlarm(this.library().api.saveAnalysis(...a));
  }

  async saveQa(...a: Parameters<LibraryCore["api"]["saveQa"]>) {
    return this.withAnalysisAlarm(this.library().api.saveQa(...a));
  }
  async importJobQa(...a: Parameters<LibraryCore["api"]["importJobQa"]>) {
    return this.withAnalysisAlarm(this.library().api.importJobQa(...a));
  }
  async qaRuns(...a: Parameters<LibraryCore["api"]["qaRuns"]>) {
    return this.withAnalysisAlarm(this.library().api.qaRuns(...a));
  }
  async queryQa(...a: Parameters<LibraryCore["api"]["queryQa"]>) {
    return this.withAnalysisAlarm(this.library().api.queryQa(...a));
  }

  /** A failed D1 request must still leave an alarm for the durable retry. */
  private async withAnalysisAlarm<T>(result: Promise<T>): Promise<T> {
    try {
      return await result;
    } finally {
      if (this.env.MULTIX_VIDEO_QA) await this.arm();
    }
  }

  async analysis(...a: Parameters<LibraryCore["api"]["analysis"]>) {
    return this.withAnalysisAlarm(this.library().api.analysis(...a));
  }

  async segments(...a: Parameters<LibraryCore["api"]["segments"]>) {
    return this.withAnalysisAlarm(this.library().api.segments(...a));
  }

  async uses(...a: Parameters<LibraryCore["api"]["uses"]>) {
    return this.library().api.uses(...a);
  }
  async run(...a: Parameters<LibraryCore["api"]["run"]>) {
    return this.library().api.run(...a);
  }
  async trace(...a: Parameters<LibraryCore["api"]["trace"]>) {
    return this.library().api.trace(...a);
  }
  async recordRun(...a: Parameters<LibraryCore["api"]["recordRun"]>) {
    return this.library().api.recordRun(...a);
  }
  async searchPrompts(...a: Parameters<LibraryCore["api"]["searchPrompts"]>) {
    return this.library().api.searchPrompts(...a);
  }
  async searchPromptsByMeaning(...a: Parameters<LibraryCore["api"]["searchPromptsByMeaning"]>) {
    return this.write(await this.library().api.searchPromptsByMeaning(...a));
  }
  async getPrompt(...a: Parameters<LibraryCore["api"]["getPrompt"]>) {
    return this.library().api.getPrompt(...a);
  }
  async createPrompt(...a: Parameters<LibraryCore["api"]["createPrompt"]>) {
    return this.library().api.createPrompt(...a);
  }
  async updatePrompt(...a: Parameters<LibraryCore["api"]["updatePrompt"]>) {
    return this.library().api.updatePrompt(...a);
  }
  async removePrompt(...a: Parameters<LibraryCore["api"]["removePrompt"]>) {
    return this.library().api.removePrompt(...a);
  }
  async reusable(...a: Parameters<LibraryCore["api"]["reusable"]>) {
    return this.library().api.reusable(...a);
  }
  async recordReuse(...a: Parameters<LibraryCore["api"]["recordReuse"]>) {
    return this.library().api.recordReuse(...a);
  }
  async costFiles(...a: Parameters<LibraryCore["api"]["costFiles"]>) {
    return this.library().api.costFiles(...a);
  }
  async costStoredRuns(...a: Parameters<LibraryCore["api"]["costStoredRuns"]>) {
    return this.library().api.costStoredRuns(...a);
  }
  async costStorage(...a: Parameters<LibraryCore["api"]["costStorage"]>) {
    return this.library().api.costStorage(...a);
  }
  async costUnused(...a: Parameters<LibraryCore["api"]["costUnused"]>) {
    return this.library().api.costUnused(...a);
  }
  async saveStorageRate(...a: Parameters<LibraryCore["api"]["saveStorageRate"]>) {
    return this.library().api.saveStorageRate(...a);
  }
  async costAlerts(...a: Parameters<LibraryCore["api"]["costAlerts"]>) {
    return this.library().api.costAlerts(...a);
  }
  async saveCostAlert(...a: Parameters<LibraryCore["api"]["saveCostAlert"]>) {
    return this.library().api.saveCostAlert(...a);
  }
  async removeCostAlert(...a: Parameters<LibraryCore["api"]["removeCostAlert"]>) {
    return this.library().api.removeCostAlert(...a);
  }
  async noteCostAlert(...a: Parameters<LibraryCore["api"]["noteCostAlert"]>) {
    return this.library().api.noteCostAlert(...a);
  }
  async stageSnapshot(...a: Parameters<LibraryCore["api"]["stageSnapshot"]>) {
    return this.library().api.stageSnapshot(...a);
  }
  async snapshotPart(...a: Parameters<LibraryCore["api"]["snapshotPart"]>) {
    return this.library().api.snapshotPart(...a);
  }
  async stageRestorePart(...a: Parameters<LibraryCore["api"]["stageRestorePart"]>) {
    return this.library().api.stageRestorePart(...a);
  }
  async dropStage(...a: Parameters<LibraryCore["api"]["dropStage"]>) {
    return this.library().api.dropStage(...a);
  }
  async saveRecoveryKey(...a: Parameters<LibraryCore["api"]["saveRecoveryKey"]>) {
    return this.library().api.saveRecoveryKey(...a);
  }
  async noteBackup(...a: Parameters<LibraryCore["api"]["noteBackup"]>) {
    return this.library().api.noteBackup(...a);
  }
  async forgetBackup(...a: Parameters<LibraryCore["api"]["forgetBackup"]>) {
    return this.library().api.forgetBackup(...a);
  }
  async commitRestore(...a: Parameters<LibraryCore["api"]["commitRestore"]>) {
    return this.write(this.library().api.commitRestore(...a));
  }
  async restore(...a: Parameters<LibraryCore["api"]["restore"]>) {
    return this.library().api.restore(...a);
  }
  async restoreFiles(...a: Parameters<LibraryCore["api"]["restoreFiles"]>) {
    return this.library().api.restoreFiles(...a);
  }
  async recheckRestore(...a: Parameters<LibraryCore["api"]["recheckRestore"]>) {
    return this.write(this.library().api.recheckRestore(...a));
  }
  async recoveryKey() {
    return this.library().api.recoveryKey();
  }
  async restores() {
    return this.library().api.restores();
  }
  async shares() {
    return this.library().api.shares();
  }
  async createShare(...a: Parameters<LibraryCore["api"]["createShare"]>) {
    return this.library().api.createShare(...a);
  }
  async revokeShare(...a: Parameters<LibraryCore["api"]["revokeShare"]>) {
    return this.library().api.revokeShare(...a);
  }
  async sharedPage(...a: Parameters<LibraryCore["api"]["sharedPage"]>) {
    return this.library().api.sharedPage(...a);
  }
  async sharedItem(...a: Parameters<LibraryCore["api"]["sharedItem"]>) {
    return this.library().api.sharedItem(...a);
  }
  async unlockShare(...a: Parameters<LibraryCore["api"]["unlockShare"]>) {
    return this.library().api.unlockShare(...a);
  }
  async trashAssets(...a: Parameters<LibraryCore["api"]["trashAssets"]>) {
    return this.library().api.trashAssets(...a);
  }
  async restoreAssets(...a: Parameters<LibraryCore["api"]["restoreAssets"]>) {
    return this.library().api.restoreAssets(...a);
  }
  async trash(...a: Parameters<LibraryCore["api"]["trash"]>) {
    return this.library().api.trash(...a);
  }
  async duplicates(...a: Parameters<LibraryCore["api"]["duplicates"]>) {
    return this.library().api.duplicates(...a);
  }
  async setPolicy(...a: Parameters<LibraryCore["api"]["setPolicy"]>) {
    return this.library().api.setPolicy(...a);
  }
  async cleanup(...a: Parameters<LibraryCore["api"]["cleanup"]>) {
    return this.library().api.cleanup(...a);
  }
  async purge(...a: Parameters<LibraryCore["api"]["purge"]>) {
    return this.withAnalysisAlarm(this.library().api.purge(...a));
  }
  async startCheck(...a: Parameters<LibraryCore["api"]["startCheck"]>) {
    return this.write(await this.library().api.startCheck(...a));
  }
  async policies() {
    return this.library().api.policies();
  }
  async check() {
    return this.library().api.check();
  }
  async stats() {
    return this.library().api.stats();
  }
}
