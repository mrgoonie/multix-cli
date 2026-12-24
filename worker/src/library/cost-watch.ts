/** Watches costs and space: files nobody uses, the price of a bucket, and the limits people set. */

import type { AccountLibraryStub } from "./account-library.js";
import { sumOf, usd } from "./cost-allocation.js";
import { type CostInput, parseAlert, parseUnusedQuery } from "./cost-input.js";
import type { CostReader, Costs } from "./cost-reader.js";
import { ALERT_ID_RE, type AlertProblem, type CostAlert } from "./cost-types.js";
import { bad } from "./input-checks.js";
import { LibraryError } from "./library-errors.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import { MEDIA_REF_PREFIX } from "./library-types.js";
import { type StorageRate, storageRates, storageView } from "./storage-cost.js";

const DAY = 86_400_000;
const iso = (time: number): string => new Date(time).toISOString();

const ALERT_PROBLEMS: Record<AlertProblem, string> = {
  alert_not_found: "There is no such alert",
  project_not_found: "Project not found",
  limit_reached: "There are too many alerts: delete one first",
};
const alertError = (problem: AlertProblem) => new LibraryError(problem, ALERT_PROBLEMS[problem]);

export class LibraryCostWatch {
  constructor(
    private readonly index: AccountLibraryStub,
    private readonly reader: CostReader,
    private readonly storage: () => Promise<ConnectedStorage | null>,
    private readonly now: () => number,
  ) {}

  /** Files with no use on record for the asked time, and how sure that is. */
  async unused(input: CostInput = {}) {
    const { days, limit, project } = parseUnusedQuery(input);
    const storage = await this.storage();
    const [found, use] = await Promise.all([
      this.index.costUnused(
        days,
        storage && {
          bindingId: storage.binding.id,
          public: Boolean(storage.settings.publicBaseUrl),
        },
        { projectId: project ?? null, limit },
      ),
      this.index.costStorage("project", this.now() - DAY, this.now(), [], null),
    ]);
    const rates = storageRates(use);
    const rate = storage ? (rates.get(storage.binding.id)?.usd_per_gb_month ?? null) : null;
    const monthly = (bytes: number) => (rate === null ? null : (bytes / 1e9) * rate);
    return {
      days,
      /** Uses are recorded from this time on; what happened before nobody knows. */
      watched_since: iso(found.watchedSince),
      unused: { ...found.unused, monthly_usd: monthly(found.unused.bytes) },
      in_use: found.inUse,
      not_known: found.notKnown,
      files: found.files.map((file) => ({
        id: file.assetId,
        ref: `${MEDIA_REF_PREFIX}${file.assetId}`,
        name: file.name,
        kind: file.kind,
        project_id: file.projectId,
        versions: file.versions,
        bytes: file.bytes,
        monthly_usd: monthly(file.bytes),
        evidence: {
          created_at: iso(file.createdAt),
          last_used_at: file.lastUsedAt === null ? null : iso(file.lastUsedAt),
          uses_recorded: 0,
          no_use_since: iso(this.now() - days * DAY),
        },
      })),
    };
  }

  /** A price for the connected bucket; null goes back to the list price. */
  async setStorageRate(input: { usd_per_gb_month?: unknown }): Promise<StorageRate> {
    const value = input.usd_per_gb_month;
    if (value !== null && (typeof value !== "number" || !(value >= 0 && value <= 100))) {
      bad("usd_per_gb_month must be a number from 0 to 100, or null for the list price");
    }
    const storage = await this.storage();
    if (!storage) throw new LibraryError("storage_not_configured", "No output storage is set up");
    await this.index.saveStorageRate(storage.binding, value as number | null);
    return (await this.storageRate()) as StorageRate;
  }

  /** Price of the connected bucket; null without one that has files. */
  async storageRate(): Promise<StorageRate | null> {
    const storage = await this.storage();
    if (!storage) return null;
    const use = await this.index.costStorage("project", this.now() - DAY, this.now(), [], null);
    return storageRates(use).get(storage.binding.id) ?? null;
  }

  async saveAlert(id: string | null, input: Record<string, unknown>) {
    if (id !== null && !ALERT_ID_RE.test(id)) {
      throw alertError("alert_not_found");
    }
    const before =
      id === null ? undefined : (await this.index.costAlerts()).find((a) => a.id === id);
    if (id !== null && !before) {
      throw alertError("alert_not_found");
    }
    const saved = await this.index.saveCostAlert(id, parseAlert(input, before));
    if ("problem" in saved) throw alertError(saved.problem);
    return alertView(saved);
  }

  async deleteAlert(id: unknown) {
    if (typeof id !== "string" || !(await this.index.removeCostAlert(id))) {
      throw alertError("alert_not_found");
    }
    return { deleted: true, id };
  }

  /** Every alert with the value it is about now. */
  async alerts() {
    return { alerts: await this.measured() };
  }

  /** Remember which limits are passed now; answers those that were not passed at the last check. */
  async checkAlerts() {
    const passed = [];
    for (const alert of await this.measured()) {
      if (alert.state === "not_known") continue;
      if (await this.index.noteCostAlert(alert.id, alert.state === "crossed")) passed.push(alert);
    }
    return passed;
  }

  private async measured() {
    const [alerts, projects] = await Promise.all([this.index.costAlerts(), this.index.projects()]);
    const known = new Set(projects.map(({ id }) => id));
    const periods = new Map<number, Promise<Costs>>();
    const checked = [];
    for (const alert of alerts) {
      const gone = alert.projectId !== null && !known.has(alert.projectId);
      const { value, exact } = gone
        ? { value: null, exact: false }
        : await this.measure(alert, periods);
      const crossed = value !== null && value >= alert.threshold;
      const state = crossed ? "crossed" : exact ? "ok" : "not_known";
      checked.push({
        ...alertView(alert),
        /** null: it cannot be told. For money, a sum that leaves out unknown costs. */
        value,
        state: state as "crossed" | "ok" | "not_known",
      });
    }
    return checked;
  }

  private async measure(
    { metric, projectId, days }: CostAlert,
    periods: Map<number, Promise<Costs>>,
  ): Promise<{ value: number | null; exact: boolean }> {
    const to = this.now();
    const from = to - days * DAY;
    if (metric === "spend_usd" || metric === "unknown_runs") {
      if (!this.reader.available) return { value: null, exact: false };
      const reading = periods.get(days) ?? this.reader.period(from, to);
      periods.set(days, reading);
      const costs = await reading;
      const sum = sumOf(
        costs.parts.filter((part) => !projectId || costs.projectOf(part) === projectId),
      );
      if (metric === "unknown_runs") return { value: sum.unknownRuns, exact: !costs.truncated };
      const view = sum.view();
      return {
        value: usd(sum.nanos),
        exact: !costs.truncated && view.unknown_runs + view.pending_runs === 0,
      };
    }
    if (metric === "unused_bytes") {
      const { unused } = await this.unused({ days, project: projectId ?? undefined, limit: 1 });
      return { value: unused.bytes, exact: true };
    }
    const use = await this.index.costStorage("project", from, to, [], projectId);
    const space = storageView(use.totals, storageRates(use));
    if (metric === "storage_bytes") return { value: space.bytes, exact: true };
    return { value: space.monthly_usd, exact: !space.partly_unknown };
  }
}

const alertView = (alert: CostAlert) => ({
  id: alert.id,
  name: alert.name,
  metric: alert.metric,
  project_id: alert.projectId,
  days: alert.days,
  threshold: alert.threshold,
  created_at: iso(alert.createdAt),
  /** When a check first found it passed; null while it was not at the last check. */
  crossed_at: alert.crossedAt === null ? null : iso(alert.crossedAt),
});

export type UnusedReport = Awaited<ReturnType<LibraryCostWatch["unused"]>>;
export type AlertViews = Awaited<ReturnType<LibraryCostWatch["alerts"]>>["alerts"];
