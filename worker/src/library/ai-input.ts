/** Checks what clients send about AI descriptions: settings, and the files of a job. */

import {
  AI_CONTENT,
  AI_LANGUAGES,
  AI_MODELS,
  AI_PROVIDERS,
  AI_WORKS,
  type AiPlanRequest,
  type AiProvider,
  type AiSettingsChange,
  MAX_AI_BATCH,
  MAX_AI_BUDGET_USD,
} from "./ai-types.js";
import { bad, flag, isEmpty, oneOf, wholeNumber } from "./input-checks.js";
import { assetIdOf } from "./library-views.js";
import { FILTER_FIELDS, type FilterInput, parseFilter, parseProjectId } from "./organise-input.js";

export const AI_SETTING_FIELDS = [
  "enabled",
  "semantic_search",
  "embedding_model",
  "provider",
  "model",
  "content",
  "language",
  "monthly_budget_usd",
  "batch_size",
  "exclude_projects",
] as const;
export const AI_PLAN_FIELDS = [
  "work",
  "ids",
  "limit",
  "again",
  "prompts",
  ...FILTER_FIELDS,
] as const;

export type AiInput = Record<string, unknown>;

const MODEL_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const MAX_EXCLUDED = 100;

function onlyKnown(input: AiInput, fields: readonly string[]): void {
  for (const name of Object.keys(input)) {
    if (!fields.includes(name)) bad(`Unknown field "${name}". Use: ${fields.join(", ")}`);
  }
}

function list(value: unknown, name: string, max: number): unknown[] {
  const items =
    typeof value === "string"
      ? value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      : value;
  if (!Array.isArray(items) || items.length > max) bad(`${name} must be a list of at most ${max}`);
  return items as unknown[];
}

export function parseUsd(value: unknown, name: string, max: number): number {
  const usd = typeof value === "string" && /^\d{1,7}(\.\d{1,9})?$/.test(value) ? +value : value;
  if (typeof usd !== "number" || !(usd > 0 && usd <= max)) {
    bad(`${name} must be an amount in USD above 0 and up to ${max}, such as 0.25`);
  }
  return usd as number;
}

/** The most one job may cost; there is no default, because somebody has to agree to it. */
export const parseMaxUsd = (value: unknown): number =>
  isEmpty(value)
    ? bad(
        "max_usd is needed: the most this job may cost, such as estimate.highest_usd of a preview",
      )
    : parseUsd(value, "max_usd", MAX_AI_BUDGET_USD);

/** What to change in the settings; what is left out stays. */
export function parseAiSettings(input: AiInput): AiSettingsChange {
  onlyKnown(input, AI_SETTING_FIELDS);
  if (Object.keys(input).length === 0) {
    bad(`Nothing to change. Use: ${AI_SETTING_FIELDS.join(", ")}`);
  }
  const next: AiSettingsChange = {};
  if (input.enabled !== undefined) next.enabled = flag(input.enabled, "enabled");
  if (input.semantic_search !== undefined) {
    next.semanticSearch = flag(input.semantic_search, "semantic_search");
  }
  const embedders = AI_MODELS.filter((m) => m.work === "embed").map((m) => m.model);
  const embedder = oneOf(input.embedding_model, "embedding_model", embedders);
  if (embedder) next.embeddingModel = embedder;
  const names = Object.keys(AI_PROVIDERS) as AiProvider[];
  const provider = oneOf(input.provider, "provider", names);
  if (provider) next.provider = provider;
  if (!isEmpty(input.model)) {
    const { model } = input;
    if (typeof model !== "string" || !MODEL_RE.test(model)) bad("model must be a model id");
    next.model = model as string;
  }
  if (input.content !== undefined) {
    const kinds = list(input.content, "content", AI_CONTENT.length);
    next.content = AI_CONTENT.filter((kind) => kinds.includes(kind));
    if (next.content.length === 0 || kinds.some((k) => !AI_CONTENT.includes(k as never))) {
      bad(`content must be one or more of: ${AI_CONTENT.join(", ")}`);
    }
  }
  const language = oneOf(input.language, "language", AI_LANGUAGES);
  if (language) next.language = language;
  if (input.monthly_budget_usd !== undefined) {
    next.monthlyBudgetUsd = parseUsd(
      input.monthly_budget_usd,
      "monthly_budget_usd",
      MAX_AI_BUDGET_USD,
    );
  }
  if (input.batch_size !== undefined) {
    next.batchSize = wholeNumber(input.batch_size, "batch_size", 1, MAX_AI_BATCH);
  }
  if (input.exclude_projects !== undefined) {
    const projects = list(input.exclude_projects, "exclude_projects", MAX_EXCLUDED);
    next.excludedProjects = [...new Set(projects.map(parseProjectId))];
  }
  return next;
}

/** Which files a preview or a job is about: `ids`, or the filters of the file list. */
export function parseAiPlan(input: AiInput): AiPlanRequest {
  onlyKnown(input, AI_PLAN_FIELDS);
  const { ids, limit, again } = input;
  const filters: FilterInput = Object.fromEntries(
    FILTER_FIELDS.filter((name) => !isEmpty(input[name])).map((name) => [name, input[name]]),
  );
  const byId = !isEmpty(ids);
  if (byId && Object.keys(filters).length > 0) bad("Use ids or filters, not both");
  const work = oneOf(input.work, "work", AI_WORKS) ?? "describe";
  const prompts = isEmpty(input.prompts) ? false : flag(input.prompts, "prompts");
  if (prompts && work !== "embed") bad("prompts can only be prepared for search: work = embed");
  if (prompts && (byId || Object.keys(filters).length > 0)) {
    bad("prompts takes no ids or filters");
  }
  return {
    work,
    ...(prompts ? { prompts } : {}),
    ...(byId
      ? { ids: list(ids, "ids", MAX_AI_BATCH).map(assetIdOf) }
      : { filter: parseFilter(filters) }),
    ...(isEmpty(limit) ? {} : { limit: wholeNumber(limit, "limit", 1, MAX_AI_BATCH) }),
    again: isEmpty(again) ? false : flag(again, "again"),
  };
}
