/** Search by meaning and similar files through every client: the same rules, answers and error codes. */

import { afterEach, describe, expect, it } from "vitest";
import { run as cliRun } from "../../src/agent/run-state.js";
import { aiClients } from "./ai-clients-setup.js";
import { embedded } from "./embedding-answers.js";
import { READ } from "./library-rest.js";
import { hiddenField } from "./oauth-harness.js";

const originalFetch = globalThis.fetch;
const env = { ...process.env };
const ON = { enabled: true, semantic_search: true, content: ["details"] };

afterEach(() => {
  process.env = { ...env };
  process.exitCode = undefined;
  globalThis.fetch = originalFetch;
  cliRun.json = false;
});

async function searchClients(prepared: boolean) {
  const w = await aiClients();
  w.provider.respond = embedded;
  const fox = w.add("fox.png");
  const copy = w.add("fox copy.png");
  const beach = w.add("beach & sun.png");
  const prepare = async () => {
    await w.rest("PATCH", "/library/ai", ON);
    await w.rest("POST", "/library/ai/jobs", { work: "embed", max_usd: 0.1 });
    await w.settle();
  };
  if (prepared) await prepare();
  return { ...w, fox, copy, beach, prepare };
}

describe("API keys", () => {
  it("search by meaning only when they were made for it", async () => {
    const w = await searchClients(true);
    const sent = w.sent.length;
    const status = async (method: string, path: string, body: object | undefined, as: string) =>
      (await w.rest(method, path, body, as)).status;
    const legacy = await w.a.key(["account", "jobs", "skills", "workflows"]);
    const reader = await w.a.key(READ);
    const writer = await w.a.key(["library:read", "library:write", "usage", "jobs"]);
    for (const key of [legacy, reader, writer]) {
      expect(await status("POST", "/library/search", { q: "wild animal" }, key)).toBe(403);
    }
    const similar = `/library/assets/${w.fox}/similar`;
    expect(await status("GET", similar, undefined, legacy)).toBe(403);
    expect(await status("GET", similar, undefined, reader)).toBe(200);
    expect(w.sent).toHaveLength(sent);
    const searcher = await w.a.key(["library:ai"]);
    expect(await status("POST", "/library/search", { q: "wild animal" }, searcher)).toBe(200);
    expect(w.sent).toHaveLength(sent + 1);
    expect(await status("GET", "/library/search", undefined, w.owner)).toBe(405);
  });
});

describe("clients", () => {
  it("say the same about a search and similar files", async () => {
    const w = await searchClients(false);
    const off = (await w.rest("POST", "/library/search", { q: "fox" })).body;
    expect(off).toMatchObject({ by: "words", fallback: { reason: "off" } });
    expect(await w.mcp({ action: "search", q: "fox" })).toEqual(off);
    expect(await w.cli("search", "fox")).toEqual(off);
    expect(await w.cliText("search", "fox")).toContain("Searched by words, not by meaning: off.");
    expect(await w.cliText("ai")).toContain("Search by meaning is off.");
    expect(await w.cli("ai", "start", w.fox, "--work", "embed", "--max-usd", "0.1")).toBe("ai_off");

    const args = ["--on", "--content", "details", "--semantic-search", "on"];
    expect(await w.cli("ai", "settings", ...args)).toMatchObject({
      enabled: true,
      semantic_search: true,
      embedding_model: "gemini-embedding-2",
    });
    expect(await w.cli("ai", "settings", "--semantic-search", "maybe")).toBe("INVALID_INPUT");
    expect(await w.cliText("similar", w.fox)).toContain("--work embed");
    expect(w.sent).toEqual([]);

    const preview = (await w.rest("POST", "/library/ai/preview", { work: "embed" })).body;
    expect(preview).toMatchObject({ work: "embed", files: 3, can_start: true });
    expect(await w.mcp({ action: "preview", work: "embed" })).toEqual(preview);
    expect(await w.cli("ai", "preview", "--work", "embed")).toEqual(preview);
    const max_usd = preview.estimate.highest_usd;
    const job = await w.mcp({ action: "start", work: "embed", max_usd });
    await w.settle();
    expect(await w.cli("ai", "job", job.id)).toMatchObject({ state: "done", counts: { done: 3 } });
    expect(await w.cliText("ai")).toContain("Search by meaning is on: 3 of 3 file(s) prepared.");
    expect((await w.mcp({ action: "status" })).search).toMatchObject({ prepared: 3, files: 3 });

    const body = { q: "thú hoang", kind: "image", limit: 2 };
    const first = await w.mcp({ action: "search", ...body });
    expect(first).toMatchObject({ by: "meaning", fallback: null, compared: 3 });
    expect(first.results.map((r: { asset: { id: string } }) => r.asset.id).sort()).toEqual(
      [w.fox, w.copy].sort(),
    );
    // Asked again it is free, and otherwise the same.
    const again = { ...first, cost_usd: 0 };
    expect((await w.rest("POST", "/library/search", body)).body).toEqual(again);
    expect(await w.cli("search", "thú", "hoang", "--kind", "image", "--limit", "2")).toEqual(again);

    const similar = (await w.rest("GET", `/library/assets/${w.fox}/similar?limit=1`)).body;
    expect(similar).toMatchObject({ problem: null, similar: [{ asset: { id: w.copy } }] });
    expect(await w.mcp({ action: "similar", id: w.fox, limit: 1 }, "multix_library")).toEqual(
      similar,
    );
    expect(await w.cli("similar", w.fox, "--limit", "1")).toEqual(similar);
    expect(await w.cli("similar", `multix://media/${w.fox}`, "--limit", "1")).toEqual(similar);
    expect(await w.cliText("similar", w.fox)).toContain("Similar, best first (a guess):");
    expect(w.sent).toHaveLength(4);

    expect(await w.cli("similar", `med_${"0".repeat(32)}`)).toBe("not_found");
    expect(await w.cli("search", "x".repeat(501))).toBe("bad_request");
    expect(await w.mcp({ action: "search" })).toMatchObject({ error: { code: "bad_request" } });
  });

  it("count a search as work of the library, without what was searched", async () => {
    const w = await searchClients(true);
    await w.rest("POST", "/library/search", { q: "wild animal" });
    await w.settle();
    const { month } = (await w.rest("GET", "/library/ai")).body;
    const events = (await w.rest("GET", "/usage/events")).body;
    const commands = JSON.stringify(events);
    expect(commands).toContain("library-ai search");
    expect(commands).toContain("library-ai embed");
    expect(commands).not.toContain("wild animal");
    const report = (await w.rest("GET", "/library/costs?by=asset")).body;
    expect(report.work).toMatchObject([{ work: "enrichment", runs: 4 }]);
    expect(month.committed_usd).toBeCloseTo(report.work[0].known_usd, 9);
    // The search belongs to no file.
    expect(report.rows.filter((row: { key: string | null }) => row.key)).toHaveLength(3);
  });

  it("forget a file that is deleted for good", async () => {
    const w = await searchClients(true);
    await w.rest("POST", "/library/trash", { ids: [w.fox] });
    const purger = await w.a.key(["library:read", "library:purge"]);
    const what = { ids: [w.fox], skip_wait: true };
    const { plan } = (await w.rest("POST", "/library/purge", what, purger)).body;
    const done = await w.rest("POST", "/library/purge", { ...what, plan }, purger);
    expect(done.body).toMatchObject({ purged: 1 });
    const kept = w
      .core(w.a.userId)
      .index.sql.exec<{ asset_id: string }>("SELECT asset_id FROM asset_embeddings");
    expect(kept.map((row) => row.asset_id).sort()).toEqual([w.copy, w.beach].sort());
  });
});

describe("dashboard", () => {
  const PAGE = "/dashboard/library/search";

  it("turns it on, prepares, searches and shows similar files without script", async () => {
    const w = await searchClients(false);
    const { browser } = w.a;
    const open = async (path = PAGE) => (await browser.request(path)).text();
    const first = await open();
    expect(first).toContain("Search by meaning is off");
    const csrf = hiddenField(first, "csrf");
    const post = async (path: string, fields: [string, string][]) =>
      browser.post(path, [["csrf", csrf], ...fields]);
    const search = async (q: string, more: [string, string][] = []) =>
      (await post(PAGE, [["q", q], ...more])).text();
    expect(await search("fox")).toContain("so this looked for the words only");
    expect(await open(`${PAGE}?file=${w.fox}`)).toContain("need search by meaning, which is off");

    const AI = "/dashboard/library/ai";
    await post(AI, [
      ["intent", "settings"],
      ["enabled", "true"],
      ["semantic_search", "true"],
      ["embedding_model", "gemini-embedding-2"],
      ["model", "gemini/gemini-3.5-flash-lite"],
      ["content", "details"],
      ["language", "en"],
      ["monthly_budget_usd", "0.25"],
      ["batch_size", "10"],
    ]);
    expect(await open()).toContain("0 of 3 files can be found by meaning.");
    expect(await open(`${AI}?work=embed`)).toContain('value="embed" selected');
    const preview = await (await post(`${AI}/preview`, [["work", "embed"]])).text();
    const max = /name="max_usd" value="([0-9.]+)"/.exec(preview)?.[1] as string;
    expect(w.sent).toEqual([]);
    await post(AI, [
      ["intent", "start"],
      ["work", "embed"],
      ["max_usd", max],
    ]);
    await w.settle();
    expect(await open(AI)).toContain("Prepare for search by meaning · gemini-embedding-2");

    const found = await search("bãi cát", [["kind", "image"]]);
    expect(found).toContain("beach &#38; sun.png");
    expect(found).toContain("close in meaning");
    expect(found).toContain('value="bãi cát"');
    expect(await search("fox")).toContain("has all your words");
    const none = await search("fox", [["kind", "video"]]);
    expect(none).toContain("No file fits.");
    expect(await open(`/dashboard/library?file=${w.fox}`)).toContain(`${PAGE}?file=${w.fox}`);
    const sent = w.sent.length;
    const similar = await open(`${PAGE}?file=${w.fox}`);
    expect(similar).toContain("Files like fox.png");
    expect(similar.indexOf("fox copy.png")).toBeLessThan(similar.indexOf("beach &#38; sun.png"));
    expect(w.sent).toHaveLength(sent);

    const missing = await browser.request(`${PAGE}?file=med_${"0".repeat(32)}`);
    expect(missing.status).toBe(404);
    const empty = await post(PAGE, [["q", " "]]);
    expect(empty.status).toBe(400);
    const forged = await browser.post(PAGE, [["q", "fox"]]);
    expect(forged.status).toBe(403);
    expect(w.sent).toHaveLength(sent);
  });

  it("lets the browser load the small pictures of the files it lists", async () => {
    const w = await searchClients(false);
    const { browser } = w.a;
    const opened = await browser.request(PAGE);
    const csrf = hiddenField(await opened.clone().text(), "csrf");
    const searched = await browser.post(PAGE, [
      ["csrf", csrf],
      ["q", "fox"],
    ]);
    expect(await searched.clone().text()).toContain(`src="/dashboard/library/${w.fox}/preview`);
    const similar = await browser.request(`${PAGE}?file=${w.fox}`);
    const missing = await browser.request(`${PAGE}?file=med_${"0".repeat(32)}`);
    for (const answer of [opened, searched, similar, missing]) {
      expect(answer.headers.get("content-security-policy")).toMatch(/img-src [^;]*'self'/);
    }
  });

  it("speaks Vietnamese", async () => {
    const w = await searchClients(false);
    const page = await (await w.a.browser.request(`${PAGE}?lang=vi`)).text();
    expect(page).toContain("Bạn đang tìm gì?");
    expect(page).not.toContain("What are you looking for?");
  });
});
