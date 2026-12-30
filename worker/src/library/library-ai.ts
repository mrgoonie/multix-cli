/**
 * Optional help of an AI model, as clients use it: what the owner allows, a
 * preview of what would be sent and what that can cost, and the jobs. Nothing
 * here talks to a provider; jobs are carried out by AiRunner.
 */

import type { ProviderKeys } from "../provider-secret-names.js";
import type { AccountLibraryStub } from "./account-library.js";
import { type AiInput, parseAiPlan, parseAiSettings, parseMaxUsd } from "./ai-input.js";
import { modelOf } from "./ai-request.js";
import { type AiLedger, monthlyLimit } from "./ai-runner.js";
import {
  AI_JOB_ID_RE,
  AI_MODELS,
  AI_PROVIDERS,
  type AiAction,
  type AiJob,
  type AiJobDetails,
  type AiPlan,
  type AiPlanRequest,
  type AiProblem,
  type AiSettings,
  type AiStartRequest,
  type AiWork,
  settingsFor,
} from "./ai-types.js";
import { LibraryError, type LibraryErrorCode } from "./library-errors.js";
import { MEDIA_REF_PREFIX } from "./library-types.js";

const iso = (time: number): string => new Date(time).toISOString();
/** Amounts here are fractions of a cent. */
const micro = (usd: number): number => Math.round(usd * 1e6) / 1e6;

const PROBLEMS: Record<AiProblem["problem"], [LibraryErrorCode, string]> = {
  ai_off: ["ai_off", "AI descriptions are turned off, so nothing is sent"],
  ai_search_off: [
    "ai_search_off",
    "Search by meaning is turned off, so no file is prepared for it",
  ],
  ai_not_allowed: [
    "ai_off",
    "The settings do not allow what this job was started with: start a new one",
  ],
  nothing_to_do: ["ai_nothing_to_do", "There is no file to send"],
  job_not_found: ["ai_job_not_found", "There is no such AI job"],
  job_finished: ["ai_job_finished", "This job has ended"],
  price_unknown: [
    "ai_price_unknown",
    "Nobody knows what this model costs, so no budget can be kept and nothing is sent",
  ],
  over_limit: ["ai_over_limit", "This may cost more than allowed, so nothing is sent"],
};

function problemOf(problem: AiProblem): LibraryError {
  const [code, message] = PROBLEMS[problem.problem];
  const detail = "detail" in problem ? problem.detail : "";
  return new LibraryError(code, detail ? `${message}. ${detail}` : message);
}

export interface AiDeps {
  index: AccountLibraryStub;
  ledger: AiLedger | undefined;
  keys(): Promise<ProviderKeys>;
  now: () => number;
}

/** Why a job cannot be started now. */
export const AI_BLOCKERS = [
  "off",
  "search_off",
  "no_ledger",
  "no_key",
  "nothing_to_do",
  "price_unknown",
  "over_monthly_budget",
] as const;
export type AiBlocker = (typeof AI_BLOCKERS)[number];

function settingsView(settings: AiSettings) {
  return {
    enabled: settings.enabled,
    semantic_search: settings.semanticSearch,
    embedding_model: settings.embeddingModel,
    provider: settings.provider,
    model: settings.model,
    content: settings.content,
    language: settings.language,
    monthly_budget_usd: settings.monthlyBudgetUsd,
    batch_size: settings.batchSize,
    exclude_projects: settings.excludedProjects,
    updated_at: settings.updatedAt === null ? null : iso(settings.updatedAt),
  };
}

function jobView(job: AiJob) {
  const files = Object.values(job.counts).reduce((a, b) => a + b, 0);
  return {
    id: job.id,
    work: job.work,
    /** About entries of the prompt library instead of files. */
    prompts: job.prompts,
    state: job.state,
    /** Why it waits or ended early; null when it runs or finished. */
    reason: job.reason,
    detail: job.detail,
    provider: job.provider,
    model: job.model,
    content: job.content,
    max_usd: job.maxUsd,
    files,
    counts: job.counts,
    /** Files that `retry` would send again. */
    retryable: job.retryable,
    created_at: iso(job.createdAt),
    updated_at: iso(job.updatedAt),
    finished_at: job.finishedAt === null ? null : iso(job.finishedAt),
  };
}

export class LibraryAi {
  constructor(private readonly deps: AiDeps) {}

  /** What is allowed, what it cost this month, and the models to choose from. */
  async status() {
    const settings = await this.deps.index.aiSettings();
    const search = settingsFor(settings, "embed");
    const [month, hasKey, hasSearchKey, jobs, coverage] = await Promise.all([
      this.month(settings),
      this.hasKey(settings),
      this.hasKey(search),
      this.deps.index.aiJobs(),
      this.deps.index.aiCoverage(),
    ]);
    const modelsFor = (work: AiWork) => AI_MODELS.filter((model) => model.work === work);
    return {
      settings: settingsView(settings),
      sends_to: AI_PROVIDERS[settings.provider].host,
      key_saved: hasKey,
      month,
      models: modelsFor("describe").map(({ provider, model, image }) => ({
        provider,
        model,
        image,
      })),
      /** Search by meaning: where searches go, and how many files it can find. */
      search: {
        enabled: settings.enabled && settings.semanticSearch,
        sends_to: AI_PROVIDERS[search.provider].host,
        key_saved: hasSearchKey,
        prepared: coverage.prepared,
        files: coverage.files,
        /** Entries of the prompt library. */
        prompts: coverage.prompts,
        models: modelsFor("embed").map(({ provider, model }) => ({ provider, model })),
      },
      jobs: jobs.map(jobView),
    };
  }

  async updateSettings(input: AiInput) {
    return settingsView(await this.deps.index.saveAiSettings(parseAiSettings(input)));
  }

  /** A saved key that cannot be decrypted is as good as none. */
  private async hasKey(settings: AiSettings): Promise<boolean> {
    const keys = await this.deps.keys().catch((): ProviderKeys => ({}));
    return Boolean(keys[AI_PROVIDERS[settings.provider].key]);
  }

  /** Null for amounts nobody can tell, because this server keeps no ledger. */
  private async month(settings: AiSettings) {
    const committed = await this.deps.ledger?.committed(monthlyLimit(settings, this.deps.now()));
    return {
      limit_usd: settings.monthlyBudgetUsd,
      /** Spent, and held for requests under way or without an answer. */
      committed_usd: committed ?? null,
      remaining_usd:
        committed === undefined ? null : micro(Math.max(0, settings.monthlyBudgetUsd - committed)),
    };
  }

  private async plan(request: AiPlanRequest): Promise<AiPlan> {
    const plan = await this.deps.index.aiPlan(request);
    if (!plan) throw new LibraryError("collection_not_found", "Collection not found");
    return plan;
  }

  private async blockers(
    work: AiWork,
    settings: AiSettings,
    plan: AiPlan,
    remaining: number | null,
  ): Promise<AiBlocker[]> {
    const found: [AiBlocker, boolean][] = [
      ["off", !settings.enabled],
      ["search_off", settings.enabled && work === "embed" && !settings.semanticSearch],
      ["no_ledger", !this.deps.ledger],
      ["no_key", !(await this.hasKey(settings))],
      ["nothing_to_do", plan.files === 0],
      ["price_unknown", plan.files > 0 && plan.highestUsd === null],
      [
        "over_monthly_budget",
        plan.highestUsd !== null && remaining !== null && plan.highestUsd > remaining,
      ],
    ];
    return found.filter(([, applies]) => applies).map(([name]) => name);
  }

  /** What a job would send and cost. Nothing is sent, and nothing is queued. */
  async preview(input: AiInput = {}) {
    const request = parseAiPlan(input);
    const settings = settingsFor(await this.deps.index.aiSettings(), request.work);
    const [plan, month] = await Promise.all([this.plan(request), this.month(settings)]);
    const blocked = await this.blockers(request.work, settings, plan, month.remaining_usd);
    const { sample } = plan;
    return {
      work: request.work,
      prompts: request.prompts ?? false,
      provider: settings.provider,
      model: settings.model,
      sends_to: AI_PROVIDERS[settings.provider].host,
      content: settings.content,
      files: plan.files,
      /** Files whose picture itself is sent. */
      images: plan.images,
      /** Pictures are allowed, but multix sends none to this model. */
      image_support: modelOf(settings.provider, settings.model)?.image ?? false,
      /** Files that are left out, by reason. */
      skipped: plan.skipped,
      more: plan.more,
      estimate: {
        expected_usd: plan.expectedUsd === null ? null : micro(plan.expectedUsd),
        /** The most it can cost; this much has to fit in the limits. */
        highest_usd: plan.highestUsd === null ? null : Math.ceil(plan.highestUsd * 1e6) / 1e6,
        rate: plan.rate,
        problem: plan.priceProblem,
      },
      month,
      can_start: blocked.length === 0,
      blocked_by: blocked,
      /** Exactly what is sent for the first of the files. */
      sample: sample && {
        id: sample.assetId,
        version: sample.version,
        name: sample.name,
        text: sample.text,
        image: sample.image,
      },
    };
  }

  /** Queue files. `max_usd` is what the caller agreed to after a preview. */
  async start(input: AiInput, source: AiStartRequest["source"]) {
    const { max_usd, ...what } = input;
    const request = parseAiPlan(what);
    const maxUsd = parseMaxUsd(max_usd);
    const settings = settingsFor(await this.deps.index.aiSettings(), request.work);
    if (!settings.enabled) throw problemOf({ problem: "ai_off" });
    if (request.work === "embed" && !settings.semanticSearch) {
      throw problemOf({ problem: "ai_search_off" });
    }
    if (!this.deps.ledger) {
      throw new LibraryError("unavailable", "This server keeps no usage records, so no budget");
    }
    const [plan, month] = await Promise.all([this.plan(request), this.month(settings)]);
    const blocked = await this.blockers(request.work, settings, plan, month.remaining_usd);
    if (blocked.includes("no_key")) {
      const { key } = AI_PROVIDERS[settings.provider];
      throw new LibraryError("ai_key_missing", `Save ${key} in /dashboard first`);
    }
    if (blocked.includes("over_monthly_budget")) {
      const detail = `These files may cost up to $${plan.highestUsd?.toFixed(4)} and $${month.remaining_usd?.toFixed(4)} is left this month.`;
      throw problemOf({ problem: "over_limit", detail });
    }
    const job = await this.deps.index.startAi({ ...request, maxUsd, source });
    if (!job) throw new LibraryError("collection_not_found", "Collection not found");
    if ("problem" in job) throw problemOf(job);
    return jobView(job);
  }

  async job(id: unknown) {
    const job = await this.deps.index.aiJob(jobId(id));
    if (!job) throw problemOf({ problem: "job_not_found" });
    return detailsView(job);
  }

  async control(id: unknown, action: AiAction) {
    const job = await this.deps.index.controlAi(jobId(id), action);
    if ("problem" in job) throw problemOf(job);
    return detailsView(job);
  }

  /** Take back every description and tag that models wrote, and what a search by meaning uses. */
  async clear() {
    return { files: await this.deps.index.clearAi() };
  }
}

function jobId(value: unknown): string {
  if (typeof value === "string" && AI_JOB_ID_RE.test(value)) return value;
  throw problemOf({ problem: "job_not_found" });
}

const detailsView = (job: AiJobDetails) => ({
  ...jobView(job),
  /** Files that are not done, those with a problem first. */
  items: job.items.map((item) => ({
    id: item.assetId,
    ref: job.prompts ? item.assetId : `${MEDIA_REF_PREFIX}${item.assetId}`,
    version: item.version,
    name: item.name,
    state: item.state,
    error: item.error,
  })),
});

export type AiStatusView = Awaited<ReturnType<LibraryAi["status"]>>;
export type AiPreviewView = Awaited<ReturnType<LibraryAi["preview"]>>;
export type AiJobView = ReturnType<typeof jobView>;
