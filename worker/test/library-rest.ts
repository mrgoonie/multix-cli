/** The library over REST: allowlisted accounts, API keys and one mock S3 bucket. */

import { resolveAppContext } from "../src/app-context.js";
import { accountFolder } from "../src/library/storage-binding.js";
import { SETTINGS, world } from "./library-helpers.js";
import { githubFetch, hiddenField, newBrowser, oauthEnv, signIn } from "./oauth-harness.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;
type Scopes = readonly string[];

export const READ: Scopes = ["library:read"];
export const BOTH: Scopes = ["library:read", "library:write"];

export async function librarySetup(overrides = {}, options: Parameters<typeof world>[0] = {}) {
  const w = world(options);
  w.clock.set(Date.now());
  const env = oauthEnv({
    MULTIX_ALLOWED_USERS: "octocat,hubot",
    MULTIX_LIBRARY: w.namespace,
    ...overrides,
  });
  const account = async (user: { id: number; login: string }) => {
    const github = githubFetch(user).fetch;
    const browser = newBrowser(env, (async (input: string, init?: RequestInit) =>
      /\.(?:r2\.cloudflarestorage\.com|example\.net)$/.test(new URL(input).host)
        ? w.s3.fetch(input, init)
        : github(input, init)) as never);
    await signIn(browser);
    const key = async (scopes: Scopes): Promise<string> => {
      const page = await (await browser.request("/dashboard")).text();
      const created = await browser.post("/dashboard/api-keys", [
        ["csrf", hiddenField(page, "csrf")],
        ["name", "ci"],
        ["intent", "create"],
        ...scopes.map((scope): [string, string] => ["scope", scope]),
      ]);
      const match = /readonly value="(mxk_[A-Za-z0-9_-]{43})"/.exec(await created.text());
      if (!match?.[1]) throw new Error("no new key on the page");
      return match[1];
    };
    const full = await key(BOTH);
    const call = async (path: string, init: RequestInit = {}, as = full) => {
      const headers: Record<string, string> = {
        ...(init.headers as Record<string, string>),
        authorization: `Bearer ${as}`,
      };
      if (init.body) headers["content-type"] = "application/json";
      const response = await browser.request(`/api/v1${path}`, { ...init, headers });
      return { status: response.status, body: (await response.json()) as Json };
    };
    const userId = `gh-${user.id}`;
    const app = await resolveAppContext(env, {});
    const connect = async (settings: typeof SETTINGS & { publicBaseUrl?: string }) => {
      w.settings.set(userId, settings);
      await app?.accounts.saveR2Settings(userId, settings);
    };
    /** Outputs of a job that ran before the library existed. */
    const seed = async (jobId: string, name: string, body = name, bucket = SETTINGS.bucket) =>
      w.s3.seed(`${bucket}/${await accountFolder(userId, "multix")}/${jobId}/${name}`, body);
    const scan = async (dryRun = false) => {
      const started = await call("/library/backfill", {
        method: "POST",
        body: JSON.stringify({ dry_run: dryRun }),
      });
      await w.settle(userId);
      return started;
    };
    return { browser, call, key, connect, seed, scan, userId };
  };
  return { ...w, env, account, a: await account({ id: 1, login: "octocat" }) };
}
