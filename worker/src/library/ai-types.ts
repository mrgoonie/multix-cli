/**
 * Optional help of an AI model with the library: what the owner allows, the
 * queue of files that are sent, and what came back. It is off until the owner
 * turns it on, and nothing here is ever sent anywhere by a migration, a
 * restore or a request that does not name it.
 */

import type { ProviderSecretName } from "../provider-secret-names.js";
import type { AssetFilter, MediaKind } from "./library-types.js";

export const AI_JOB_ID_RE = /^ai_[0-9a-f]{32}$/;

/**
 * What a job does with files. `describe`: a description and tags; `embed`: the
 * numbers a search by meaning compares (embedding.ts).
 */
export const AI_WORKS = ["describe", "embed"] as const;
export type AiWork = (typeof AI_WORKS)[number];

/**
 * What may leave the account. `details`: name, type, length, project and the
 * owner's tags, and for `embed` also the description and all tags; `prompt`:
 * the prompt the file was made with; `image`: the picture itself, for image
 * files, only to describe them.
 */
export const AI_CONTENT = ["details", "prompt", "image"] as const;
export type AiContent = (typeof AI_CONTENT)[number];

export const AI_LANGUAGES = ["en", "vi"] as const;
export type AiLanguage = (typeof AI_LANGUAGES)[number];

export const AI_PROVIDERS = {
  gemini: { host: "generativelanguage.googleapis.com", key: "GEMINI_API_KEY" },
  openai: { host: "api.openai.com", key: "OPENAI_API_KEY" },
} as const satisfies Record<string, { host: string; key: ProviderSecretName }>;
export type AiProvider = keyof typeof AI_PROVIDERS;

export interface AiModel {
  provider: AiProvider;
  model: string;
  work: AiWork;
  /** Pictures can be sent, because the most tokens one can cost is published. */
  image: boolean;
  /** For `embed`: how many numbers describe a file. */
  dimensions?: number;
}

/** Models whose price is known (src/budget/text-model-prices.ts); the first of a kind is the default. */
export const AI_MODELS: readonly AiModel[] = [
  { provider: "gemini", model: "gemini-3.5-flash-lite", work: "describe", image: true },
  { provider: "gemini", model: "gemini-3.1-flash-lite", work: "describe", image: true },
  { provider: "gemini", model: "gemini-3.6-flash", work: "describe", image: true },
  { provider: "gemini", model: "gemini-3.8-flash", work: "describe", image: true },
  // OpenAI does not publish how many tokens a picture is for this model.
  { provider: "openai", model: "gpt-6-luna", work: "describe", image: false },
  {
    provider: "gemini",
    model: "gemini-embedding-2",
    work: "embed",
    image: false,
    dimensions: 768,
  },
  {
    provider: "openai",
    model: "text-embedding-3-small",
    work: "embed",
    image: false,
    dimensions: 768,
  },
  {
    provider: "openai",
    model: "text-embedding-3-large",
    work: "embed",
    image: false,
    dimensions: 768,
  },
];

/** What the owner allows. */
export interface AiSettings {
  enabled: boolean;
  /** Search by meaning is allowed as well: files for it, and the text of each such search. */
  semanticSearch: boolean;
  /** One of the models for `embed`; `provider` and `model` are for `describe`. */
  embeddingModel: string;
  provider: AiProvider;
  model: string;
  content: AiContent[];
  /** Language of the descriptions and tags. */
  language: AiLanguage;
  /** The most that may be spent in a calendar month (UTC). */
  monthlyBudgetUsd: number;
  /** The most files one job may take. */
  batchSize: number;
  /** Projects whose files are never sent. */
  excludedProjects: string[];
  updatedAt: number | null;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  enabled: false,
  semanticSearch: false,
  embeddingModel: "gemini-embedding-2",
  provider: "gemini",
  model: "gemini-3.5-flash-lite",
  content: ["details"],
  language: "en",
  monthlyBudgetUsd: 1,
  batchSize: 50,
  excludedProjects: [],
  updatedAt: null,
};

/** The model that does this work under these settings, as `provider` and `model`. */
export function settingsFor(settings: AiSettings, work: AiWork): AiSettings {
  if (work === "describe") return settings;
  const chosen = AI_MODELS.find((m) => m.work === work && m.model === settings.embeddingModel);
  return { ...settings, provider: chosen?.provider ?? "gemini", model: settings.embeddingModel };
}

export type AiSettingsChange = Partial<Omit<AiSettings, "updatedAt">>;

/** The settings after a change. Another provider brings its own model, unless one is given. */
export function changedSettings(current: AiSettings, change: AiSettingsChange): AiSettings {
  const { provider } = change;
  const model =
    provider && provider !== current.provider
      ? AI_MODELS.find((m) => m.work === "describe" && m.provider === provider)?.model
      : undefined;
  return { ...current, ...(model ? { model } : {}), ...change };
}

export const MAX_AI_BATCH = 500;
export const MAX_AI_BUDGET_USD = 10_000;

/** Why a file is not sent. */
export const AI_SKIPS = [
  "done",
  "queued",
  "uncertain",
  "described_by_you",
  "excluded",
  "nothing_to_send",
  "not_readable",
  "changed",
  "not_found",
] as const;
export type AiSkip = (typeof AI_SKIPS)[number];

export interface AiPlanRequest {
  work: AiWork;
  /** These files, or the files that match the filters. */
  ids?: string[];
  filter?: AssetFilter;
  /** The most files to take; the batch size of the settings when that is less. */
  limit?: number;
  /** Also files this model has done already. */
  again: boolean;
  /** Entries of the prompt library instead of files; only for `embed`. */
  prompts?: boolean;
}

/** One file as it would be sent. */
export interface AiSample {
  assetId: string;
  version: number;
  name: string;
  kind: MediaKind | "prompt";
  text: string;
  /** The picture goes along. */
  image: boolean;
}

export interface AiPlan {
  files: number;
  /** Of those, how many go with their picture. */
  images: number;
  skipped: Partial<Record<AiSkip, number>>;
  /** More files match than one job takes. */
  more: boolean;
  sample: AiSample | null;
  /** Null when the model has no known price. */
  expectedUsd: number | null;
  highestUsd: number | null;
  rate: { id: string; source: string; checked: string } | null;
  priceProblem: string | null;
}

export interface AiStartRequest extends AiPlanRequest {
  maxUsd: number;
  /** Where it was asked for: rest, mcp or dashboard. */
  source: "rest" | "mcp" | "dashboard";
}

export const AI_JOB_STATES = ["running", "paused", "done", "canceled"] as const;
export type AiJobState = (typeof AI_JOB_STATES)[number];

/** Why a job stands still, or ended early. */
export const AI_JOB_REASONS = [
  "you",
  "turned_off",
  "settings_changed",
  "budget",
  "unknown_price",
  "no_key",
  "key_refused",
  "rate_limited",
  "unreachable",
  "account_blocked",
  "no_ledger",
] as const;
export type AiJobReason = (typeof AI_JOB_REASONS)[number];

export const AI_ITEM_STATES = [
  "queued",
  "sending",
  "done",
  "failed",
  /** Sent, but no answer came: it may have been charged, so it is not sent again by itself. */
  "uncertain",
  "skipped",
  "canceled",
] as const;
export type AiItemState = (typeof AI_ITEM_STATES)[number];

export interface AiJob {
  id: string;
  work: AiWork;
  /** About entries of the prompt library instead of files. */
  prompts: boolean;
  provider: AiProvider;
  model: string;
  content: AiContent[];
  language: AiLanguage;
  maxUsd: number;
  source: AiStartRequest["source"];
  state: AiJobState;
  reason: AiJobReason | null;
  /** What the ledger or the provider said about it, without request data. */
  detail: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  counts: Record<AiItemState, number>;
  /** Files that `retry` would send again. */
  retryable: number;
}

export interface AiItem {
  assetId: string;
  version: number;
  name: string | null;
  state: AiItemState;
  error: string | null;
  runId: string | null;
}

export interface AiJobDetails extends AiJob {
  /** Files that are not done, those with a problem first. */
  items: AiItem[];
}

export const AI_ACTIONS = ["pause", "resume", "cancel", "retry"] as const;
export type AiAction = (typeof AI_ACTIONS)[number];

/** Why a job could not be started or changed. */
export type AiProblem =
  | {
      problem:
        | "ai_off"
        | "ai_search_off"
        | "nothing_to_do"
        | "job_not_found"
        | "job_finished"
        | "ai_not_allowed";
    }
  | { problem: "price_unknown" | "over_limit"; detail: string };

/** Who wrote the description a file has. */
export interface Description {
  text: string;
  source: "ai" | "user";
  /** The version it was written for. */
  version: number;
  provider: string | null;
  model: string | null;
  runId: string | null;
  createdAt: number;
}

export const LIBRARY_AI_COMMANDS: Record<AiWork, string> = {
  describe: "library-ai describe",
  embed: "library-ai embed",
};
/** The ledger's name for turning the text of a search into numbers. */
export const LIBRARY_SEARCH_COMMAND = "library-ai search";
