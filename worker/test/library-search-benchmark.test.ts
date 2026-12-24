/**
 * Compares a search by meaning with one by words on a labelled set, with a
 * real provider. It costs well below a cent, so it only runs when asked:
 *
 *   MULTIX_SEARCH_BENCHMARK=gemini-embedding-2 GEMINI_API_KEY=… \
 *     npx vitest run test/library-search-benchmark.test.ts
 */

import { expect, it } from "vitest";
import { type BenchmarkQuery, quality, searchBenchmark } from "./search-benchmark-setup.js";

const model = process.env.MULTIX_SEARCH_BENCHMARK;
const p95 = (ms: number[]) =>
  [...ms].sort((a, b) => a - b)[Math.ceil(ms.length * 0.95) - 1] as number;

it.skipIf(!model)(
  "finds more by meaning than by words, and nothing that is hidden",
  async () => {
    const b = await searchBenchmark({ embeddingModel: model as string }, ({ state }) => {
      state.keys = {
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      };
      state.respond = ({ url, body, headers }) =>
        fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    });
    const rows: { query: BenchmarkQuery; words: string[]; meaning: string[]; ms: number[] }[] = [];
    for (const query of b.queries) {
      const start = performance.now();
      const words = b.words(query.q);
      const between = performance.now();
      const answer = await b.search(query.q);
      const end = performance.now();
      expect(answer).toMatchObject({ by: "meaning", fallback: null });
      rows.push({ query, words, meaning: b.keys(answer), ms: [between - start, end - between] });
    }
    const of = (type?: string) => rows.filter(({ query }) => !type || query.type === type);
    const table = (["keyword", "paraphrase", "cross", undefined] as const).map((type) => {
      const some = of(type);
      const words = quality(some.map(({ query, words }) => ({ query, top: words })));
      const meaning = quality(some.map(({ query, meaning }) => ({ query, top: meaning })));
      return { type: type ?? "all", words, meaning };
    });
    // The ledger hears of a request after its answer was used.
    await b.settle();
    const cost = (command: string) =>
      b
        .runs()
        .filter((run) => run.command === command)
        .reduce((sum, run) => sum + (run.estimated_cost_usd ?? Number.NaN), 0);
    const report = {
      model,
      files: b.prepared,
      table,
      p95_ms: {
        words: p95(rows.map((r) => r.ms[0] as number)),
        meaning: p95(rows.map((r) => r.ms[1] as number)),
      },
      usd: { prepare: cost("library-ai embed"), searches: cost("library-ai search") },
      missed: rows
        .filter(({ query, meaning }) => !query.relevant.every((key) => meaning.includes(key)))
        .map(({ query, meaning }) => ({ q: query.q, wanted: query.relevant, got: meaning })),
    };
    console.log(JSON.stringify(report, null, 1));
    const seen = rows.flatMap(({ words, meaning }) => [...words, ...meaning]);
    expect(seen.filter((key) => key === undefined || key.startsWith("x-"))).toEqual([]);
    const all = table.at(-1);
    expect(all?.meaning.recall).toBeGreaterThan(all?.words.recall as number);
    expect(report.usd.prepare + report.usd.searches).toBeLessThan(0.02);
  },
  300_000,
);
