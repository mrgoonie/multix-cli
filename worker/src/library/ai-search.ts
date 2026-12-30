/**
 * Finding files by meaning, and files that are like another one. A search by
 * words is always the base: it is what is answered when the owner did not
 * allow more, no file is prepared, a budget is used up or the provider does
 * not answer, and the answer says so.
 *
 * Only the text of a new search leaves, held in the ledger like any other
 * request. Looking for similar files sends nothing.
 */

import type { PromptFilter } from "../../../src/prompts/types.js";
import { A_SEARCH } from "./ai-charges.js";
import { askToEmbed } from "./ai-provider.js";
import { type AiHost, monthlyLimit, runPrice, settlement } from "./ai-runner.js";
import type { AiStore } from "./ai-store.js";
import {
  AI_PROVIDERS,
  type AiSettings,
  type AiStartRequest,
  LIBRARY_SEARCH_COMMAND,
  settingsFor,
} from "./ai-types.js";
import { type AssetRow, SELECT_ASSET, toAsset } from "./asset-row.js";
import { type EmbeddingStore, identityFor } from "./embedding-store.js";
import {
  dimensionsOf,
  embeddingPrice,
  packVector,
  searchPrompt,
  searchText,
  unpackVector,
} from "./embedding.js";
import type { LibraryIndex } from "./library-index.js";
import type { Asset, AssetFilter } from "./library-types.js";
import type { PromptRow, PromptStore } from "./prompt-store.js";

/** People wait for it; words answer when it takes longer. */
const TIMEOUT_MS = 8_000;
/** Files with every word of a search that are put first, the newest of them. */
const MAX_BY_WORDS = 50;
/** Copies of one content that are named. */
const MAX_COPIES = 20;

/** Why a search was answered by words alone. */
export const SEARCH_FALLBACKS = [
  "off",
  "not_prepared",
  "no_ledger",
  "no_key",
  "key_refused",
  "account_blocked",
  "price_unknown",
  "budget",
  "rate_limited",
  "unreachable",
] as const;
export type SearchFallback = (typeof SEARCH_FALLBACKS)[number];

export interface SearchRequest {
  query: string;
  filter: AssetFilter;
  limit: number;
  source: AiStartRequest["source"];
}

export interface SearchHit {
  asset: Asset;
  /** How close it is in meaning, up to 1; null when that was not compared. */
  score: number | null;
  /** Every word of the search is in what is known about it. */
  words: boolean;
}

export interface SearchAnswer {
  by: "meaning" | "words";
  fallback: SearchFallback | null;
  detail: string | null;
  hits: SearchHit[];
  compared: number;
  /** Files that match the filters but are not prepared, or beyond the most that are compared. */
  notCompared: number;
  /** What this search cost, whoever answered it; null when that is not known. */
  costUsd: number | null;
}

export interface PromptSearchRequest {
  query: string;
  /** Without `q`, `limit` and `offset`. */
  filter: PromptFilter;
  limit: number;
  source: AiStartRequest["source"];
}

export interface PromptSearchAnswer extends Omit<SearchAnswer, "hits"> {
  hits: { row: PromptRow; score: number | null; words: boolean }[];
}

export interface SimilarFiles {
  /** Null when it is prepared; otherwise why nothing can be compared. */
  problem: "off" | "not_prepared" | null;
  similar: { asset: Asset; score: number }[];
  /** Files with the very same content. */
  copies: Asset[];
}

type Meaning =
  | { vector: Float32Array; identity: string; costUsd: number | null }
  | {
      fallback: SearchFallback;
      detail?: string;
      /** Null when a request left and nobody knows what became of it. */
      costUsd: number | null;
    };

/** Words answer, and nothing was charged. */
const free = (fallback: SearchFallback, detail?: string): Meaning => ({
  fallback,
  ...(detail === undefined ? {} : { detail }),
  costUsd: 0,
});

export interface AiSearchDeps {
  index: LibraryIndex;
  store: AiStore;
  embeddings: EmbeddingStore;
  host: AiHost;
  /** What finds the files of a filter; null when its collection does not exist. */
  filtersOf(filter: AssetFilter): AssetFilter[] | null;
  prompts: PromptStore;
}

/** The answer by words, and why meaning was not compared. */
function byWordsAlone<T>(meaning: Meaning, identity: string | null, hits: T[]) {
  // The settings may have changed while the answer was on its way.
  const changed: SearchFallback = identity ? "not_prepared" : "off";
  return {
    by: "words" as const,
    fallback: "fallback" in meaning ? meaning.fallback : changed,
    detail: "fallback" in meaning ? (meaning.detail ?? null) : null,
    hits,
    compared: 0,
    notCompared: 0,
    costUsd: meaning.costUsd,
  };
}

export class AiSearch {
  /** The same search asked twice at once is paid once. */
  private readonly asking = new Map<string, Promise<Meaning>>();

  constructor(private readonly deps: AiSearchDeps) {}

  /** Null when the collection to search does not exist. */
  async search({ query, filter, limit, source }: SearchRequest): Promise<SearchAnswer | null> {
    const { index, embeddings, store } = this.deps;
    const filters = this.deps.filtersOf(filter);
    if (!filters) return null;
    const prepared = (identity: string) => embeddings.count(identity, filters);
    const meaning = await this.meaningOf(query, prepared, source);
    const byWords = index.list([...filters, { query }], null, MAX_BY_WORDS).assets;
    const identity = identityFor(store.settings());
    if ("fallback" in meaning || meaning.identity !== identity) {
      const hits = byWords.slice(0, limit).map((asset) => ({ asset, score: null, words: true }));
      return byWordsAlone(meaning, identity, hits);
    }
    // Files with every word of the search come first: a name or a number says more than closeness.
    const wanted = new Set(byWords.map(({ id }) => id));
    const found = embeddings.closest(meaning.vector, identity, filters, limit, wanted);
    const { best, apart, compared } = found;
    const scores = new Map(apart.map(({ id, score }) => [id, score]));
    const first = byWords
      .map((asset): SearchHit => ({ asset, score: scores.get(asset.id) ?? null, words: true }))
      .sort((x, y) => (y.score ?? -1) - (x.score ?? -1));
    const rest = best.flatMap(({ id, score }): SearchHit[] => {
      const asset = index.get(id);
      return asset ? [{ asset, score, words: false }] : [];
    });
    const matching = index.countAll(filters);
    return {
      by: "meaning",
      fallback: null,
      detail: null,
      hits: [...first, ...rest].slice(0, limit),
      compared,
      notCompared: Math.max(0, matching - compared),
      costUsd: meaning.costUsd,
    };
  }

  /** The same over the prompt library: the same settings, budget and kept searches. */
  async searchPrompts(request: PromptSearchRequest): Promise<PromptSearchAnswer> {
    const { query, filter, limit, source } = request;
    const { embeddings, store, prompts } = this.deps;
    const prepared = (identity: string) => embeddings.countPrompts(identity, filter);
    const meaning = await this.meaningOf(query, prepared, source);
    const byWords = prompts.search({ ...filter, q: query, limit: MAX_BY_WORDS, offset: 0 }).rows;
    const identity = identityFor(store.settings());
    if ("fallback" in meaning || meaning.identity !== identity) {
      const hits = byWords.slice(0, limit).map((row) => ({ row, score: null, words: true }));
      return byWordsAlone(meaning, identity, hits);
    }
    const wanted = new Set(byWords.map(({ id }) => id));
    const found = embeddings.closestPrompts(meaning.vector, identity, filter, limit, wanted);
    const scores = new Map(found.apart.map(({ id, score }) => [id, score]));
    const first = byWords
      .map((row) => ({ row, score: scores.get(row.id) ?? null, words: true }))
      .sort((x, y) => (y.score ?? -1) - (x.score ?? -1));
    const rest = found.best.flatMap(({ id, score }) => {
      const row = prompts.get(id);
      return row ? [{ row, score, words: false }] : [];
    });
    const matching = prompts.search({ ...filter, limit: 1, offset: 0 }).total;
    return {
      by: "meaning",
      fallback: null,
      detail: null,
      hits: [...first, ...rest].slice(0, limit),
      compared: found.compared,
      notCompared: Math.max(0, matching - found.compared),
      costUsd: meaning.costUsd,
    };
  }

  /** The numbers of a search, from an earlier one or from the provider. */
  private async meaningOf(
    query: string,
    /** How many could be compared under this identity. */
    prepared: (identity: string) => number,
    source: AiStartRequest["source"],
  ): Promise<Meaning> {
    const { store, embeddings } = this.deps;
    const settings = store.settings();
    const identity = identityFor(settings);
    if (!identity) return free("off");
    embeddings.prune(settings);
    // Without anything to compare with it is not worth a request.
    if (prepared(identity) === 0) return free("not_prepared");
    const text = searchText(query);
    const known = embeddings.search(text, identity);
    if (known) return { vector: known, identity, costUsd: 0 };
    const key = `${identity}\n${text}`;
    const asked = this.asking.get(key);
    // Its cost is part of the answer to whoever asked first.
    if (asked) return { ...(await asked), costUsd: 0 };
    const asking = this.ask(text, settings, identity, source).finally(() =>
      this.asking.delete(key),
    );
    this.asking.set(key, asking);
    return asking;
  }

  private async ask(
    text: string,
    settings: AiSettings,
    identity: string,
    source: AiStartRequest["source"],
  ): Promise<Meaning> {
    const { store, host, index, embeddings } = this.deps;
    const { charges } = store;
    const { provider, model } = settingsFor(settings, "embed");
    const sent = searchPrompt(text, provider);
    const price = embeddingPrice(provider, model, sent, new Date(index.now()));
    if (!price.ok) return free("price_unknown", price.detail);
    const ledger = host.ledger();
    if (!ledger) return free("no_ledger");
    const runId = `ai-${crypto.randomUUID()}`;
    charges.inFlight.add(runId);
    let costUsd: number | null = 0;
    try {
      const access = await host.key(AI_PROVIDERS[provider].key);
      if (access === "blocked") return free("account_blocked");
      if (!access.key) return free("no_key");
      const run = {
        runId,
        command: LIBRARY_SEARCH_COMMAND,
        provider,
        model,
        startedAt: index.now(),
      };
      const held = runPrice({ price });
      charges.open(runId, A_SEARCH, "search");
      const begun = await ledger.begin({
        jobId: runId,
        source,
        command: run.command,
        provider,
        modelRequested: model,
        price: held as NonNullable<typeof held>,
        startedAt: run.startedAt,
        limits: [monthlyLimit(settings, run.startedAt)],
      });
      if (!begun.ok) {
        charges.drop(runId);
        const unknown = begun.reason === "unknown_price";
        return free(unknown ? "price_unknown" : "budget", begun.message);
      }
      // Waiting for the ledger took time: the owner may have turned it off or changed the model.
      if (identityFor(store.settings()) !== identity) return free("off");
      charges.set(runId, "sent", settlement(run, null, index.now(), held));
      costUsd = null;
      const outcome = await askToEmbed({
        provider,
        model,
        text: sent,
        dimensions: dimensionsOf(provider, model) as number,
        apiKey: access.key,
        fetch: host.fetch,
        timeoutMs: TIMEOUT_MS,
      });
      if (outcome.ok) costUsd = outcome.costUsd;
      else if (outcome.why !== "uncertain") costUsd = 0;
      charges.set(runId, "settling", settlement(run, outcome, index.now(), held));
      if (outcome.ok) {
        const vector = packVector(outcome.value);
        if (identityFor(store.settings()) === identity) {
          embeddings.saveSearch(text, identity, vector);
        }
        return { vector: unpackVector(vector), identity, costUsd };
      }
      if (outcome.why === "rate_limited") return free("rate_limited");
      if (outcome.why === "key_refused") return free("key_refused");
      return { fallback: "unreachable", costUsd };
    } catch {
      return { fallback: "unreachable", costUsd };
    } finally {
      charges.inFlight.delete(runId);
    }
  }

  /** Files that are like this one, apart from those with the same content; null without such a file. */
  similar(id: string, limit: number): SimilarFiles | null {
    const { index, embeddings, store } = this.deps;
    const asset = index.get(id);
    if (!asset) return null;
    const copies = this.copiesOf(asset);
    const settings = store.settings();
    const identity = identityFor(settings);
    if (!identity) return { problem: "off", similar: [], copies };
    embeddings.prune(settings);
    const vector = embeddings.of(id, identity);
    if (!vector) return { problem: "not_prepared", similar: [], copies };
    const same = new Set([id, ...copies.map((copy) => copy.id)]);
    const { best } = embeddings.closest(vector, identity, [{}], limit, same);
    const similar = best.flatMap((found) => {
      const file = index.get(found.id);
      const isCopy = file?.sha256 && file.sha256 === asset.sha256;
      return file && !isCopy ? [{ asset: file, score: found.score }] : [];
    });
    return { problem: null, similar, copies };
  }

  private copiesOf({ id, sha256, bytes }: Asset): Asset[] {
    if (sha256 === null) return [];
    return this.deps.index.sql
      .exec<AssetRow>(
        `${SELECT_ASSET} WHERE a.trashed_at IS NULL AND v.sha256 = ? AND v.bytes = ? AND a.id != ?
         ORDER BY a.created_at, a.id LIMIT ?`,
        sha256,
        bytes,
        id,
        MAX_COPIES,
      )
      .map(toAsset);
  }
}
