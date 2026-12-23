/**
 * AI descriptions and search by meaning on the real Workers runtime: two Durable Objects (library and
 * usage ledger), the alarm that sends files, and the picture on its way from
 * the bucket to the provider. Both live in the entry module, so nothing leaves
 * the process.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Unstable_DevWorker, unstable_dev } from "wrangler";

const src = (path: string) => JSON.stringify(fileURLToPath(new URL(path, import.meta.url)));

const ENTRY = `
import { resolveAppContext } from ${src("../src/app-context.ts")};
import { jobPrefixOf } from ${src("../src/library/account-library.ts")};
import { libraryServiceFor } from ${src("../src/library/library-service.ts")};
import { mockS3 } from ${src("./mock-s3.ts")};
export { AccountLibrary } from ${src("../src/library/account-library.ts")};
export { AccountUsage } from ${src("../src/usage/account-usage.ts")};

const SETTINGS = {
  accountId: "0123456789abcdef0123456789abcdef",
  accessKeyId: "LIBRARYACCESSKEY0001",
  secretAccessKey: "library-secret-access-key-0123456789",
  bucket: "media",
};
const JOB = "11111111-2222-4333-8444-555555555555";
const s3 = mockS3(SETTINGS);
const sent = [];
globalThis.fetch = async (input, init) => {
  const { host } = new URL(String(input));
  if (host !== "generativelanguage.googleapis.com") return s3.fetch(input, init);
  const { contents, content } = JSON.parse(init.body);
  if (content) {
    const said = content.parts[0].text;
    sent.push([said.startsWith("task: search result") ? "search" : "file"]);
    const values = Array.from({ length: 768 }, (_, i) => (i === (/fox|cáo/i.test(said) ? 1 : 0) ? 1 : 0.01));
    return Response.json({ embedding: { values }, usageMetadata: { promptTokenCount: 20 } });
  }
  sent.push(contents[0].parts.map((part) => (part.text ? "text" : atob(part.inlineData.data))));
  const text = JSON.stringify({ description: "A red fox.", tags: ["fox"] });
  return Response.json({
    candidates: [{ content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 700, candidatesTokenCount: 40 },
  });
};
const USER = "gh-1";
const actions = {
  async prepare(env, names) {
    const { accounts } = await resolveAppContext(env, {});
    await accounts.upsertFromGithub({ githubId: 1, login: "octocat", emails: [] });
    await accounts.setSecret(USER, "GEMINI_API_KEY", "gemini-test-value-1");
    await accounts.saveR2Settings(USER, SETTINGS);
    const prefix = await jobPrefixOf(USER)(SETTINGS, JOB);
    for (const name of names) s3.seed("media/" + prefix + "/" + name, "bytes of " + name);
    await env.MULTIX_LIBRARY.getByName(USER).completeJob({
      jobId: JOB, status: "succeeded", command: "gemini generate", provider: "gemini", model: null,
      files: names.map((name) => ({ name, bytes: name.length + 9, state: "stored" })),
    });
  },
  sent: () => sent,
  async library(env, method, ...args) {
    return libraryServiceFor(await resolveAppContext(env, {}), {}, USER)[method](...args);
  },
  async ai(env, method, ...args) {
    return libraryServiceFor(await resolveAppContext(env, {}), {}, USER).ai[method](...args);
  },
  async search(env, method, ...args) {
    return libraryServiceFor(await resolveAppContext(env, {}), {}, USER).search[method](...args);
  },
  async costs(env, id) {
    return libraryServiceFor(await resolveAppContext(env, {}), {}, USER).costs.ofFile(id);
  },
};
export default {
  async fetch(request, env) {
    const { action, args } = await request.json();
    try {
      return Response.json({ value: (await actions[action](env, ...args)) ?? null });
    } catch (error) {
      return Response.json({ error: error?.code ?? String(error?.stack ?? error) });
    }
  },
};
`;

let dir: string;
let worker: Unstable_DevWorker;

// biome-ignore lint/suspicious/noExplicitAny: each call returns its own shape.
async function call(action: string, ...args: unknown[]): Promise<any> {
  const response = await worker.fetch("http://library.test/", {
    method: "POST",
    body: JSON.stringify({ action, args }),
  });
  const body = (await response.json()) as { value?: unknown; error?: string };
  if (body.error) throw new Error(body.error);
  return body.value;
}

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "multix-library-ai-workerd-"));
  await writeFile(join(dir, "entry.ts"), ENTRY);
  await writeFile(
    join(dir, "wrangler.json"),
    JSON.stringify({
      name: "library-ai-test",
      main: "entry.ts",
      compatibility_date: "2026-09-01",
      compatibility_flags: ["nodejs_compat"],
      vars: {
        MULTIX_PUBLIC_URL: "https://multix.example",
        MULTIX_ALLOWED_USERS: "octocat",
        SESSION_SECRET: "session-secret-for-tests-0123456789abcdef",
        GITHUB_CLIENT_ID: "test-client",
        GITHUB_CLIENT_SECRET: "test-client-value",
        SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      },
      kv_namespaces: [{ binding: "ACCOUNTS_KV", id: "accounts" }],
      durable_objects: {
        bindings: [
          { name: "MULTIX_LIBRARY", class_name: "AccountLibrary" },
          { name: "MULTIX_USAGE", class_name: "AccountUsage" },
        ],
      },
      migrations: [{ tag: "v1", new_sqlite_classes: ["AccountLibrary", "AccountUsage"] }],
    }),
  );
  worker = await unstable_dev(join(dir, "entry.ts"), {
    config: join(dir, "wrangler.json"),
    local: true,
    persistTo: join(dir, "state"),
    logLevel: "error",
    experimental: { disableExperimentalWarning: true },
  });
}, 60_000);

afterAll(async () => {
  await worker?.stop();
  await rm(dir, { recursive: true, force: true });
});

describe("AI descriptions on workerd", () => {
  it("sends files from the alarm, keeps the answers and settles their cost once", async () => {
    await call("prepare", ["a.png", "b.png"]);
    await until(
      async () => (await call("library", "list", {})).assets.length === 2,
      "the files of the job",
    );
    await expect(call("ai", "start", { max_usd: 1 }, "rest")).rejects.toThrow("ai_off");
    await call("ai", "updateSettings", { enabled: true, content: ["details", "image"] });
    const { estimate, can_start } = await call("ai", "preview", { kind: "image" });
    expect(can_start).toBe(true);
    expect(await call("sent")).toEqual([]);

    const job = await call("ai", "start", { max_usd: estimate.highest_usd }, "rest");
    await until(async () => (await call("ai", "job", job.id)).state === "done", "the job");
    expect((await call("sent")).sort()).toEqual([
      ["bytes of a.png", "text"],
      ["bytes of b.png", "text"],
    ]);
    const { assets } = await call("library", "list", { q: "fox" });
    expect(assets).toHaveLength(2);
    expect(assets[0]).toMatchObject({ ai_tags: ["fox"], description: { source: "ai" } });
    const { enrichment } = await call("costs", assets[0].id);
    expect(enrichment).toMatchObject({ runs: 1, status: "estimated" });
    const { month } = await call("ai", "status");
    expect(month.committed_usd).toBeCloseTo(enrichment.known_usd * 2, 8);
    await expect(call("ai", "start", { max_usd: 1 }, "rest")).rejects.toThrow("ai_nothing_to_do");
  });

  it("prepares files from the alarm and finds them by meaning", async () => {
    const before = (await call("sent")).length;
    expect(await call("search", "files", { q: "con cáo" }, "rest")).toMatchObject({
      by: "words",
      fallback: { reason: "off" },
    });
    await call("ai", "updateSettings", { semantic_search: true });
    const job = await call("ai", "start", { work: "embed", max_usd: 0.1 }, "rest");
    await until(async () => (await call("ai", "job", job.id)).state === "done", "the job");
    const found = await call("search", "files", { q: "con cáo" }, "rest");
    expect(found).toMatchObject({ by: "meaning", fallback: null, compared: 2 });
    expect(found.results).toHaveLength(2);
    expect(await call("search", "files", { q: "con cáo" }, "rest")).toMatchObject({ cost_usd: 0 });
    expect((await call("sent")).slice(before)).toEqual([["file"], ["file"], ["search"]]);
    const { id } = found.results[0].asset;
    expect((await call("search", "similar", id, {})).similar).toHaveLength(1);
    await call("ai", "updateSettings", { semantic_search: false });
    expect((await call("ai", "status")).search).toMatchObject({ enabled: false, prepared: 0 });
  });
});
