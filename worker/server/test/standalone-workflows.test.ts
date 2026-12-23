/**
 * A workflow graph on the standalone server over real HTTP, with the real job
 * runner and the real multix CLI working on files on this machine: ffmpeg, no
 * provider, no key, no cost. The bucket is in memory. The server is stopped and
 * started again while the graph runs. Needs the built CLI (`npm run build` in
 * the repository root) and ffmpeg; skipped without.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runJob } from "../../container/job-runner.mjs";
import { bytesToBase64 } from "../../src/accounts/base64.js";
import { resolveAppContext } from "../../src/app-context.js";
import type { JobSpec } from "../../src/jobs/job-protocol.js";
import { WORKFLOW_FILE } from "../../src/skills/workflow-manifest.js";
import { mockS3 } from "../../test/mock-s3.js";
import { skillFiles } from "../../test/skills-helpers.js";
import { type MultixHttpServer, createHttpServer } from "../http-server.js";
import { shutdownServer } from "../server-shutdown.js";
import { runSmoke } from "../smoke-flow.js";
import { type MultixDatabase, openDatabase } from "../sqlite-database.js";
import { type StandaloneApp, createStandaloneApp } from "../standalone-app.js";
import { prepareBootstrap } from "../standalone-bootstrap.js";

const CLI = decodeURIComponent(new URL("../../../dist/cli.js", import.meta.url).pathname);
const runnable = existsSync(CLI) && spawnSync("ffmpeg", ["-version"]).status === 0;

const PASSWORD = "correct horse battery staple";
const R2 = {
  accountId: "0123456789abcdef0123456789abcdef",
  accessKeyId: "R2ACCESSKEYID0123456789",
  secretAccessKey: "r2-secret-access-key-standalone-0123456789",
  bucket: "multix-outputs",
};
const URI = "skill://private/sizes/SKILL.md";
const CLIP = "https://example.com/clip.mp4";
/** Two widths, each made smaller again, and a check that waits for nothing. */
const MANIFEST = {
  version: 2,
  inputs: { clip: { type: "url", required: true } },
  matrix: { width: [320, 640] },
  concurrency: 3,
  steps: [
    {
      id: "small",
      command: "media optimize",
      matrix: ["width"],
      options: { "max-width": "{{matrix.width}}", output: "small.mp4" },
      inputs: { input: "{{inputs.clip}}" },
    },
    {
      id: "light",
      command: "media optimize",
      matrix: ["width"],
      options: { quality: 40, output: "light.mp4" },
      inputs: { input: "{{steps.small.video[0]}}" },
    },
    { id: "facts", command: "media inspect", inputs: { file: "{{inputs.clip}}" } },
  ],
};
const isBucket = (url: URL) => url.host.endsWith(".r2.cloudflarestorage.com");

let dir: string;
let base: string;
let cookie = "";
let apiKey = "";
let current: { app: StandaloneApp; http: MultixHttpServer; db: MultixDatabase } | undefined;
let clip: Uint8Array;
const bucket = mockS3(R2);
/** Jobs the runner was called for, and how many ran at once. */
const called: string[] = [];
let running = 0;
let peak = 0;
const realFetch = globalThis.fetch;
const bucketFetch = (input: string | URL | Request, init?: RequestInit) =>
  bucket.fetch(input, init);

async function start(): Promise<(line: string) => string | undefined> {
  const db = openDatabase(join(dir, "multix.sqlite"));
  const app = await createStandaloneApp({
    database: db,
    sqlDir: join(dir, "accounts"),
    vars: {
      MULTIX_PUBLIC_URL: base,
      MULTIX_LOCAL_AUTH: "true",
      SESSION_SECRET: "standalone-workflows-session-secret-0123456789",
      SECRETS_ENCRYPTION_KEY: bytesToBase64(new Uint8Array(32).fill(7)),
      MULTIX_MAX_JOBS_PER_ACCOUNT: "3",
    },
    mcpRateLimit: 10_000,
    jobs: {
      stateDir: join(dir, "jobs"),
      maxConcurrent: 3,
      closeTimeoutMs: 10_000,
      runJob: async (spec: JobSpec, options: object) => {
        called.push(spec.jobId);
        peak = Math.max(peak, ++running);
        try {
          return await runJob(spec, {
            ...options,
            bin: CLI,
            fetch: bucketFetch,
            get: async (url: URL) => (isBucket(url) ? bucket.fetch(url) : new Response(clip)),
          });
        } finally {
          running--;
        }
      },
    },
  });
  const printed: string[] = [];
  await prepareBootstrap(app.env, (line) => printed.push(line));
  const http = createHttpServer(app, { origin: base, trustProxyHops: 0, maxBodyBytes: 1 << 20 });
  await new Promise<void>((resolve) =>
    http.server.listen(Number(new URL(base).port), "127.0.0.1", resolve),
  );
  current = { app, http, db };
  return (text) => printed.find((line) => line.includes(text));
}

async function stop(): Promise<void> {
  if (!current) return;
  await shutdownServer(current.app, current.http, current.db, 15_000);
  current = undefined;
  setGlobalDispatcher(new Agent());
}

const form = (fields: [string, string][]) => ({
  method: "POST",
  redirect: "manual" as const,
  headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields),
});

// biome-ignore lint/suspicious/noExplicitAny: each route has its own shape.
async function api(method: string, path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
  return answer;
}

async function signIn(bootstrapToken: string | undefined): Promise<void> {
  await runSmoke({ baseUrl: base, username: "admin", password: PASSWORD, bootstrapToken });
  const login = await fetch(
    `${base}/dashboard/login`,
    form([
      ["username", "admin"],
      ["password", PASSWORD],
      ["return_to", "/dashboard"],
    ]),
  );
  cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const page = await (await fetch(`${base}/dashboard`, { headers: { cookie } })).text();
  const scopes = ["account", "workflows", "workflows:authorize", "library:read"];
  const created = await fetch(
    `${base}/dashboard/api-keys`,
    form([
      ["csrf", /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? ""],
      ["name", "ci"],
      ...scopes.map((scope): [string, string] => ["scope", scope]),
    ]),
  );
  apiKey = /mxk_[A-Za-z0-9_-]+/.exec(await created.text())?.[0] ?? "";
}

async function read(runId: string, until: (run: { status: string }) => boolean) {
  for (let i = 0; i < 600; i++) {
    const run = await api("GET", `/workflow-runs/${runId}`);
    if (until(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the run did not get there in time");
}

describe.skipIf(!runnable)("workflow graphs on the standalone server", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "multix-workflows-"));
    const file = join(dir, "clip.mp4");
    const source = ["-f", "lavfi", "-i", "testsrc=size=1280x720:duration=2"];
    spawnSync("ffmpeg", ["-loglevel", "error", ...source, file]);
    clip = readFileSync(file);
    const probe = createNetServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(probe.address() as { port: number }).port}`;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    globalThis.fetch = (input, init) =>
      isBucket(new URL(input instanceof Request ? input.url : input))
        ? bucketFetch(input, init)
        : realFetch(input, init);
    for (const level of ["log", "warn"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterAll(async () => {
    await stop();
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("plans for free, runs side by side, survives a restart and links every file", async () => {
    const printed = await start();
    await signIn(printed("bootstrap token")?.split(": ").at(-1)?.trim());
    const { id: userId } = await api("GET", "/me");
    const account = await resolveAppContext(current?.app.env as never, {});
    await account?.accounts.saveR2Settings(userId, R2);
    await current?.app.env.MULTIX_SKILLS?.getByName(userId).publish({
      ownerId: userId,
      visibility: "private",
      files: skillFiles("sizes", "Clip sizes", { [WORKFLOW_FILE]: JSON.stringify(MANIFEST) }),
    });

    const request = { uri: URI, inputs: { clip: CLIP } };
    const plan = await api("POST", "/workflows/plan", { ...request, max_cost_usd: 0 });
    expect(plan).toMatchObject({ ok: true, cost: { high_usd: 0, unknown_steps: [] } });
    expect(plan.steps).toHaveLength(5);
    const { revision, digest } = plan;
    await api("POST", "/workflow-authorizations", { uri: URI, revision, digest, max_cost_usd: 0 });
    const body = { ...request, idempotency_key: "sizes-1" };
    const { run_id: id } = await api("POST", "/workflow-runs", body);

    // The first steps have ended; the rest starts after the restart.
    await vi.waitFor(() => expect([called.length, running]).toEqual([3, 0]), 20_000);
    await stop();
    await start();
    expect(await api("POST", "/workflow-runs", body)).toMatchObject({ run_id: id, replayed: true });
    const run = await read(id, ({ status }) => status !== "running");
    expect(run).toMatchObject({ status: "succeeded", spent_usd: 0, result: { succeeded: 5 } });
    expect(new Set(called).size).toBe(5);
    expect(called).toHaveLength(5);
    expect(peak).toBe(3);

    const record = await vi.waitFor(async () => {
      const found = await api("GET", `/workflow-runs/${id}/record`);
      const files = found.steps.flatMap((s: { outputs: unknown[] }) => s.outputs);
      expect(files).toHaveLength(4);
      for (const file of files) expect(file.asset_id).toMatch(/^med_/);
      return found;
    }, 10_000);
    const step = (name: string) => record.steps.find((s: { id: string }) => s.id === name);
    for (const n of [1, 2]) {
      const [made] = step(`small.${n}`).outputs;
      expect(step(`light.${n}`).reads).toMatchObject([
        { input: "input", from_step: `small.${n}`, sha256: made.sha256 },
      ]);
      const [light] = step(`light.${n}`).outputs;
      expect(light.sha256).not.toBe(made.sha256);
      const lineage = await api("GET", `/library/assets/${light.asset_id}/lineage`);
      expect(JSON.stringify(lineage)).toContain(made.asset_id);
    }
    expect(record.cost).toMatchObject({ actual_usd: 0, unresolved_steps: [] });
  }, 90_000);
});
