/** What requests can ask of the AI queue; one synchronous step each, on the account's own database. */

import type { AiPlanner } from "./ai-planner.js";
import type { AiResults } from "./ai-results.js";
import { type AiStore, allows } from "./ai-store.js";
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

/** Less than the smallest amount shown. */
const ROUNDING = 1e-9;

export class AiQueue {
  constructor(
    private readonly store: AiStore,
    private readonly planner: AiPlanner,
    private readonly results: AiResults,
  ) {}

  /** Null when the collection to take files from does not exist. */
  plan(request: AiPlanRequest): AiPlan | null {
    return this.planner.plan(request, this.store.settings())?.plan ?? null;
  }

  /** Null as for `plan`. */
  start(request: AiStartRequest): AiJob | AiProblem | null {
    return this.store.sql.transaction((): AiJob | AiProblem | null => {
      const settings = this.store.settings();
      if (!settings.enabled) return { problem: "ai_off" };
      const planned = this.planner.plan(request, settings);
      if (!planned) return null;
      const { files, highestUsd, priceProblem } = planned.plan;
      if (files === 0) return { problem: "nothing_to_do" };
      if (highestUsd === null) return { problem: "price_unknown", detail: priceProblem ?? "" };
      if (highestUsd > request.maxUsd + ROUNDING) {
        const detail = `These files may cost up to $${highestUsd.toFixed(4)}.`;
        return { problem: "over_limit", detail };
      }
      return this.store.create(request, settings, planned.files);
    });
  }

  control(id: string, action: AiAction): AiJobDetails | AiProblem {
    const { store } = this;
    return store.sql.transaction((): AiJobDetails | AiProblem => {
      const job = store.job(id);
      if (!job) return { problem: "job_not_found" };
      const open = job.state === "running" || job.state === "paused";
      if (action === "retry") {
        if (!allows(store.settings(), job)) return { problem: "ai_not_allowed" };
        if (store.retry(id) === 0) return { problem: "nothing_to_do" };
      } else if (!open) {
        return { problem: "job_finished" };
      } else if (action === "resume") {
        if (!allows(store.settings(), job)) return { problem: "ai_not_allowed" };
        if (job.state === "paused") store.resume(id);
      } else if (action === "cancel") {
        store.end(id, "canceled", "you");
      } else if (job.state === "running") {
        store.setJob(id, "paused", "you");
      }
      return store.details(id) as AiJobDetails;
    });
  }

  settings(): AiSettings {
    return this.store.settings();
  }

  saveSettings(change: AiSettingsChange): AiSettings {
    return this.store.saveSettings(change);
  }

  jobs(): AiJob[] {
    return this.store.jobs();
  }

  job(id: string): AiJobDetails | null {
    return this.store.details(id);
  }

  /** Take back what models wrote; people's own words stay. */
  clear(): number {
    return this.results.clear();
  }
}
