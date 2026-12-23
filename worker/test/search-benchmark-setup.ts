/** The labelled English and Vietnamese set of fixtures/search-benchmark.json, in a library with files that must stay hidden. */

import { readFileSync } from "node:fs";
import type { SearchAnswer } from "../src/library/ai-search.js";
import type { AiSettings } from "../src/library/ai-types.js";
import { aiSetup } from "./ai-setup.js";

interface BenchmarkFile {
  key: string;
  name: string;
  kind: "image" | "video" | "audio";
  tags: string[];
  description: string;
  prompt?: string;
  /** `trashed` and `excluded` belong to the searching account, `other` does not. */
  state?: "trashed" | "excluded" | "other";
}
export interface BenchmarkQuery {
  q: string;
  /** Words of the file, other words of the same language, or the other language. */
  type: "keyword" | "paraphrase" | "cross";
  relevant: string[];
}

const { files, queries } = JSON.parse(
  readFileSync(new URL("./fixtures/search-benchmark.json", import.meta.url), "utf8"),
) as { files: BenchmarkFile[]; queries: BenchmarkQuery[] };

const MIME = { image: "image/png", video: "video/mp4", audio: "audio/mpeg" };
const NEIGHBOUR = "gh-2";

/** Prepares every file while nothing is hidden yet, then trashes and leaves out what has to be. */
export async function searchBenchmark(
  settings: Partial<AiSettings>,
  prepare: (setup: Awaited<ReturnType<typeof aiSetup>>) => void,
) {
  const setup = await aiSetup();
  prepare(setup);
  const { core, binding, clock } = setup;
  const other = setup.coreOf(NEIGHBOUR);
  other.index.saveBinding(binding);
  const allowed: AiSettings = {
    ...core.api.aiSettings(),
    enabled: true,
    semanticSearch: true,
    content: ["details", "prompt"],
    monthlyBudgetUsd: 0.02,
    batchSize: 300,
    ...settings,
  };
  const keyOf = new Map<string, string>();
  for (const [i, file] of files.entries()) {
    const { index, api } = file.state === "other" ? other : core;
    const runId = file.prompt ? `run-${i}` : undefined;
    if (file.prompt) {
      const options = { prompt: file.prompt };
      const request = { args: [], options, applied: {}, redacted: [], cli: null };
      api.recordRun({ id: `run-${i}`, command: "gemini image", request, inputs: [] });
    }
    const { assetId } = index.record({
      bindingId: binding.id,
      key: `multix/b/${i}/${file.name}`,
      name: file.name,
      source: "uploaded",
      bytes: 1,
      mime: MIME[file.kind],
      storedAt: clock.now() - i,
      runId,
    });
    keyOf.set(assetId, file.key);
    const description = file.description || undefined;
    api.editAssets([assetId], { tags: file.tags, description });
  }
  for (const [name, { api }] of [
    ["gh-1", core],
    [NEIGHBOUR, other],
  ] as const) {
    api.saveAiSettings(allowed);
    api.startAi({ work: "embed", again: false, maxUsd: 0.01, source: "rest" });
    await setup.settleFor(name);
  }
  const prepared = core.api.aiCoverage();

  const hide = (state: BenchmarkFile["state"]) =>
    [...keyOf].filter(([, key]) => files.find((f) => f.key === key)?.state === state);
  core.api.trashAssets(
    hide("trashed").map(([id]) => id),
    false,
  );
  const project = core.api.createProject("Client");
  if ("problem" in project) throw new Error(project.problem);
  core.api.editAssets(
    hide("excluded").map(([id]) => id),
    { projectId: project.project.id },
  );
  core.api.saveAiSettings({ ...allowed, excludedProjects: [project.project.id] });

  const words = (q: string) =>
    core.api.list({ query: q }, null, 5)?.assets.map((asset) => keyOf.get(asset.id) as string) ??
    [];
  const search = async (q: string) =>
    (await core.api.searchFiles({
      query: q,
      filter: {},
      limit: 5,
      source: "rest",
    })) as SearchAnswer;
  const keys = ({ hits }: SearchAnswer) => hits.map(({ asset }) => keyOf.get(asset.id) as string);
  return { ...setup, other, files, queries, keyOf, words, search, keys, prepared };
}

/** Shares over a list of queries, each from 0 to 1. */
export function quality(found: { query: BenchmarkQuery; top: string[] }[]) {
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / (values.length || 1);
  return {
    queries: found.length,
    /** Of the files that belong to a search, how many are among the first five. */
    recall: mean(
      found.map(({ query, top }) => {
        const hits = query.relevant.filter((key) => top.includes(key)).length;
        return hits / query.relevant.length;
      }),
    ),
    /** One divided by the place of the first file that belongs there. */
    reciprocalRank: mean(
      found.map(({ query, top }) => {
        const place = top.findIndex((key) => query.relevant.includes(key));
        return place < 0 ? 0 : 1 / (place + 1);
      }),
    ),
  };
}
