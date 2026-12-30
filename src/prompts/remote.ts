/**
 * Client of a multix server's prompt library (`/api/v1/prompts`).
 * Runtime-neutral: takes the server origin, the account API key and fetch.
 * A refusal keeps the server's own error code, the one REST and MCP answer with.
 */

import { HttpError, ProviderError } from "../core/errors.js";
import { type FetchLike, fetchJson } from "../core/fetch-json.js";
import { RemoteLibraryError } from "../media-library/remote-library.js";
import type { PromptEntry, PromptFilter, PromptRecipe } from "./types.js";

export interface RemotePromptPage {
  /** Most recently changed first. */
  prompts: PromptEntry[];
  /** How many match in all. */
  total: number;
  /** `offset` of the next page; null at the end. */
  next_offset: number | null;
}

/** Entries found by meaning, or by words when `fallback` says why. */
export interface RemotePromptSearch {
  query: string;
  by: "meaning" | "words";
  fallback: { reason: string; detail: string | null } | null;
  results: { entry: PromptEntry; score: number | null; words: boolean }[];
  compared: number;
  not_compared: number;
  cost_usd: number | null;
}

export class RemotePrompts {
  constructor(
    readonly url: string,
    private readonly apiKey: string,
    private readonly fetch?: FetchLike,
  ) {}

  private async call<T>(
    path: string,
    method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
    body?: unknown,
  ): Promise<T> {
    let answer: T | undefined;
    try {
      answer = await fetchJson<T>({
        url: `${this.url}/api/v1/prompts${path}`,
        method,
        headers: { authorization: `Bearer ${this.apiKey}` },
        body,
        timeoutMs: 60_000,
        // A page of 100 recipes at the server's size cap.
        maxBytes: 16 * 1024 * 1024,
        errorBodyMax: 16 * 1024,
        fetch: this.fetch,
      });
    } catch (error) {
      throw refusal(error, this.url);
    }
    if (!answer || typeof answer !== "object") {
      throw new ProviderError(`Unexpected response from ${this.url}/api/v1/prompts`, "multix");
    }
    return answer;
  }

  /** Needs the library:read scope. `limit` is at most 100. */
  list(filter: PromptFilter = {}): Promise<RemotePromptPage> {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(filter)) {
      if (value !== undefined && value !== "") query.set(name, String(value));
    }
    return this.call(query.size ? `?${query}` : "");
  }

  /**
   * Needs the library:ai and library:read scopes: the server sends the text to the AI provider the
   * owner turned on for search by meaning. `limit` is at most 50.
   */
  searchByMeaning(filter: Omit<PromptFilter, "offset">): Promise<RemotePromptSearch> {
    return this.call("/search", "POST", filter);
  }

  /** By full id. */
  get(id: string): Promise<PromptEntry> {
    return this.call(path(id));
  }

  /** The writes need the library:write scope. */
  save(recipe: PromptRecipe, examples: string[] = []): Promise<PromptEntry> {
    return this.call("", "POST", { recipe, examples });
  }

  /**
   * Save what a finished `prompt extract` job on the server printed (also
   * needs the jobs scope). Saving the same job again returns the same entry.
   */
  saveJob(jobId: string, examples: string[] = []): Promise<PromptEntry> {
    return this.call("", "POST", { job_id: jobId, examples });
  }

  /** Top-level fields of `recipe` replace the stored ones; `examples` replaces the list. */
  update(
    id: string,
    change: { recipe?: Partial<PromptRecipe>; examples?: string[] },
  ): Promise<PromptEntry> {
    return this.call(path(id), "PATCH", change);
  }

  remove(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.call(path(id), "DELETE");
  }
}

const path = (id: string) => `/${encodeURIComponent(id)}`;

function refusal(error: unknown, url: string): unknown {
  if (!(error instanceof HttpError) || error.status === 0) return error;
  if (error.status === 401) {
    return new RemoteLibraryError(
      "unauthorized",
      `${url} rejected MULTIX_API_KEY (invalid API key). Check it in the API keys card at ${url}/dashboard.`,
      error,
    );
  }
  try {
    const { code, message } = (JSON.parse(error.snippet) as { error: Record<string, unknown> })
      .error;
    if (typeof code === "string" && typeof message === "string") {
      return new RemoteLibraryError(code, message, error);
    }
  } catch {
    // Not an answer of the server (a proxy page, a cut-off body).
  }
  return error;
}
