import { afterEach, describe, expect, it, vi } from "vitest";
import { hashPassword, writeLocalCredential } from "../src/accounts/local-auth.js";
import { PASSWORD_LINK_TTL_SECONDS } from "../src/accounts/password-link.js";
import { SESSION_COOKIE } from "../src/auth/signed-cookies.js";
import type { WorkerEnv } from "../src/config.js";
import { mockFetch } from "./helpers.js";
import { type Browser, ORIGIN, newBrowser, oauthEnv } from "./oauth-harness.js";

const BOOTSTRAP_TOKEN = "bootstrap-token-0123456789abcdef-0123456789";
const PASSWORD = "correct horse battery staple";
const OWNER = { owner_email: "owner@example.com", owner_external_id: "tose-user-42" };

type Json = Record<string, unknown>;

function localEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return oauthEnv({
    MULTIX_LOCAL_AUTH: "true",
    MULTIX_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
    GITHUB_CLIENT_ID: undefined,
    GITHUB_CLIENT_SECRET: undefined,
    ...overrides,
  });
}

async function claim(browser: Browser): Promise<Json> {
  const response = await browser.request("/api/v1/bootstrap/claim", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP_TOKEN}` },
    body: JSON.stringify(OWNER),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Json;
}

function tokenOf(link: unknown): string {
  return new URL(String(link)).searchParams.get("token") ?? "";
}

function setPassword(
  browser: Browser,
  token: string,
  fields: Record<string, string> = {},
  origin = ORIGIN,
): Promise<Response> {
  return browser.post(
    "/dashboard/set-password",
    { token, username: "alice", password: PASSWORD, confirm: PASSWORD, ...fields },
    origin,
  );
}

function login(browser: Browser, username: string, password: string): Promise<Response> {
  return browser.post("/dashboard/login", { username, password, return_to: "/dashboard" });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("set-password link from the owner claim", () => {
  it("lets the claimed owner choose a password once and then sign in", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const result = await claim(browser);
    const token = tokenOf(result.set_password_url);

    // Before: the owner cannot sign in.
    expect((await login(browser, "owner", PASSWORD)).status).toBe(401);

    const page = await browser.request(`/dashboard/set-password?token=${token}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain('action="/dashboard/set-password"');
    expect(html).toContain('value="owner"'); // the claimed account's login, pre-filled

    const done = await setPassword(browser, token);
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toBe("/dashboard");
    expect(done.headers.get("set-cookie")).toBeTruthy();
    const dashboard = await browser.request("/dashboard");
    expect(dashboard.status).toBe(200);

    expect(await env.ACCOUNTS_KV.get("local-user:alice", { type: "json" })).toMatchObject({
      accountId: result.account_id,
    });
    expect(await env.ACCOUNTS_KV.get("local-password-link")).toBeNull();
    const account = (await env.ACCOUNTS_KV.get(`account:${result.account_id}`, {
      type: "json",
    })) as Json;
    expect(account).toMatchObject({ login: "alice", emails: ["owner@example.com"] });

    // A fresh browser signs in with the new password.
    const other = newBrowser(env, mockFetch().fetch);
    const signedIn = await login(other, "alice", PASSWORD);
    expect(signedIn.status).toBe(303);
    expect(signedIn.headers.get("set-cookie")).toBeTruthy();
  });

  it("works only once, and the claim issues no new link after the password is set", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const token = tokenOf((await claim(browser)).set_password_url);
    expect((await setPassword(browser, token)).status).toBe(303);

    const again = await setPassword(browser, token, {
      username: "mallory",
      password: "x".repeat(12),
      confirm: "x".repeat(12),
    });
    expect(again.status).toBe(404);
    expect((await browser.request(`/dashboard/set-password?token=${token}`)).status).toBe(404);
    expect(await env.ACCOUNTS_KV.get("local-user:mallory")).toBeNull();

    const replay = await claim(browser);
    expect(replay.set_password_url).toBeNull();
    expect(replay.set_password_expires_at).toBeNull();
    expect(await env.ACCOUNTS_KV.get("local-password-link")).toBeNull();
  });

  it("is invalidated when a replayed claim issues a newer link", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const first = tokenOf((await claim(browser)).set_password_url);
    const second = tokenOf((await claim(browser)).set_password_url);
    expect(second).not.toBe(first);
    expect((await setPassword(browser, first)).status).toBe(404);
    expect((await setPassword(browser, second)).status).toBe(303);
  });

  it("expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const result = await claim(browser);
    const token = tokenOf(result.set_password_url);
    const issuedAt = Date.now();
    expect(Date.parse(String(result.set_password_expires_at))).toBe(
      issuedAt + PASSWORD_LINK_TTL_SECONDS * 1000,
    );
    vi.setSystemTime(issuedAt + PASSWORD_LINK_TTL_SECONDS * 1000 + 1);
    expect((await browser.request(`/dashboard/set-password?token=${token}`)).status).toBe(404);
    expect((await setPassword(browser, token)).status).toBe(404);
    expect(await env.ACCOUNTS_KV.get("local-user:alice")).toBeNull();
  });

  it("refuses a wrong or malformed token", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const token = tokenOf((await claim(browser)).set_password_url);
    const flipped = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    for (const bad of ["", "short", flipped, `${token}x`, BOOTSTRAP_TOKEN]) {
      expect((await browser.request(`/dashboard/set-password?token=${bad}`)).status).toBe(404);
      expect((await setPassword(browser, bad)).status).toBe(404);
    }
    expect(await env.ACCOUNTS_KV.get("local-user:alice")).toBeNull();
    // The real link still works afterwards.
    expect((await setPassword(browser, token)).status).toBe(303);
  });

  it("keeps the link on a rejected form and applies the password rules", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const token = tokenOf((await claim(browser)).set_password_url);
    const rejected: Record<string, string>[] = [
      { username: "A" },
      { password: "too-short", confirm: "too-short" },
      { confirm: `${PASSWORD}!` },
    ];
    for (const fields of rejected) {
      const response = await setPassword(browser, token, fields);
      expect(response.status, JSON.stringify(fields)).toBe(400);
      const html = await response.text();
      expect(html).not.toContain(PASSWORD);
    }
    expect((await setPassword(browser, token)).status).toBe(303);
  });

  it("refuses a username another account holds and keeps the link", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const result = await claim(browser);
    const token = tokenOf(result.set_password_url);
    const otherPassword = "another account's password";
    await writeLocalCredential(
      env.ACCOUNTS_KV,
      "bob",
      await hashPassword(otherPassword, "local-someone-else"),
    );

    const taken = await setPassword(browser, token, { username: "bob" });
    expect(taken.status).toBe(409);
    expect(taken.headers.get("set-cookie") ?? "").not.toContain(SESSION_COOKIE);
    expect(await env.ACCOUNTS_KV.get("local-user:bob", { type: "json" })).toMatchObject({
      accountId: "local-someone-else",
    });
    expect(await env.ACCOUNTS_KV.get("local-password-link")).not.toBeNull();

    // The link still works, under a free username.
    expect((await browser.request(`/dashboard/set-password?token=${token}`)).status).toBe(200);
    expect((await setPassword(browser, token)).status).toBe(303);
    expect(await env.ACCOUNTS_KV.get("local-user:alice", { type: "json" })).toMatchObject({
      accountId: result.account_id,
    });
    expect((await login(newBrowser(env, mockFetch().fetch), "bob", otherPassword)).status).toBe(
      401,
    );
  });

  it("accepts only one of two concurrent submissions of the same link", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const result = await claim(browser);
    const token = tokenOf(result.set_password_url);
    const responses = await Promise.all([
      setPassword(browser, token),
      setPassword(browser, token, { username: "mallory" }),
    ]);
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([303, 404]);
    const winner = responses[0].status === 303 ? "alice" : "mallory";
    const loser = winner === "alice" ? "mallory" : "alice";
    expect(await env.ACCOUNTS_KV.get(`local-user:${winner}`, { type: "json" })).toMatchObject({
      accountId: result.account_id,
    });
    expect(await env.ACCOUNTS_KV.get(`local-user:${loser}`)).toBeNull();
    expect(await env.ACCOUNTS_KV.get("local-password-link")).toBeNull();
  });

  it("refuses a cross-origin post without using the link", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const token = tokenOf((await claim(browser)).set_password_url);
    const forged = await setPassword(browser, token, {}, "https://evil.example");
    expect(forged.status).toBe(403);
    expect(await env.ACCOUNTS_KV.get("local-user:alice")).toBeNull();
    expect((await setPassword(browser, token)).status).toBe(303);
  });

  it("does not exist without local sign-in", async () => {
    const browser = newBrowser(oauthEnv(), mockFetch().fetch);
    expect((await browser.request("/dashboard/set-password?token=x")).status).toBe(404);
  });

  it("never logs the link, its token or the password", async () => {
    const lines: string[] = [];
    for (const method of ["log", "warn", "error", "info", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    }
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const stale = tokenOf((await claim(browser)).set_password_url);
    const token = tokenOf((await claim(browser)).set_password_url);
    await setPassword(browser, stale);
    await browser.request(`/dashboard/set-password?token=${token}`);
    await setPassword(browser, token, { password: "too-short", confirm: "too-short" });
    await setPassword(browser, token);
    const output = lines.join("\n");
    expect(output).toContain("owner_password_set");
    expect(output).toContain("password_link_rejected");
    for (const secret of [stale, token, PASSWORD, "too-short", "set-password?token"]) {
      expect(output).not.toContain(secret);
    }
  });

  it("stores only the hash of a live link", async () => {
    const env = localEnv();
    const browser = newBrowser(env, mockFetch().fetch);
    const token = tokenOf((await claim(browser)).set_password_url);
    const stored = String(await env.ACCOUNTS_KV.get("local-password-link"));
    expect(stored).not.toContain(token);
    expect(JSON.parse(stored)).toEqual({
      hash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      accountId: expect.stringMatching(/^local-/),
      expiresAt: expect.any(Number),
    });
  });
});
