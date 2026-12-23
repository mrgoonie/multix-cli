/**
 * Measures what the media library costs a job: p50/p95 job latency with the
 * library off and on, the time until a finished job's file is listed, and the
 * storage requests of each part. Runs the standalone server with its real job
 * runner over HTTP; the CLI is the test stand-in and the bucket is in memory
 * with a fixed delay per request, so nothing is billed and nothing leaves the
 * machine. Jobs alternate between off and on, so a slow moment hits both.
 *
 *   npm run measure:library -- [jobs per mode] [bucket delay in ms]
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runJob } from "../container/job-runner.mjs";
import { resolveAppContext } from "../src/app-context.js";
import { mockS3 } from "../test/mock-s3.js";
import { createHttpServer } from "./http-server.js";
import { shutdownServer } from "./server-shutdown.js";
import { runSmoke } from "./smoke-flow.js";
import { openDatabase } from "./sqlite-database.js";
import { createStandaloneApp } from "./standalone-app.js";
import { prepareBootstrap } from "./standalone-bootstrap.js";

const [jobs = 100, delayMs = 40] = process.argv.slice(2).map(Number);
const CLI = resolve("server/test/fixtures/hold-multix.mjs");
const POLL_MS = 5;
const PASSWORD = "measure-library-local-only";
const R2 = {
  accountId: "0123456789abcdef0123456789abcdef",
  accessKeyId: "MEASUREACCESSKEY0001",
  secretAccessKey: "measure-secret-access-key-0123456789",
  bucket: "measure",
};

// The server's own log lines would hide the numbers; warnings still show.
const print = console.log.bind(console);
console.log = () => {};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const isBucket = (input: string | URL | Request) =>
  new URL(input instanceof Request ? input.url : input).host.endsWith(".r2.cloudflarestorage.com");

const bucket = mockS3(R2);
const bucketFetch = async (input: string | URL | Request, init?: RequestInit) => {
  await sleep(delayMs);
  return bucket.fetch(input, init);
};

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil((p / 100) * sorted.length) - 1] ?? Number.NaN);
}

/** Storage requests by kind since the last call. */
function takeRequests(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { method, query } of bucket.requests.splice(0)) {
    const kind = query.includes("list-type=2") ? "LIST" : method;
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address() as { port: number };
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
}

const realFetch = globalThis.fetch;
const realNow = Date.now;
/** Moves the clock of the whole server. */
let ahead = 0;
Date.now = () => realNow() + ahead;
const dir = mkdtempSync(join(tmpdir(), "multix-measure-"));
const base = `http://127.0.0.1:${await freePort()}`;
globalThis.fetch = (input, init) =>
  isBucket(input) ? bucketFetch(input, init) : realFetch(input, init);

const db = openDatabase(join(dir, "multix.sqlite"));
const app = await createStandaloneApp({
  database: db,
  sqlDir: join(dir, "accounts"),
  vars: {
    MULTIX_PUBLIC_URL: base,
    MULTIX_LOCAL_AUTH: "true",
    SESSION_SECRET: "measure-library-session-secret-0123456789",
    SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  },
  mcpRateLimit: Number.MAX_SAFE_INTEGER,
  authRateLimit: Number.MAX_SAFE_INTEGER,
  jobs: {
    stateDir: join(dir, "jobs"),
    maxConcurrent: 1,
    runJob: (spec, options) => runJob(spec, { ...options, bin: CLI, fetch: bucketFetch }),
  },
});
const printed: string[] = [];
await prepareBootstrap(app.env, (line) => printed.push(line));
const http = createHttpServer(app, { origin: base, trustProxyHops: 0, maxBodyBytes: 1 << 20 });
await new Promise<void>((done) =>
  http.server.listen(Number(new URL(base).port), "127.0.0.1", done),
);

async function createKey(): Promise<string> {
  const form = (fields: [string, string][], cookie = "") => ({
    method: "POST",
    redirect: "manual" as const,
    headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  const login = await fetch(
    `${base}/dashboard/login`,
    form([
      ["username", "admin"],
      ["password", PASSWORD],
      ["return_to", "/dashboard"],
    ]),
  );
  const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]);
  const page = await fetch(`${base}/dashboard`, { headers: { cookie: cookie.join("; ") } });
  const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
  const scopes = ["account", "jobs", "library:read"];
  const created = await fetch(
    `${base}/dashboard/api-keys`,
    form(
      [
        ["csrf", csrf],
        ["name", "measure"],
        ...scopes.map((scope): [string, string] => ["scope", scope]),
      ],
      cookie.join("; "),
    ),
  );
  const key = /mxk_[A-Za-z0-9_-]+/.exec(await created.text())?.[0];
  if (!key) throw new Error("no API key was created");
  return key;
}

let key = "";
// biome-ignore lint/suspicious/noExplicitAny: each route has its own shape.
async function api(method: string, path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
  return answer;
}

interface Sample {
  submit: number;
  total: number;
  lag: number;
  requests: Record<string, number>;
}

/** One job from submit to its end, then until its file is listed. */
async function runOne(library: boolean): Promise<Sample> {
  (app.env as { MULTIX_LIBRARY_ENABLED?: string }).MULTIX_LIBRARY_ENABLED = String(library);
  takeRequests();
  const started = performance.now();
  const { job_id: id } = await api("POST", "/jobs", {
    command: "gemini generate",
    options: { prompt: "quick" },
    wait_seconds: 0,
  });
  const submit = performance.now() - started;
  for (;;) {
    const { status } = await api("GET", `/jobs/${id}`);
    if (status === "succeeded") break;
    if (status !== "running" && status !== "queued") throw new Error(`the job ended as ${status}`);
    await sleep(POLL_MS);
  }
  const ended = performance.now();
  while (library && (await api("GET", `/library/assets?job_id=${id}`)).assets.length === 0) {
    await sleep(POLL_MS);
  }
  const lag = performance.now() - ended;
  // Without the library nothing more should happen; leave time for it to show.
  if (!library) await sleep(2 * delayMs);
  return { submit, total: ended - started, lag, requests: takeRequests() };
}

function report(name: string, samples: Sample[]): void {
  const row = (label: string, of: (s: Sample) => number) => {
    const values = samples.map(of);
    print(
      `${name.padEnd(12)} ${label.padEnd(24)} p50 ${percentile(values, 50)} ms, p95 ${percentile(values, 95)} ms`,
    );
  };
  row("job accepted", (s) => s.submit);
  row("job finished", (s) => s.total);
  if (samples.some((s) => s.requests.LIST)) row("file listed after end", (s) => s.lag);
  const totals: Record<string, number> = {};
  for (const { requests } of samples) {
    for (const [kind, n] of Object.entries(requests)) totals[kind] = (totals[kind] ?? 0) + n;
  }
  const each = Object.entries(totals).map(([kind, n]) => `${n / samples.length} ${kind}`);
  print(`${name.padEnd(12)} storage requests per job  ${each.join(", ")}`);
}

try {
  const token = printed.find((line) => line.includes("bootstrap token"))?.split(": ");
  const login = { baseUrl: base, username: "admin", password: PASSWORD };
  await runSmoke({ ...login, bootstrapToken: token?.at(-1)?.trim() });
  key = await createKey();
  await api("PUT", "/provider-keys/GEMINI_API_KEY", { value: "AIza-measure-not-a-real-key" });
  const account = await resolveAppContext(app.env, {});
  await account?.accounts.saveR2Settings((await api("GET", "/me")).id, R2);
  // Warm-up: start-up costs belong to neither mode.
  for (const library of [false, true]) await runOne(library);
  const off: Sample[] = [];
  const on: Sample[] = [];
  for (let i = 0; i < jobs; i++) {
    off.push(await runOne(false));
    on.push(await runOne(true));
  }
  print(
    `${jobs} jobs per mode, ${delayMs} ms per storage request, Node ${process.version}, ${cpus().length} CPUs`,
  );
  report("library off", off);
  report("library on", on);

  // The second look at every job, 10 minutes later.
  ahead = 11 * 60_000;
  app.host.resumeAlarms();
  for (let seen = -1; seen !== bucket.requests.length; ) {
    seen = bucket.requests.length;
    await sleep(1000 + 5 * delayMs);
  }
  const later = takeRequests().LIST ?? 0;
  print(`library on   second look later         ${later / (jobs + 1)} LIST per job`);

  for (let i = 0; i < 100; i++) await api("GET", "/library/assets");
  const browsing = Object.values(takeRequests()).reduce((sum, n) => sum + n, 0);
  print(`library on   listing files 100 times   ${browsing} storage requests`);
} finally {
  await shutdownServer(app, http, db, 5000);
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
}
