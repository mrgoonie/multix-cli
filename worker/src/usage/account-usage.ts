/**
 * Durable Object holding one account's usage ledger in its own SQLite
 * database (`MULTIX_USAGE.getByName(userId)`), so no query can read another
 * account's usage (ADR 001). The logic lives in UsageService; this class
 * forwards RPC calls to it and runs the daily housekeeping alarm.
 */

import { DurableObject } from "cloudflare:workers";
import type { JobQuotaNamespace } from "../jobs/account-job-quota.js";
import { logEvent } from "../redaction.js";
import { durableSqlPort } from "./sql-port.js";
import { UsageService } from "./usage-service.js";

const DAY = 86_400_000;

type Rpc = Omit<UsageService, "ledger" | "queries" | "hasBlockingBudget">;

/** RPC surface of AccountUsage: every UsageService method, awaited. */
export type AccountUsageStub = {
  [K in keyof Rpc]: Rpc[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<R>
    : never;
};

export interface AccountUsageNamespace {
  getByName(name: string): AccountUsageStub;
}

export interface AccountUsageEnv {
  MULTIX_JOB_QUOTA?: JobQuotaNamespace;
}

export class AccountUsage extends DurableObject<AccountUsageEnv> implements AccountUsageStub {
  private readonly service = new UsageService(durableSqlPort(this.ctx.storage));
  private alarmSet = false;
  private guardSynced = false;

  /** Schedule the daily housekeeping once this account has written anything. */
  private async keepAlarm(): Promise<void> {
    if (this.alarmSet) return;
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + DAY);
    this.alarmSet = true;
  }

  /**
   * Tell the account's job slots whether a budget may refuse jobs, so a job
   * runner that cannot reach this ledger knows if it must refuse
   * (AccountJobQuota.blockingBudget).
   */
  private async setGuard(exists: boolean): Promise<void> {
    const account = this.ctx.id.name;
    if (account) await this.env.MULTIX_JOB_QUOTA?.getByName(account).setBlockingBudget(exists);
  }

  private async syncGuard(): Promise<void> {
    try {
      await this.setGuard(this.service.hasBlockingBudget());
      this.guardSynced = true;
    } catch (error) {
      this.guardSynced = false;
      logEvent("warn", "budget_guard_sync_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /**
   * Change budgets with no other call in between. The guard goes up before
   * the change and comes down only after it, so a blocking budget never
   * exists without it; when it cannot go up, nothing is changed.
   */
  private async changeBudgets<T>(change: () => T, raiseFirst = true): Promise<T> {
    const outcome = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        if (raiseFirst) await this.setGuard(true);
        const value = change();
        await this.syncGuard();
        return { value };
      } catch (error) {
        // Thrown outside: an error in here would restart the object.
        return { error };
      }
    });
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  }

  override async alarm(): Promise<void> {
    this.service.prune();
    await this.ctx.storage.setAlarm(Date.now() + DAY);
  }

  async begin(...a: Parameters<Rpc["begin"]>) {
    await this.keepAlarm();
    if (!this.guardSynced) await this.ctx.blockConcurrencyWhile(() => this.syncGuard());
    return this.service.begin(...a);
  }
  async release(...a: Parameters<Rpc["release"]>) {
    return this.service.release(...a);
  }
  async hold(...a: Parameters<Rpc["hold"]>) {
    return this.service.hold(...a);
  }
  async settle(...a: Parameters<Rpc["settle"]>) {
    await this.keepAlarm();
    return this.service.settle(...a);
  }
  async importCli(...a: Parameters<Rpc["importCli"]>) {
    await this.keepAlarm();
    return this.service.importCli(...a);
  }
  async adjust(...a: Parameters<Rpc["adjust"]>) {
    return this.service.adjust(...a);
  }
  async summary(...a: Parameters<Rpc["summary"]>) {
    return this.service.summary(...a);
  }
  async ingestion() {
    return this.service.ingestion();
  }
  async digest(...a: Parameters<Rpc["digest"]>) {
    return this.service.digest(...a);
  }
  async events(...a: Parameters<Rpc["events"]>) {
    return this.service.events(...a);
  }
  async event(...a: Parameters<Rpc["event"]>) {
    return this.service.event(...a);
  }
  async exportEvents(...a: Parameters<Rpc["exportEvents"]>) {
    return this.service.exportEvents(...a);
  }
  async budgets() {
    return this.service.budgets();
  }
  async createBudget(...a: Parameters<Rpc["createBudget"]>) {
    return this.changeBudgets(() => this.service.createBudget(...a));
  }
  async updateBudget(...a: Parameters<Rpc["updateBudget"]>) {
    return this.changeBudgets(() => this.service.updateBudget(...a));
  }
  async deleteBudget(...a: Parameters<Rpc["deleteBudget"]>) {
    return this.changeBudgets(() => this.service.deleteBudget(...a), false);
  }
  async activities(...a: Parameters<Rpc["activities"]>) {
    return this.service.activities(...a);
  }
  async verifyActivities() {
    return this.service.verifyActivities();
  }
  async recordActivity(...a: Parameters<Rpc["recordActivity"]>) {
    return this.service.recordActivity(...a);
  }
  async balances() {
    return this.service.balances();
  }
  async saveBalances(...a: Parameters<Rpc["saveBalances"]>) {
    return this.service.saveBalances(...a);
  }
  async debugCaptureUntil() {
    return this.service.debugCaptureUntil();
  }
  async setDebugCapture(...a: Parameters<Rpc["setDebugCapture"]>) {
    return this.service.setDebugCapture(...a);
  }
  async readDebugLog(...a: Parameters<Rpc["readDebugLog"]>) {
    return this.service.readDebugLog(...a);
  }
  async deleteUsage(...a: Parameters<Rpc["deleteUsage"]>) {
    return this.service.deleteUsage(...a);
  }
  async prune() {
    return this.service.prune();
  }
}
