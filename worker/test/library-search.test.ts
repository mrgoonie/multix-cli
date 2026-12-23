/** Search by meaning and similar files: what is sent and kept, who can find what, and searching by words instead. */

import { describe, expect, it } from "vitest";
import type { AiSettings } from "../src/library/ai-types.js";
import { LibrarySearch } from "../src/library/library-search.js";
import { SNAPSHOT_TABLES } from "../src/library/snapshot-tables.js";
import { OWNER, aiSetup } from "./ai-setup.js";
import { embedded, sentText } from "./embedding-answers.js";
import { SETTINGS } from "./library-helpers.js";
import { quality, searchBenchmark } from "./search-benchmark-setup.js";

const EMBED = { work: "embed", max_usd: 0.1 };
const code = (of: string) => expect.objectContaining({ code: of });

async function searchSetup(settings: Partial<AiSettings> = { semanticSearch: true }) {
  const w = await aiSetup();
  w.state.respond = embedded;
  const search = new LibrarySearch(
    w.namespace.getByName(OWNER),
    async () => ({ id: w.binding.id, binding: w.binding, settings: SETTINGS }) as never,
    async (id) => {
      const asset = w.core.index.get(String(id));
      if (!asset) throw new Error("no such file");
      return asset;
    },
  );
  if (settings.semanticSearch) w.allow({ content: ["details"], ...settings });
  const find = (q: string, more: object = {}) => search.files({ q, ...more }, "rest");
  const names = async (q: string, more?: object) =>
    (await find(q, more)).results.map(({ asset }) => asset.name);
  const prepare = async () => {
    const job = await w.ai.start(EMBED, "rest");
    await w.settle();
    return w.ai.job(job.id);
  };
  const vectors = () =>
    w.core.index.sql.exec<{ asset_id: string; identity: string }>(
      "SELECT asset_id, identity FROM asset_embeddings ORDER BY asset_id",
    );
  const searches = () =>
    w.sent.filter((request) => sentText(request).startsWith("task: search result"));
  return { ...w, search, find, names, prepare, vectors, searches };
}

describe("off by default", () => {
  it("sends nothing and finds words, also when only descriptions are allowed", async () => {
    const w = await searchSetup({});
    const id = w.add("fox.png");
    for (const turnOn of [() => {}, () => w.allow()]) {
      turnOn();
      expect(await w.find("fox")).toMatchObject({
        by: "words",
        fallback: { reason: "off" },
        results: [{ asset: { id }, score: null, words: true }],
        cost_usd: 0,
      });
      expect(await w.names("wild animal")).toEqual([]);
      expect(await w.search.similar(id)).toMatchObject({ problem: "off", similar: [] });
    }
    expect(await w.ai.preview({ work: "embed" })).toMatchObject({ blocked_by: ["search_off"] });
    await expect(w.ai.start(EMBED, "rest")).rejects.toEqual(code("ai_search_off"));
    await w.settle();
    expect(w.sent).toEqual([]);
    expect(w.runs()).toEqual([]);
  });

  it("sends nothing for a search while no file is prepared", async () => {
    const w = await searchSetup();
    w.add("fox.png");
    expect(await w.find("fox")).toMatchObject({
      by: "words",
      fallback: { reason: "not_prepared" },
    });
    expect(w.sent).toEqual([]);
  });
});

describe("finding files", () => {
  it("finds by meaning in both languages, and puts files with every word first", async () => {
    const w = await searchSetup();
    const [fox, beach, menu] = ["fox.png", "beach.png", "wild-animal-02.png"].map((name) =>
      w.add(name),
    ) as [string, string, string];
    w.core.api.editAssets([menu], { description: "A page of a book" });
    const preview = await w.ai.preview({ work: "embed" });
    expect(preview).toMatchObject({
      files: 3,
      images: 0,
      can_start: true,
      sample: { image: false },
    });
    expect(w.sent).toEqual([]);
    expect(await w.prepare()).toMatchObject({ state: "done", work: "embed", counts: { done: 3 } });
    expect(w.sent.map(sentText)).toContain(preview.sample?.text);
    expect((await w.ai.status()).search).toMatchObject({ enabled: true, prepared: 3, files: 3 });

    expect((await w.find("thú hoang")).results[0]).toMatchObject({
      asset: { id: fox },
      words: false,
    });
    expect(await w.find("bãi cát", { limit: 1 })).toMatchObject({
      by: "meaning",
      fallback: null,
      results: [{ asset: { id: beach } }],
      compared: 3,
      not_compared: 0,
    });
    // Its name has the words, so it stands before the closer picture of a fox.
    const both = await w.find("wild animal");
    expect(both.results.map(({ asset, words }) => [asset.id, words])).toEqual([
      [menu, true],
      [fox, false],
      [beach, false],
    ]);
    expect(await w.names("wild animal", { kind: "video" })).toEqual([]);
    const later = w.add("snow.png");
    expect(await w.find("tuyết")).toMatchObject({ compared: 3, not_compared: 1 });
    expect((await w.find("snow")).results[0]).toMatchObject({
      asset: { id: later },
      score: null,
      words: true,
    });
  });

  it("pays once for the same search, also when it is asked twice at once", async () => {
    const w = await searchSetup();
    w.add("fox.png");
    await w.prepare();
    const [one, two] = await Promise.all([w.find("wild animal"), w.find("wild animal")]);
    expect(one.results).toEqual(two.results);
    expect([one.cost_usd, two.cost_usd].sort()).toEqual([0, expect.any(Number)]);
    expect(await w.find("wild animal")).toMatchObject({ by: "meaning", cost_usd: 0 });
    await w.settle();
    expect(w.searches()).toHaveLength(1);
    const paid = w.runs().filter((run) => run.command === "library-ai search");
    expect(paid).toMatchObject([{ status: "succeeded", source: "rest" }]);
    expect(paid[0]?.estimated_cost_usd).toBeGreaterThan(0);
    expect(w.held()).toEqual([]);
    // The library keeps neither the words of a search nor what was sent for it.
    const kept = w.core.index.sql.exec("SELECT * FROM search_embeddings");
    expect(JSON.stringify(kept)).not.toContain("wild");
  });

  it("refuses what is not a search", async () => {
    const w = await searchSetup();
    await expect(w.find(" ")).rejects.toEqual(code("bad_request"));
    await expect(w.find("x".repeat(501))).rejects.toEqual(code("bad_request"));
    await expect(w.find("fox", { limit: 51 })).rejects.toEqual(code("bad_request"));
    await expect(w.find("fox", { colour: "red" })).rejects.toEqual(code("bad_request"));
    await expect(w.find("fox", { collection_id: `col_${"0".repeat(32)}` })).rejects.toEqual(
      code("collection_not_found"),
    );
    expect(w.sent).toEqual([]);
  });
});

describe("searching by words instead", () => {
  it("says why, and still answers", async () => {
    const w = await searchSetup();
    w.add("fox.png");
    await w.prepare();
    const sent = w.sent.length;
    let n = 0;
    const reason = async (change: () => void, back: () => void) => {
      change();
      const answer = await w.find("fox", { kind: "image", limit: 1 + (n++ % 9) });
      back();
      expect(answer.results).toMatchObject([{ asset: { name: "fox.png" }, words: true }]);
      expect(answer.by).toBe("words");
      return answer.fallback?.reason;
    };
    const { state } = w;
    const key = state.keys.GEMINI_API_KEY;
    expect(
      await reason(
        () => {
          state.keys.GEMINI_API_KEY = undefined;
        },
        () => {
          state.keys.GEMINI_API_KEY = key;
        },
      ),
    ).toBe("no_key");
    expect(
      await reason(
        () => {
          state.blocked = true;
        },
        () => {
          state.blocked = false;
        },
      ),
    ).toBe("account_blocked");
    expect(
      await reason(
        () => {
          state.ledger = false;
        },
        () => {
          state.ledger = true;
        },
      ),
    ).toBe("no_ledger");
    expect(
      await reason(
        () => w.allow({ semanticSearch: true, content: ["details"], monthlyBudgetUsd: 1e-9 }),
        () => w.allow({ semanticSearch: true, content: ["details"], monthlyBudgetUsd: 1 }),
      ),
    ).toBe("budget");
    expect(w.sent).toHaveLength(sent);

    const answers = (status: number) => () => {
      state.respond = async () => Response.json({ error: { message: "no" } }, { status });
    };
    const well = () => {
      state.respond = embedded;
    };
    expect(await reason(answers(429), well)).toBe("rate_limited");
    expect(await reason(answers(401), well)).toBe("key_refused");
    expect(await reason(answers(500), well)).toBe("unreachable");
    expect((await w.find("fox")).by).toBe("meaning");
  });

  it("does not search by meaning at a price nobody knows any more", async () => {
    const w = await searchSetup();
    w.add("fox.png");
    await w.prepare();
    const sent = w.sent.length;
    w.clock.advance(400 * 86_400_000);
    expect(await w.find("fox")).toMatchObject({
      fallback: { reason: "price_unknown", detail: expect.any(String) },
    });
    expect(w.sent).toHaveLength(sent);
  });

  it.each([429, 401, 400])("costs nothing when the provider refuses with %i", async (status) => {
    const w = await searchSetup();
    w.add("fox.png");
    await w.prepare();
    w.state.respond = async () => new Response("no", { status });
    expect(await w.find("fox")).toMatchObject({ by: "words", cost_usd: 0 });
  });

  it("tells what an answer without a direction cost", async () => {
    const w = await searchSetup();
    w.add("fox.png");
    await w.prepare();
    w.state.respond = async () => Response.json({ usageMetadata: { promptTokenCount: 20 } });
    const { by, cost_usd: cost } = await w.find("fox");
    await w.settle();
    expect(by).toBe("words");
    expect(cost).toBeGreaterThan(0);
    expect(w.runs().at(-1)?.estimated_cost_usd).toBe(cost);
  });

  it.each([
    ["AI is turned off", { enabled: false }, "off"],
    ["the model is changed", { embedding_model: "text-embedding-3-small" }, "not_prepared"],
  ])("tells what a search cost when %s meanwhile", async (_name, change, reason) => {
    const w = await searchSetup();
    w.add("fox.png");
    await w.prepare();
    w.state.respond = async (request) => {
      await w.ai.updateSettings(change);
      return embedded(request);
    };
    const answer = await w.find("fox");
    expect(answer).toMatchObject({ by: "words", fallback: { reason } });
    expect(answer.cost_usd).toBeGreaterThan(0);
  });

  it("does not know the cost of an answer without token counts, and counts the most", async () => {
    const w = await searchSetup();
    w.add("fox.png");
    await w.prepare();
    w.state.respond = async (request) => {
      const { embedding } = (await (await embedded(request)).json()) as { embedding: unknown };
      return Response.json({ embedding });
    };
    const before = (await w.ai.status()).month.committed_usd as number;
    expect(await w.find("fox")).toMatchObject({ by: "meaning", cost_usd: null });
    const held = (await w.ai.status()).month.committed_usd as number;
    expect(held).toBeGreaterThan(before);
    await w.settle();
    expect((await w.ai.status()).month.committed_usd).toBeCloseTo(held, 6);
    expect(w.runs().at(-1)?.charge_state).toBe("charged");
    expect(w.held()).toEqual([]);
  });

  it("holds the cost of a search that got no answer", async () => {
    const w = await searchSetup();
    w.add("fox.png");
    await w.prepare();
    w.state.respond = async () => {
      throw new TypeError("connection lost");
    };
    expect(await w.find("fox")).toMatchObject({
      by: "words",
      fallback: { reason: "unreachable" },
      cost_usd: null,
    });
    await w.settle();
    expect(w.held()).toMatchObject([{ state: "uncertain" }]);
    expect((await w.ai.status()).month.committed_usd).toBeGreaterThan(0);
  });
});

describe("who and what can be found", () => {
  it("never finds files of the trash, of a project that is left out, or of another account", async () => {
    const w = await searchSetup();
    const [kept, trashed, left] = ["fox a.png", "fox b.png", "fox c.png"].map((name) =>
      w.add(name),
    ) as [string, string, string];
    const other = w.coreOf("gh-2");
    other.index.saveBinding(w.binding);
    const { assetId: theirs } = other.index.record({
      bindingId: w.binding.id,
      key: "multix/other/fox.png",
      name: "fox d.png",
      source: "uploaded",
      bytes: 1,
      storedAt: w.clock.now(),
    });
    other.api.saveAiSettings({ ...w.core.api.aiSettings() });
    other.api.startAi({ work: "embed", again: false, maxUsd: 0.1, source: "rest" });
    await w.settleFor("gh-2");
    await w.prepare();
    const seen = async () => {
      const found = (await w.find("wild animal")).results.map(({ asset }) => asset.id);
      const { similar } = await w.search.similar(kept);
      return { found: found.sort(), similar: similar.map(({ asset }) => asset.id).sort() };
    };
    expect(await seen()).toEqual({
      found: [kept, trashed, left].sort(),
      similar: [trashed, left].sort(),
    });
    expect(w.core.index.get(theirs)).toBeNull();

    w.core.api.trashAssets([trashed], false);
    const project = w.core.api.createProject("Client");
    if ("problem" in project) throw new Error(project.problem);
    w.core.api.editAssets([left], { projectId: project.project.id });
    w.allow({ semanticSearch: true, content: ["details"], excludedProjects: [project.project.id] });
    expect(await seen()).toEqual({ found: [kept], similar: [] });
    // Moving a file into that project is enough: what was prepared for it is deleted.
    expect(w.vectors().map((row) => row.asset_id)).not.toContain(left);
  });

  it.each([
    ["AI is turned off", { enabled: false }],
    ["the details are no longer allowed", { content: ["prompt"] }],
    ["the prompt is no longer allowed", { content: ["details"] }],
  ])("deletes what was prepared when %s", async (_name, change) => {
    const w = await searchSetup({ semanticSearch: true, content: ["details", "prompt"] });
    w.add("fox.png");
    await w.prepare();
    await w.find("fox");
    await w.ai.updateSettings({ monthly_budget_usd: 2, content: ["details", "prompt", "image"] });
    await w.ai.updateSettings({ content: ["details", "prompt"] });
    expect(w.vectors()).toHaveLength(1);
    await w.ai.updateSettings(change);
    expect(w.vectors()).toEqual([]);
    expect(w.core.index.sql.exec("SELECT * FROM search_embeddings")).toEqual([]);
    await w.ai.updateSettings({ enabled: true });
    expect(await w.find("fox")).toMatchObject({ fallback: { reason: "not_prepared" } });
  });

  it("deletes what was prepared on opting out and on clearing", async () => {
    const w = await searchSetup();
    w.add("fox.png");
    w.add("beach.png");
    await w.prepare();
    await w.find("fox");
    expect(w.vectors()).toHaveLength(2);
    await w.ai.updateSettings({ semantic_search: false });
    expect(w.vectors()).toEqual([]);
    expect(w.core.index.sql.exec("SELECT * FROM search_embeddings")).toEqual([]);
    await w.ai.updateSettings({ semantic_search: true });
    await w.prepare();
    await w.find("fox");
    expect(w.vectors()).toHaveLength(2);
    await w.ai.clear();
    expect(w.vectors()).toEqual([]);
    expect(w.core.index.sql.exec("SELECT * FROM search_embeddings")).toEqual([]);
  });

  it("is not part of a backup", () => {
    const names = JSON.stringify(SNAPSHOT_TABLES);
    expect(names).not.toContain("embeddings");
  });
});

describe("preparing again", () => {
  it("is needed for other words or another model, and never mixes models", async () => {
    const w = await searchSetup();
    const [fox, beach] = [w.add("one.png"), w.add("beach.png")] as [string, string];
    await w.prepare();
    await expect(w.ai.start(EMBED, "rest")).rejects.toEqual(code("ai_nothing_to_do"));
    expect((await w.find("fox")).results[0]?.score).toBeLessThan(0.5);

    w.core.api.editAssets([fox], { description: "Một con cáo" });
    expect(await w.ai.preview({ work: "embed" })).toMatchObject({ files: 1, skipped: { done: 1 } });
    await w.prepare();
    expect((await w.find("wild animal")).results[0]).toMatchObject({ asset: { id: fox } });
    expect(w.vectors()).toHaveLength(2);

    await w.ai.updateSettings({ embedding_model: "text-embedding-3-small" });
    expect(await w.find("wild animal")).toMatchObject({ fallback: { reason: "not_prepared" } });
    expect(w.vectors()).toEqual([]);
    await w.prepare();
    expect(new Set(w.vectors().map((row) => row.identity)).size).toBe(1);
    expect(w.vectors()[0]?.identity).toContain("openai/text-embedding-3-small/768/");
    expect(await w.names("bãi cát", { limit: 1 })).toEqual(["beach.png"]);
    expect(w.sent.at(-1)?.url).toContain("api.openai.com");
    expect(w.core.index.get(beach)?.tags).toEqual([]);
  });
});

describe("similar files", () => {
  it("are told apart from files with the same content, and cost nothing", async () => {
    const w = await searchSetup();
    const sha256 = "a".repeat(64);
    const fox = w.add("fox.png", { sha256, bytes: 5 });
    const copy = w.add("fox copy.png", { sha256, bytes: 5 });
    const alike = w.add("cáo.png", { sha256: "b".repeat(64), bytes: 5 });
    const beach = w.add("beach.png");
    expect(await w.search.similar(fox)).toMatchObject({
      problem: "not_prepared",
      similar: [],
      copies: [{ id: copy }],
    });
    await w.prepare();
    const sent = w.sent.length;
    const { problem, similar, copies } = await w.search.similar(fox);
    expect(problem).toBeNull();
    expect(copies.map(({ id }) => id)).toEqual([copy]);
    expect(similar.map(({ asset }) => asset.id)).toEqual([alike, beach]);
    expect(similar[0]?.score).toBeGreaterThan(similar[1]?.score as number);
    expect((await w.search.similar(fox, { limit: 1 })).similar).toHaveLength(1);
    expect(w.sent).toHaveLength(sent);
  });
});

it("shows nothing hidden for any search of the labelled set", async () => {
  const b = await searchBenchmark({}, ({ state }) => {
    state.respond = embedded;
  });
  const rows = [];
  for (const query of b.queries) {
    const answer = await b.search(query.q);
    expect(answer.by).toBe("meaning");
    const top = b.keys(answer);
    expect(top).toHaveLength(5);
    // Undefined: a file that is not of the set at all.
    expect(top.filter((key) => key === undefined || key.startsWith("x-"))).toEqual([]);
    rows.push({ query, top });
  }
  const types = new Set(b.queries.map(({ type }) => type));
  expect(types).toEqual(new Set(["keyword", "paraphrase", "cross"]));
  // This model knows next to nothing, so only files with the words can be sure to be found.
  expect(quality(rows.filter(({ query }) => query.type === "keyword")).recall).toBe(1);
}, 60_000);
