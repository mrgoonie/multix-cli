/**
 * The prompt library as REST and MCP use it: both check input here, so rules
 * and errors are the same. Built for one authenticated account.
 */

import { slug } from "../../../src/prompts/normalize.js";
import { renderPrompt } from "../../../src/prompts/render.js";
import {
  PROMPT_KINDS,
  PROMPT_MODALITIES,
  type PromptEntry,
  type PromptFilter,
} from "../../../src/prompts/types.js";
import { JobRunner, type JobToolsContext, redactSecrets, scrubList } from "../jobs/job-runner.js";
import { JOB_ID_RE } from "../jobs/job-store.js";
import type { AccountLibraryStub } from "../library/account-library.js";
import type { AiStartRequest } from "../library/ai-types.js";
import { MAX_SEARCH_CHARS } from "../library/embedding.js";
import { bad, isEmpty, oneOf, text, wholeNumber } from "../library/input-checks.js";
import { LibraryError } from "../library/library-errors.js";
import { DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS } from "../library/library-search.js";
import { MAX_PROMPTS, type PromptRow } from "../library/prompt-store.js";
import { sha256Hex } from "../library/storage-binding.js";
import { parseExamples, parseRecipe } from "./recipe-input.js";

export const PROMPT_ID_RE = /^prm_[0-9a-f]{32}$/;
export const DEFAULT_PROMPT_PAGE = 20;
export const MAX_PROMPT_PAGE = 100;
/** The job command whose output `saveJob` reads. */
const EXTRACT_COMMAND = "prompt extract";

export const PROMPT_FILTER_NAMES = [
  "q",
  "kind",
  "modality",
  "style",
  "use_case",
  "technique",
  "mood",
  "model",
  "tag",
  "platform",
  "limit",
  "offset",
] as const;

export function parsePromptFilter(input: Record<string, unknown>): PromptFilter {
  const filter: PromptFilter = {
    limit: isEmpty(input.limit)
      ? DEFAULT_PROMPT_PAGE
      : wholeNumber(input.limit, "limit", 1, MAX_PROMPT_PAGE),
    offset: isEmpty(input.offset) ? 0 : wholeNumber(input.offset, "offset", 0, MAX_PROMPTS),
  };
  const q = text(input.q, "q", 200);
  if (q !== undefined) filter.q = q;
  const kind = oneOf(input.kind, "kind", PROMPT_KINDS);
  if (kind !== undefined) filter.kind = kind;
  const modality = oneOf(input.modality, "modality", PROMPT_MODALITIES);
  if (modality !== undefined) filter.modality = modality;
  for (const name of ["style", "use_case", "technique", "mood", "tag"] as const) {
    const value = text(input[name], name, 80);
    if (value !== undefined) filter[name] = slug(value);
  }
  const model = text(input.model, "model", 120);
  if (model !== undefined) filter.model = model;
  const platform = text(input.platform, "platform", 80);
  if (platform !== undefined) filter.platform = platform.toLowerCase();
  return filter;
}

function entryOf(row: PromptRow): PromptEntry {
  return {
    id: row.id,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    examples: JSON.parse(row.examples_json),
    recipe: JSON.parse(row.recipe_json),
  };
}

const notFound = (): never => {
  throw new LibraryError("not_found", "No such prompt");
};

/** The `data` of a `multix.result/v1` envelope, or the document itself. */
function recipeOfOutput(output: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    return bad(
      "The job did not print a complete prompt recipe (its output was cut or is not JSON)",
    );
  }
  const envelope = parsed as { schema?: unknown; data?: unknown } | null;
  const document = envelope?.schema === "multix.result/v1" ? envelope.data : parsed;
  const wrapped = document as { recipe?: unknown } | null | undefined;
  return wrapped?.recipe ?? document;
}

export class PromptService {
  constructor(private readonly library: AccountLibraryStub) {}

  async search(input: Record<string, unknown>) {
    const filter = parsePromptFilter(input);
    const { rows, total } = await this.library.searchPrompts(filter);
    const next = (filter.offset ?? 0) + rows.length;
    return {
      prompts: rows.map(entryOf),
      total,
      next_offset: next < total ? next : null,
    };
  }

  /**
   * Find by what entries are about. The text of a new search goes to the AI
   * provider the owner allowed; otherwise words answer and `fallback` says why.
   */
  async searchByMeaning(input: Record<string, unknown>, source: AiStartRequest["source"]) {
    for (const name of Object.keys(input)) {
      if (name === "offset" || !(PROMPT_FILTER_NAMES as readonly string[]).includes(name)) {
        const fields = PROMPT_FILTER_NAMES.filter((field) => field !== "offset");
        bad(`Unknown field "${name.slice(0, 40)}". Use: ${fields.join(", ")}`);
      }
    }
    const query = text(input.q, "q", MAX_SEARCH_CHARS);
    if (!query?.trim()) bad("q is needed: what you are looking for, in your own words");
    const limit = isEmpty(input.limit)
      ? DEFAULT_SEARCH_RESULTS
      : wholeNumber(input.limit, "limit", 1, MAX_SEARCH_RESULTS);
    const {
      q: _query,
      limit: _page,
      offset: _offset,
      ...filter
    } = parsePromptFilter({
      ...input,
      q: undefined,
      limit: undefined,
    });
    const answer = await this.library.searchPromptsByMeaning({
      query: query as string,
      filter,
      limit,
      source,
    });
    return {
      query: query as string,
      by: answer.by,
      fallback: answer.fallback && { reason: answer.fallback, detail: answer.detail },
      results: answer.hits.map(({ row, score, words }) => ({
        entry: entryOf(row),
        score: score === null ? null : Math.round(score * 1e4) / 1e4,
        words,
      })),
      compared: answer.compared,
      not_compared: answer.notCompared,
      cost_usd: answer.costUsd,
    };
  }

  async get(id: unknown): Promise<PromptEntry> {
    const row =
      typeof id === "string" && PROMPT_ID_RE.test(id) ? await this.library.getPrompt(id) : null;
    return row ? entryOf(row) : notFound();
  }

  async create(input: { recipe?: unknown; examples?: unknown }, id?: string) {
    const recipe = parseRecipe(input.recipe);
    const result = await this.library.createPrompt(
      id ?? `prm_${crypto.randomUUID().replaceAll("-", "")}`,
      recipe,
      parseExamples(input.examples),
    );
    if (result === "limit") {
      throw new LibraryError(
        "prompt_limit",
        `The prompt library is full (${MAX_PROMPTS} entries): delete some first`,
      );
    }
    return { entry: entryOf(result.row), created: result.created };
  }

  /**
   * Save what a finished `prompt extract` job of this account printed. The
   * entry's id comes from the job, so saving again returns the same entry.
   */
  async saveJob(jobs: JobToolsContext, jobId: unknown, examples?: unknown) {
    if (typeof jobId !== "string" || !JOB_ID_RE.test(jobId)) bad("job_id must be a job id");
    const id = jobId as string;
    const owned = await jobs.store.ownedBy(id, jobs.userId);
    // Also answers a job of another account.
    const runner = new JobRunner(jobs);
    const { view } = await runner.inspect(id);
    if (owned?.command !== EXTRACT_COMMAND) bad(`Only a "${EXTRACT_COMMAND}" job can be saved`);
    if (view.status !== "succeeded") {
      throw new LibraryError(
        "job_not_ready",
        `The job is ${view.status}: only a succeeded one can be saved`,
      );
    }
    // `promptResult` is the whole output; an older container only has the cut `stdout`.
    const output = view.result?.promptResult ?? view.result?.stdout ?? "";
    const secrets = scrubList(jobs.keys, await jobs.r2Settings());
    return this.create(
      { recipe: recipeOfOutput(redactSecrets(output, secrets)), examples },
      `prm_${(await sha256Hex(`${jobs.userId}:${id}`)).slice(0, 32)}`,
    );
  }

  /** Top-level fields of `recipe` replace the stored ones; `examples` replaces the list. */
  async update(id: unknown, input: { recipe?: unknown; examples?: unknown }): Promise<PromptEntry> {
    if (input.recipe === undefined && input.examples === undefined) {
      bad("Give recipe or examples to change");
    }
    const patch = input.recipe ?? {};
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
      bad("recipe must be an object");
    }
    if (typeof id !== "string" || !PROMPT_ID_RE.test(id)) return notFound();
    // The change is merged here and written only over the row it was merged with.
    for (let attempt = 0; attempt < 3; attempt++) {
      const seen = await this.library.getPrompt(id);
      if (!seen) return notFound();
      const current = entryOf(seen);
      const row = await this.library.updatePrompt(
        id,
        parseRecipe({ ...current.recipe, ...(patch as object) }),
        input.examples === undefined ? current.examples : parseExamples(input.examples),
        { recipe_json: seen.recipe_json, examples_json: seen.examples_json },
      );
      if (row !== "changed") return row ? entryOf(row) : notFound();
    }
    bad("The entry keeps changing; try again");
  }

  async remove(id: unknown) {
    if (
      typeof id !== "string" ||
      !PROMPT_ID_RE.test(id) ||
      !(await this.library.removePrompt(id))
    ) {
      notFound();
    }
    return { deleted: true, id: id as string };
  }

  /** The prompt for one target with its `{variables}` filled in. */
  async render(id: unknown, target?: unknown, variables?: unknown) {
    const { recipe } = await this.get(id);
    const given = (variables ?? {}) as Record<string, unknown>;
    if (typeof given !== "object" || Array.isArray(given)) bad("variables must be an object");
    const vars = Object.fromEntries(
      Object.entries(given).map(([name, value]) => [name, text(value, "variables", 4000) ?? ""]),
    );
    return {
      id: id as string,
      ...renderPrompt(recipe, { target: text(target, "target", 200), vars }),
    };
  }
}
