/** A standalone server with an account, a bucket and an API key, over real HTTP on a free port. */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runJob } from "../../container/job-runner.mjs";
import type { R2Settings } from "../../src/accounts/r2-settings.js";
import { resolveAppContext } from "../../src/app-context.js";
import type { JobSpec } from "../../src/jobs/job-protocol.js";
import { type MockS3Options, mockS3 } from "../../test/mock-s3.js";
import { createHttpServer } from "../http-server.js";
import { shutdownServer } from "../server-shutdown.js";
import { runSmoke } from "../smoke-flow.js";
import { openDatabase } from "../sqlite-database.js";
import { createStandaloneApp } from "../standalone-app.js";
import { prepareBootstrap } from "../standalone-bootstrap.js";

const CLI = decodeURIComponent(new URL("./fixtures/hold-multix.mjs", import.meta.url).pathname);
const PASSWORD = "correct horse battery staple";
const SCOPES = [
  "account",
  "jobs",
  "usage",
  "library:read",
  "library:write",
  "library:ai",
  "usage:manage",
];

async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address() as { port: number };
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
}

type Bucket = ReturnType<typeof mockS3>;
export interface LibraryServer {
  base: string;
  key: string;
  bucket: Bucket;
  // biome-ignore lint/suspicious/noExplicitAny: each route has its own shape.
  api(method: string, path: string, body?: unknown): Promise<any>;
  stop(): Promise<void>;
}

/** Hosts and what answers for each in memory: the buckets, and providers of a test. */
const buckets = new Map<string, { fetch: typeof fetch | Bucket["fetch"] }>();
const realFetch = globalThis.fetch;
const bucketFetch: typeof fetch = (input, init) => {
  const { host } = new URL(input instanceof Request ? input.url : input);
  const bucket = buckets.get(host);
  return bucket ? bucket.fetch(input as string, init) : realFetch(input, init);
};

/** Requests to this host stay in this process. */
export const answerFor = (host: string, answer: typeof fetch) =>
  buckets.set(host, { fetch: answer });

/** From now on, requests to the buckets stay in this process. Returns the way back. */
export function routeBuckets(): () => void {
  globalThis.fetch = bucketFetch;
  return () => {
    globalThis.fetch = realFetch;
    buckets.clear();
  };
}

export async function startLibraryServer(
  settings: R2Settings & { endpoint: string },
): Promise<LibraryServer> {
  const dir = mkdtempSync(join(tmpdir(), "multix-library-server-"));
  const base = `http://127.0.0.1:${await freePort()}`;
  const bucket = mockS3(settings as MockS3Options);
  buckets.set(new URL(settings.endpoint).host, bucket);
  const db = openDatabase(join(dir, "multix.sqlite"));
  const app = await createStandaloneApp({
    database: db,
    sqlDir: join(dir, "accounts"),
    vars: {
      MULTIX_PUBLIC_URL: base,
      MULTIX_LOCAL_AUTH: "true",
      SESSION_SECRET: `session-secret-of-${base}-0123456789`,
      SECRETS_ENCRYPTION_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    },
    mcpRateLimit: 10_000,
    authRateLimit: 10_000,
    jobs: {
      stateDir: join(dir, "jobs"),
      maxConcurrent: 1,
      closeTimeoutMs: 2_000,
      runJob: (spec: JobSpec, options: { signal: AbortSignal }) =>
        runJob(spec, { ...options, bin: CLI, fetch: bucketFetch }),
    },
  });
  const printed: string[] = [];
  await prepareBootstrap(app.env, (line) => printed.push(line));
  const http = createHttpServer(app, { origin: base, trustProxyHops: 0, maxBodyBytes: 1 << 20 });
  await new Promise<void>((done) =>
    http.server.listen(Number(new URL(base).port), "127.0.0.1", done),
  );
  const server: LibraryServer = {
    base,
    key: "",
    bucket,
    async api(method, path, body) {
      const response = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${server.key}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const answer = await response.json();
      if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
      return answer;
    },
    async stop() {
      await shutdownServer(app, http, db, 5000);
      rmSync(dir, { recursive: true, force: true });
    },
  };
  const token = printed
    .find((line) => line.includes("bootstrap token"))
    ?.split(": ")
    .at(-1);
  await runSmoke({
    baseUrl: base,
    username: "admin",
    password: PASSWORD,
    bootstrapToken: token?.trim(),
  });
  server.key = await createKey(base);
  const account = await resolveAppContext(app.env, {});
  await account?.accounts.saveR2Settings((await server.api("GET", "/me")).id, settings);
  return server;
}

async function createKey(base: string): Promise<string> {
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
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const page = await (await fetch(`${base}/dashboard`, { headers: { cookie } })).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
  const fields: [string, string][] = [
    ["csrf", csrf],
    ["name", "ci"],
    ...SCOPES.map((scope): [string, string] => ["scope", scope]),
  ];
  const created = await fetch(`${base}/dashboard/api-keys`, form(fields, cookie));
  const key = /mxk_[A-Za-z0-9_-]+/.exec(await created.text())?.[0];
  if (!key) throw new Error("no API key was created");
  return key;
}
