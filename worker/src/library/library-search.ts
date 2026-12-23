/**
 * Finding files by what they are about, and files like another one, as clients
 * use it. Words alone are the answer whenever a search by meaning is not
 * possible (ai-search.ts), and the answer says why.
 */

import type { AccountLibraryStub } from "./account-library.js";
import type { SearchHit } from "./ai-search.js";
import type { AiStartRequest } from "./ai-types.js";
import { MAX_SEARCH_CHARS } from "./embedding.js";
import { bad, isEmpty, text, wholeNumber } from "./input-checks.js";
import { LibraryError } from "./library-errors.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import type { Asset } from "./library-types.js";
import { assetView } from "./library-views.js";
import { FILTER_FIELDS, type FilterInput, parseFilter } from "./organise-input.js";

export const MAX_SEARCH_RESULTS = 50;
export const DEFAULT_SEARCH_RESULTS = 10;
export const SEARCH_FIELDS = ["limit", ...FILTER_FIELDS] as const;

export interface SearchInput extends FilterInput {
  limit?: unknown;
}

const round = (score: number | null) => (score === null ? null : Math.round(score * 1e4) / 1e4);
const limitOf = (value: unknown): number =>
  isEmpty(value) ? DEFAULT_SEARCH_RESULTS : wholeNumber(value, "limit", 1, MAX_SEARCH_RESULTS);

export class LibrarySearch {
  constructor(
    private readonly index: AccountLibraryStub,
    private readonly storage: () => Promise<ConnectedStorage | null>,
    private readonly find: (id: unknown) => Promise<Asset>,
  ) {}

  async files(input: SearchInput, source: AiStartRequest["source"]) {
    for (const name of Object.keys(input)) {
      if (!(SEARCH_FIELDS as readonly string[]).includes(name)) {
        bad(`Unknown field "${name}". Use: ${SEARCH_FIELDS.join(", ")}`);
      }
    }
    const query = text(input.q, "q", MAX_SEARCH_CHARS);
    if (!query?.trim()) bad("q is needed: what you are looking for, in your own words");
    const { q: _query, limit, ...filters } = input;
    const filter = parseFilter(filters);
    const request = { query: query as string, filter, limit: limitOf(limit), source };
    const [answer, storage] = await Promise.all([this.index.searchFiles(request), this.storage()]);
    if (!answer) throw new LibraryError("collection_not_found", "Collection not found");
    return {
      query,
      /** `words`: as the file list searches, because of `fallback`. */
      by: answer.by,
      fallback: answer.fallback && { reason: answer.fallback, detail: answer.detail },
      results: answer.hits.map(({ asset, score, words }: SearchHit) => ({
        asset: assetView(asset, storage),
        /** How close it is in meaning, up to 1; null: not compared. */
        score: round(score),
        /** Every word of the search is in what is known about the file. */
        words,
      })),
      compared: answer.compared,
      /** Files that could not be compared, so a search by meaning does not find them. */
      not_compared: answer.notCompared,
      /** Also when words answered. null: not known, because no answer came or it did not say. */
      cost_usd: answer.costUsd,
    };
  }

  /** Sends nothing: it compares what is prepared already. */
  async similar(id: unknown, input: { limit?: unknown } = {}) {
    const limit = limitOf(input.limit);
    const asset = await this.find(id);
    const [found, storage] = await Promise.all([
      this.index.similarFiles(asset.id, limit),
      this.storage(),
    ]);
    if (!found) throw new LibraryError("not_found", "File not found");
    return {
      id: asset.id,
      /** Why nothing could be compared: `off` or `not_prepared`. */
      problem: found.problem,
      similar: found.similar.map(({ asset: file, score }) => ({
        asset: assetView(file, storage),
        score: round(score),
      })),
      /** Files with the very same content, which is certain; `similar` is a guess. */
      copies: found.copies.map((copy) => assetView(copy, storage)),
    };
  }
}

export type SearchView = Awaited<ReturnType<LibrarySearch["files"]>>;
export type SimilarView = Awaited<ReturnType<LibrarySearch["similar"]>>;
