import { afterEach, describe, expect, it, vi } from "vitest";
import { openApiDocument } from "../src/api/openapi-document.js";
import type { RateLimiter, WorkerEnv } from "../src/config.js";
import { apiDocsPage } from "../src/pages/api-docs-page.js";
import { mockFetch } from "./helpers.js";
import { type Browser, ORIGIN, newBrowser, oauthEnv } from "./oauth-harness.js";

const BOOTSTRAP_TOKEN = "bootstrap-token-0123456789abcdef-0123456789";
const PASSWORD = "correct horse battery staple";
const CLAIM = "/api/v1/bootstrap/claim";
const OWNER = { owner_email: "Owner@Example.com", owner_external_id: "tose-user-42" };

type Json = Record<string, unknown>;

/** Fixed window per key, like the Workers binding and the server's MemoryRateLimiter. */
function countingLimiter(perWindow: number): RateLimiter {
  const counts = new Map<string, number>();
  return {
    async limit({ key }) {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return { success: count <= perWindow };
    },
  };
}

function localEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return oauthEnv({
    MULTIX_LOCAL_AUTH: "true",
    MULTIX_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
    GITHUB_CLIENT_ID: undefined,
    GITHUB_CLIENT_SECRET: undefined,
    ...overrides,
  });
}

function browserFor(env: WorkerEnv): Browser {
  return newBrowser(env, mockFetch().fetch);
}

function claim(
  browser: Browser,
  body: unknown = OWNER,
  token: string | null = BOOTSTRAP_TOKEN,
  headers: Record<string, string> = {},
): Promise<Response> {
  return browser.request(CLAIM, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function body(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

function kvGet(env: WorkerEnv, key: string): Promise<unknown> {
  return env.ACCOUNTS_KV.get(key, { type: "json" });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/v1/bootstrap/claim availability", () => {
  it("is absent (404) without MULTIX_BOOTSTRAP_TOKEN, as on the Cloudflare deployment", async () => {
    for (const env of [
      oauthEnv(),
      localEnv({ MULTIX_BOOTSTRAP_TOKEN: undefined }),
      localEnv({ MULTIX_BOOTSTRAP_TOKEN: "too-short" }),
      // GitHub sign-in only: the token alone does not enable the route.
      oauthEnv({ MULTIX_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN }),
    ]) {
      const response = await claim(browserFor(env));
      expect(response.status).toBe(404);
      expect(await body(response)).toEqual({ error: { code: "not_found", message: "Not found" } });
      expect(await kvGet(env, "local-setup")).toBeNull();
    }
  });

  it("answers only POST", async () => {
    const response = await browserFor(localEnv()).request(CLAIM, {
      headers: { authorization: `Bearer ${BOOTSTRAP_TOKEN}` },
    });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});

describe("POST /api/v1/bootstrap/claim", () => {
  it("claims the owner once and returns the owner account id", async () => {
    const env = localEnv();
    const browser = browserFor(env);
    const response = await claim(browser);
    expect(response.status).toBe(200);
    const result = await body(response);
    expect(result).toEqual({
      account_id: expect.stringMatching(/^local-[A-Za-z0-9_-]+$/),
      owner_email: "owner@example.com",
      owner_external_id: "tose-user-42",
      claimed_at: expect.any(String),
      set_password_url: expect.stringMatching(
        new RegExp(`^${ORIGIN}/dashboard/set-password\\?token=[A-Za-z0-9_-]{43}$`),
      ),
      set_password_expires_at: expect.any(String),
    });
    expect(new Date(String(result.claimed_at)).toISOString()).toBe(result.claimed_at);

    const account = (await kvGet(env, `account:${result.account_id}`)) as Json;
    expect(account).toMatchObject({ id: result.account_id, emails: ["owner@example.com"] });
    expect(await kvGet(env, "local-setup")).toMatchObject({
      accountId: result.account_id,
      owner: { email: "owner@example.com", externalId: "tose-user-42" },
    });
  });

  it("returns the same result when the same owner repeats the claim", async () => {
    const browser = browserFor(localEnv());
    const {
      set_password_url: firstLink,
      set_password_expires_at: _a,
      ...first
    } = await body(await claim(browser));
    const again = await claim(browser, { ...OWNER, owner_email: " OWNER@example.COM " });
    expect(again.status).toBe(200);
    const {
      set_password_url: secondLink,
      set_password_expires_at: _b,
      ...rest
    } = await body(again);
    expect(rest).toEqual(first);
    // Each claim re-issues the one-time link (tested in set-password-link.test.ts).
    expect(secondLink).not.toBe(firstLink);
  });

  it("refuses a different owner with 409 already_claimed", async () => {
    const env = localEnv();
    const browser = browserFor(env);
    const first = await body(await claim(browser));
    for (const other of [
      { ...OWNER, owner_email: "someone@example.com" },
      { ...OWNER, owner_external_id: "tose-user-43" },
      { owner_email: OWNER.owner_email },
    ]) {
      const response = await claim(browser, other);
      expect(response.status).toBe(409);
      expect(await body(response)).toEqual({
        error: { code: "already_claimed", message: "This server already has an owner" },
      });
    }
    expect(await kvGet(env, "local-setup")).toMatchObject({ accountId: first.account_id });
  });

  it("closes the one-time setup: the token no longer opens /dashboard/setup", async () => {
    const env = localEnv();
    const browser = browserFor(env);
    expect((await browser.request("/dashboard/setup")).status).toBe(200);
    expect((await claim(browser)).status).toBe(200);
    expect((await browser.request("/dashboard/setup")).status).toBe(404);
    const setup = await browser.post("/dashboard/setup", {
      token: BOOTSTRAP_TOKEN,
      username: "intruder",
      password: PASSWORD,
      confirm: PASSWORD,
    });
    expect(setup.status).toBe(404);
    expect(await kvGet(env, "local-user:intruder")).toBeNull();
  });

  it("answers 409 when the admin was already created through /dashboard/setup", async () => {
    const browser = browserFor(localEnv());
    const setup = await browser.post("/dashboard/setup", {
      token: BOOTSTRAP_TOKEN,
      username: "admin",
      password: PASSWORD,
      confirm: PASSWORD,
    });
    expect(setup.status).toBe(303);
    const response = await claim(browser);
    expect(response.status).toBe(409);
    expect(await body(response)).toMatchObject({ error: { code: "already_claimed" } });
  });

  it("lets exactly one of two concurrent claims by different owners win", async () => {
    const env = localEnv();
    const browser = browserFor(env);
    const [a, b] = await Promise.all([
      claim(browser, { owner_email: "a@example.com" }),
      claim(browser, { owner_email: "b@example.com" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const accounts = (await env.ACCOUNTS_KV.list({ prefix: "account:" })).keys;
    expect(accounts).toHaveLength(1);
  });

  it("lets exactly one of a concurrent form setup and claim create the owner", async () => {
    const env = localEnv();
    const browser = browserFor(env);
    // Fire the claim while the form, past its checks, is writing the admin's
    // account, and give it time to finish before the form goes on.
    let claimed: Promise<Response> | undefined;
    const put = env.ACCOUNTS_KV.put.bind(env.ACCOUNTS_KV);
    vi.spyOn(env.ACCOUNTS_KV, "put").mockImplementation(async (key, ...rest) => {
      if (!claimed && key.startsWith("account:")) {
        claimed = claim(browser);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return put(key, ...rest);
    });
    const setup = await browser.post("/dashboard/setup", {
      token: BOOTSTRAP_TOKEN,
      username: "admin",
      password: PASSWORD,
      confirm: PASSWORD,
    });
    expect(claimed).toBeDefined();
    const claimResponse = await (claimed as Promise<Response>);
    expect(setup.status).toBe(303);
    expect(claimResponse.status).toBe(409);
    expect(await body(claimResponse)).toMatchObject({ error: { code: "already_claimed" } });

    const accounts = (await env.ACCOUNTS_KV.list({ prefix: "account:" })).keys;
    expect(accounts).toHaveLength(1);
    const ownerId = accounts[0]?.name.slice("account:".length);
    const record = (await kvGet(env, "local-setup")) as Json;
    expect(record.accountId).toBe(ownerId);
    expect(record.owner).toBeUndefined();
    expect(await kvGet(env, "local-user:admin")).toMatchObject({ accountId: ownerId });
  });

  it("rejects a missing or wrong token without changing anything", async () => {
    const env = localEnv();
    const browser = browserFor(env);
    for (const token of [null, "", "x", `${BOOTSTRAP_TOKEN}x`, BOOTSTRAP_TOKEN.toUpperCase()]) {
      const response = await claim(browser, OWNER, token);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("Bearer");
      expect(await body(response)).toMatchObject({ error: { code: "unauthorized" } });
    }
    // A token the server generated (for /dashboard/setup) does not work here either.
    const generated = "generated-token-abcdefghijklmnopqrstuvwxyz012345";
    const { storeBootstrapTokenHash } = await import("../src/accounts/local-auth.js");
    await storeBootstrapTokenHash(env.ACCOUNTS_KV, generated);
    expect((await claim(browser, OWNER, generated)).status).toBe(401);
    expect(await kvGet(env, "local-setup")).toBeNull();
  });

  it("rate limits attempts per client IP", async () => {
    const env = localEnv({ AUTH_RATE_LIMITER: countingLimiter(3) });
    const browser = browserFor(env);
    const attacker = { "cf-connecting-ip": "203.0.113.7" };
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await claim(browser, OWNER, `wrong-${i}`, attacker)).status);
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
    // Another address is not affected.
    const ok = await claim(browser, OWNER, BOOTSTRAP_TOKEN, { "cf-connecting-ip": "198.51.100.1" });
    expect(ok.status).toBe(200);
  });

  it("answers 429 to a limited address even with the correct token", async () => {
    const env = localEnv({ AUTH_RATE_LIMITER: countingLimiter(2) });
    const browser = browserFor(env);
    const attacker = { "cf-connecting-ip": "203.0.113.8" };
    for (let i = 0; i < 2; i++) {
      expect((await claim(browser, OWNER, `wrong-${i}`, attacker)).status).toBe(401);
    }
    const limited = await claim(browser, OWNER, BOOTSTRAP_TOKEN, attacker);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(await body(limited)).toMatchObject({ error: { code: "rate_limited" } });
    expect(await kvGet(env, "local-setup")).toBeNull();
  });

  it("validates the owner fields", async () => {
    const browser = browserFor(localEnv());
    for (const bad of [
      {},
      { owner_email: "" },
      { owner_email: "not-an-email" },
      { owner_email: 42 },
      { owner_external_id: "has space" },
      { owner_external_id: "x".repeat(257) },
      { owner_email: `${"a".repeat(250)}@example.com` },
    ]) {
      const response = await claim(browser, bad);
      expect(response.status, JSON.stringify(bad)).toBe(400);
      expect(await body(response)).toMatchObject({ error: { code: "bad_request" } });
    }
    const wrongType = await browser.request(CLAIM, {
      method: "POST",
      headers: { authorization: `Bearer ${BOOTSTRAP_TOKEN}`, "content-type": "text/plain" },
      body: JSON.stringify(OWNER),
    });
    expect(wrongType.status).toBe(415);
    // Only an external id is enough.
    const ok = await claim(browser, { owner_external_id: "tose-user-42" });
    expect(await body(ok)).toMatchObject({ owner_email: null, owner_external_id: "tose-user-42" });
  });

  it("never logs the token or the owner's identity", async () => {
    const lines: string[] = [];
    for (const method of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    }
    const browser = browserFor(localEnv());
    await claim(browser, OWNER, "wrong-token-value-0123456789abcdef");
    await claim(browser);
    await claim(browser, { owner_email: "someone@example.com" });
    const output = lines.join("\n");
    expect(output).toContain("bootstrap_owner_claimed");
    for (const secret of [
      BOOTSTRAP_TOKEN,
      "wrong-token-value",
      "owner@example.com",
      "tose-user-42",
      "someone@example.com",
    ]) {
      expect(output).not.toContain(secret);
    }
  });
});

describe("documentation of the claim", () => {
  it("documents the route with the bootstrap token, not an API key", () => {
    const doc = openApiDocument(ORIGIN) as Json;
    const paths = doc.paths as Record<string, Record<string, Json>>;
    const post = paths["/bootstrap/claim"]?.post;
    expect(post?.security).toEqual([{ bootstrapToken: [] }]);
    expect(Object.keys(post?.responses as Json)).toEqual(
      expect.arrayContaining(["200", "401", "404", "409", "429"]),
    );
    const page = apiDocsPage(ORIGIN);
    expect(page).toContain("/api/v1/bootstrap/claim");
    expect(page).toContain("Bearer $MULTIX_BOOTSTRAP_TOKEN");
  });
});
