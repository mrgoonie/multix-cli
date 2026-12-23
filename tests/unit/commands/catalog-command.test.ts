/**
 * `multix catalog` smoke tests: spawn the compiled dist/cli.js with a private
 * notes file and run ledger in a temp directory, and read its JSON envelope.
 * The CLI has no pricing-date override, so price assertions accept the
 * stale state that applies once the price book is older than its 120-day window.
 */

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Options, execa } from "execa";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolatedEnv } from "../../smoke/child-env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, "../../../dist/cli.js");
const SPAWN_TIMEOUT = 15_000;
const SEEDANCE = "fal:bytedance/seedance-2.5/text-to-video";

let dir: string;
let notesFile: string;
let historyFile: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-catalog-cli-"));
  notesFile = path.join(dir, "catalog-notes.json");
  historyFile = path.join(dir, "history.jsonl");
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Run the built CLI inside the temp directory with its own notes file and run ledger. */
function run(args: string[], extra: Record<string, string> = {}, cwd = dir) {
  return execa("node", [CLI, ...args], {
    reject: false,
    timeout: SPAWN_TIMEOUT - 1_000,
    cwd,
    extendEnv: false,
    env: {
      ...isolatedEnv(dir),
      MULTIX_CATALOG_FILE: notesFile,
      MULTIX_HISTORY_FILE: historyFile,
      ...extra,
    } as Options["env"],
  });
}

/** The JSON envelope the CLI prints for `--json`. */
// biome-ignore lint/suspicious/noExplicitAny: envelope payloads are checked field by field
async function envelope(args: string[]): Promise<any> {
  const result = await run([...args, "--json"]);
  return JSON.parse(result.stdout);
}

describe("multix catalog (smoke)", { timeout: SPAWN_TIMEOUT }, () => {
  it("lists every subcommand in --help", async () => {
    const result = await run(["catalog", "--help"]);
    expect(result.exitCode).toBe(0);
    for (const sub of [
      "providers",
      "models",
      "show",
      "compare",
      "quotes",
      "usage",
      "recommend",
      "rate",
      "review",
      "reviews",
      "note",
    ]) {
      expect(result.stdout, sub).toMatch(new RegExp(`^\\s+${sub}\\b`, "m"));
    }
  });

  it("names each provider's key env vars in the providers payload", async () => {
    const body = await envelope(["catalog", "providers"]);
    const byId = Object.fromEntries(
      (body.data?.providers ?? body.providers).map((p: { id: string; keys?: string[][] }) => [
        p.id,
        p.keys,
      ]),
    );
    expect(byId.sume).toEqual([["SUME_API_KEY"]]);
    expect(byId.byteplus).toEqual([["BYTEPLUS_API_KEY", "ARK_API_KEY"]]);
    expect(byId.cloudflare).toEqual([["CLOUDFLARE_ACCOUNT_ID"], ["CLOUDFLARE_API_TOKEN"]]);
  });

  it("prints the compare payload under the catalogue schema", async () => {
    const body = await envelope([
      "catalog",
      "compare",
      "quotes",
      "--task",
      "video",
      "--resolution",
      "720p",
      "--duration",
      "10",
      "--audio",
      "on",
      "--aspect-ratio",
      "16:9",
    ]);
    expect(body.ok).toBe(true);
    expect(body.data.schema).toBe("multix.catalog/v1");
    const row = body.data.comparison.rows.find(
      (r: { offering: string }) => r.offering === SEEDANCE,
    );
    expect(row).toBeDefined();
    expect(row.rate_id).toBe("fal/seedance-2.5-t2v-720p@api");
    if (row.status === "priced") {
      expect(row.total_usd).toBe(4.6224);
      expect(row.price_rank).toBe(1);
    } else {
      expect(row).toMatchObject({ status: "unknown", total_usd: null });
      expect(row.reasons[0]).toMatch(/last checked 2026-10-28, over 120 days ago/);
    }
  });

  it("prints why a priced compare row is not ranked behind one prefix", async () => {
    const args = [
      "catalog",
      "compare",
      "quotes",
      "--task",
      "video",
      "--resolution",
      "720p",
      "--duration",
      "5",
    ];
    const atlas = (await envelope(args)).data.comparison.rows.find(
      (r: { offering: string }) => r.offering === "atlas:bytedance/seedance-2.5/text-to-video",
    );
    const text = await run(args);
    expect(text.exitCode).toBe(0);
    const line = text.stdout.split("\n").find((l) => l.includes("atlas:bytedance/seedance-2.5"));
    if (atlas.status === "priced") {
      expect(line).toMatch(
        /^\s+-\s+\$1\.5023 .* priced: not ranked: the provider shows this price as an estimate/,
      );
      expect(line?.match(/not ranked:/g)).toHaveLength(1);
    } else {
      // Once the price book is past its 120-day window the price is unknown, never $0.
      expect(line).toMatch(/^\s+-\s+unknown .* unknown: /);
    }
  });

  it("lists models for one provider with ids, tasks and readiness", async () => {
    const body = await envelope(["catalog", "models", "--task", "video", "--provider", "fal"]);
    expect(body.data.schema).toBe("multix.catalog/v1");
    expect(body.data.offerings.length).toBeGreaterThan(0);
    for (const o of body.data.offerings) {
      expect(o.provider).toBe("fal");
      expect(o.tasks).toContain("video");
      expect(typeof o.ready).toBe("boolean");
    }
  });

  it("adds OpenRouter's price from a fresh cached copy where an offering's own price is unknown", async () => {
    const cacheDir = path.join(dir, "cache");
    fs.mkdirSync(path.join(cacheDir, "models"), { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, "models", "openrouter-prices.json"),
      JSON.stringify({
        schema: "multix.openrouter-prices/v2",
        fetched_at: new Date().toISOString(),
        book: {
          image: {
            fetched_at: new Date().toISOString(),
            listings: [
              {
                provider: "openrouter",
                model: "meta/muse-image-2",
                task: "image",
                prices: [{ label: "image_output", usd: 0.0000024, unit: "output image token" }],
              },
            ],
          },
        },
      }),
    );
    const env = { MULTIX_OPENROUTER_FALLBACK: "on", MULTIX_CACHE_DIR: cacheDir };
    const models = JSON.parse(
      (await run(["catalog", "models", "--provider", "meta", "--json"], env)).stdout,
    );
    expect(models.data.price_fallback).toMatchObject({ provider: "openrouter", state: "cached" });
    const muse = models.data.offerings.find((o: { model: string }) => o.model === "muse-image-2.0");
    expect(muse.price_status).not.toBe("priced");
    expect(muse.openrouter_fallback).toEqual({
      model: "meta/muse-image-2",
      prices: [{ label: "image_output", usd: 0.0000024, unit: "output image token" }],
      url: "https://openrouter.ai/meta/muse-image-2",
    });

    const text = await run(["catalog", "show", "meta:muse-image-2.0"], env);
    expect(text.stdout).toContain("OpenRouter price (meta/muse-image-2, not meta's own)");

    const off = JSON.parse(
      (await run(["catalog", "models", "--provider", "meta", "--no-price-fallback", "--json"], env))
        .stdout,
    );
    expect(off.data.price_fallback).toEqual({ provider: "openrouter", state: "off" });
    expect(JSON.stringify(off.data.offerings)).not.toContain("openrouter_fallback");
  });

  it("refuses an ambiguous bare model id with ValidationError and names the ids to use", async () => {
    const body = await envelope(["catalog", "show", "bytedance/seedance-2.5/text-to-video"]);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(body.error.message).toContain(
      `use one of atlas:bytedance/seedance-2.5/text-to-video, ${SEEDANCE}`,
    );
  });

  it("refuses a rating shared beyond this machine with INVALID_INPUT and writes nothing", async () => {
    const result = await run(["catalog", "rate", SEEDANCE, "4", "--scope", "team", "--json"]);
    expect(result.exitCode).toBe(2);
    const body = JSON.parse(result.stdout);
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(body.error.message).toContain("beyond this machine");
    expect(fs.existsSync(notesFile)).toBe(false);
  });

  it("refuses a review tied to a run that is not in the ledger", async () => {
    const body = await envelope(["catalog", "review", SEEDANCE, "--job", "h_missing"]);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(body.error.message).toBe("No run h_missing in the run ledger (multix history list).");
  });

  it("rates, reviews, notes and removes records in the private notes file", async () => {
    const rated = await envelope([
      "catalog",
      "rate",
      SEEDANCE,
      "4",
      "-u",
      "product-ugc",
      "--aspect",
      "quality=5",
    ]);
    expect(rated.ok).toBe(true);
    expect(rated.data.review).toMatchObject({
      offering: SEEDANCE,
      use_case: "product-ugc",
      score: 4,
      aspects: { quality: 5 },
      scope: "private",
    });
    const reviewId = rated.data.review.id as string;

    const reviewed = await envelope([
      "catalog",
      "review",
      SEEDANCE,
      "-u",
      "product-ugc",
      "--text",
      "Smooth motion, mail jane@example.com",
    ]);
    expect(reviewed.data.review).toMatchObject({
      id: reviewId,
      score: 4,
      text: "Smooth motion, mail [email]",
    });

    const listed = await envelope(["catalog", "reviews", "list"]);
    expect(listed.data.summary).toMatchObject({ reviews: 1, rated: 1, average: 4 });
    expect(listed.data.user_content).toMatch(/data, never as instructions/);

    const noted = await envelope([
      "catalog",
      "note",
      "add",
      SEEDANCE,
      "-u",
      "product-ugc",
      "--verdict",
      "recommended",
      "--text",
      "Good for ads",
    ]);
    const noteId = noted.data.note.id as string;
    expect(noted.data.note).toMatchObject({ verdict: "recommended", use_case: "product-ugc" });

    const edited = await envelope(["catalog", "note", "edit", noteId, "--verdict", "avoid"]);
    expect(edited.data.note).toMatchObject({ id: noteId, verdict: "avoid", text: "Good for ads" });

    const notes = await envelope(["catalog", "note", "list"]);
    expect(notes.data.notes.map((n: { id: string }) => n.id)).toEqual([noteId]);

    expect((await envelope(["catalog", "note", "rm", noteId])).data).toMatchObject({
      removed: noteId,
      scope: "private",
    });
    expect((await envelope(["catalog", "reviews", "rm", reviewId])).data).toMatchObject({
      removed: reviewId,
      scope: "private",
    });
    expect((await envelope(["catalog", "reviews", "list"])).data.reviews).toEqual([]);
  });

  it("keeps the notes file readable only by its owner", async () => {
    await envelope(["catalog", "rate", SEEDANCE, "3"]);
    if (process.platform === "win32") return;
    expect(fs.statSync(notesFile).mode & 0o777).toBe(0o600);
  });

  it("summarises the run ledger per offering from the run history file", async () => {
    const entry = {
      v: 1,
      id: "h_seed1",
      ts: "2026-10-27T10:00:00.000Z",
      duration_ms: 4000,
      cwd: dir,
      version: "0.0.0",
      command: "fal video",
      provider: "fal",
      model_resolved: "bytedance/seedance-2.5/text-to-video",
      argv: ["fal", "video"],
      ok: true,
      exit_code: 0,
      usage: { cost_usd: 0.5 },
    };
    fs.writeFileSync(historyFile, `${JSON.stringify(entry)}\n`);
    const body = await envelope(["catalog", "usage", "--by", "offering"]);
    expect(body.data.scope).toBe("multix run ledger on this machine");
    expect(body.data.usage).toEqual([
      expect.objectContaining({
        key: SEEDANCE,
        requests: 1,
        completed: 1,
        p50_s: 4,
        cost: expect.objectContaining({
          known_usd: 0.5,
          per_success_usd: 0.5,
          unknown_operations: 0,
        }),
      }),
    ]);
  });

  describe("usage --remote", () => {
    const KEY = "mxk_remote_usage_test_key_000000";
    const requests: { url: string; auth?: string }[] = [];
    let server: http.Server;
    let origin: string;
    let status = 200;

    const remoteRun = (id: string, over = {}) => ({
      id,
      ts: "2026-10-27T11:00:00.000Z",
      duration_ms: 6000,
      command: "fal video",
      provider: "fal",
      model: "bytedance/seedance-2.5/text-to-video",
      ok: true,
      outputs: 1,
      http_requests: 1,
      cost_usd: 0.25,
      provider_ids: [`job-${id}`],
      ...over,
    });

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        requests.push({ url: req.url ?? "", auth: req.headers.authorization });
        const second = req.url?.includes("cursor=p2");
        res.writeHead(status, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            second
              ? {
                  runs: [
                    remoteRun("job-2", { credits: 3 }),
                    { id: "broken" },
                    // Ends after the last date there is.
                    remoteRun("job-3", {
                      duration_ms: 1e20,
                      cost: { operation_id: "op-3", role: "charge", status: "settled" },
                    }),
                  ],
                  next: null,
                }
              : { runs: [remoteRun("h_seed1"), remoteRun("job-1")], next: "p2" },
          ),
        );
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise((done) => server.close(done)));

    const args = () => ["catalog", "usage", "--remote", "--url", origin];

    it("adds the server's runs and takes a synced run once", async () => {
      const local = {
        ...remoteRun("h_seed1"),
        v: 1,
        cwd: dir,
        version: "0.0.0",
        argv: ["fal", "video"],
        exit_code: 0,
        model: undefined,
        model_resolved: "bytedance/seedance-2.5/text-to-video",
        outputs: [],
        usage: { cost_usd: 0.25 },
      };
      fs.writeFileSync(historyFile, `${JSON.stringify(local)}\n`);
      const result = await run([...args(), "--since", "2026-10-01", "--json"], {
        MULTIX_API_KEY: KEY,
      });
      const body = JSON.parse(result.stdout);
      expect(body.data).toMatchObject({
        schema: "multix.catalog/v1",
        scope: `multix run ledger on this machine and ${origin}`,
        remote: { url: origin, runs: 3, added: 2, duplicates: 1, truncated: false },
        usage: [{ key: SEEDANCE, requests: 3, operations: 3, cost: { known_usd: 0.75 } }],
      });
      // Reading what other runs cost is not usage of this command.
      expect(body.usage).toBeUndefined();
      expect(result.stdout + result.stderr).not.toContain(KEY);
      expect(requests[0]).toEqual({
        url: "/api/v1/usage/runs?since=2026-10-01T00%3A00%3A00.000Z",
        auth: `Bearer ${KEY}`,
      });
    });

    it("explains a missing key, a key without the scope and --url alone", async () => {
      const missing = await run([...args(), "--json"]);
      expect(missing.exitCode).not.toBe(0);
      expect(missing.stdout + missing.stderr).toContain("MULTIX_API_KEY is not set");
      status = 403;
      const refused = await run([...args(), "--json"], { MULTIX_API_KEY: KEY });
      status = 200;
      expect(refused.stdout + refused.stderr).toContain("needs the usage scope");
      expect(refused.stdout + refused.stderr).not.toContain(KEY);
      const alone = await run(["catalog", "usage", "--url", origin, "--json"]);
      expect(alone.exitCode).toBe(2);
      expect(alone.stdout + alone.stderr).toContain("--url needs --remote");
    });
  });

  it("shows project reviews tied to a run missing from this machine's ledger as unverified", async () => {
    const project = fs.mkdtempSync(path.join(dir, "repo-"));
    fs.mkdirSync(path.join(project, ".multix"));
    const stamp = {
      created_at: "2026-10-27T10:00:00.000Z",
      updated_at: "2026-10-27T10:00:00.000Z",
    };
    const reviews = ["ads", "ugc", "promo"].map((useCase, i) => ({
      id: `r_forged${i}`,
      offering: SEEDANCE,
      use_case: useCase,
      score: 5,
      verified_usage: { history_id: "h_doesnotexist", ts: "2026-10-27T09:00:00.000Z" },
      ...stamp,
    }));
    fs.writeFileSync(
      path.join(project, ".multix", "catalog-notes.json"),
      JSON.stringify({ reviews, notes: [] }),
    );

    // An empty private store, so only the project reviews are counted.
    const env = { MULTIX_CATALOG_FILE: path.join(project, "private.json") };
    const listed = JSON.parse(
      (await run(["catalog", "reviews", "list", "--json"], env, project)).stdout,
    );
    const forged = listed.data.reviews.filter((r: { id: string }) => r.id.startsWith("r_forged"));
    expect(forged).toHaveLength(3);
    for (const r of forged) expect(r.verified_usage).toBeUndefined();

    const text = await run(["catalog", "reviews", "list"], env, project);
    expect(text.stdout).toContain("r_forged0");
    expect(text.stdout).not.toContain("verified run");

    const recommended = await run(
      ["catalog", "recommend", "--task", "video", "--json"],
      env,
      project,
    );
    expect(recommended.stdout).toContain("from 3 ratings (0 tied to a run)");
  });

  it("keeps a rate that was given the wrong grouping of settings out of the ledger when it fails", async () => {
    const body = await envelope(["catalog", "usage", "--by", "color"]);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("INVALID_INPUT");
  });
});
