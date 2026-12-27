import { describe, expect, it } from "vitest";
import { API_KEY_SCOPES, DEFAULT_API_KEY_SCOPES } from "../src/accounts/api-key-scopes.js";
import { ApiKeyStore } from "../src/accounts/api-key-store.js";
import { openApiDocument } from "../src/api/openapi-document.js";
import type { EventHub } from "../src/events/event-hub.js";
import { jobEvents } from "../src/events/job-events.js";
import { fakeEventsNamespace, fakeNamespace, fakeQuotaNamespace } from "./fake-job-bindings.js";
import { fakeKv } from "./fake-kv.js";
import { jsonResponse, route } from "./helpers.js";
import {
  type Browser,
  ORIGIN,
  githubFetch,
  hiddenField,
  newBrowser,
  oauthEnv,
  signIn,
} from "./oauth-harness.js";
import { fakeRegistries } from "./skills-helpers.js";

const OCTOCAT = { id: 1, login: "octocat" };

/**
 * DNS-over-HTTPS answers for callback checks: `private.example.com` resolves
 * to 10.0.0.1, `dnsfail.example.com` fails (SERVFAIL), any other name to a
 * public address.
 */
const dns = route("GET", /^https:\/\/cloudflare-dns\.com\/dns-query\?/, (call) => {
  const url = new URL(call.url);
  const name = url.searchParams.get("name");
  if (name === "dnsfail.example.com") return jsonResponse({ Status: 2 });
  if (url.searchParams.get("type") !== "A") return jsonResponse({ Status: 0, Answer: [] });
  const data = name === "private.example.com" ? "10.0.0.1" : "93.184.216.34";
  return jsonResponse({ Status: 0, Answer: [{ type: 1, data }] });
});

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;

const body = (response: Response): Promise<Json> => response.json();
const GEMINI_KEY = "AIza-gemini-secret-value-1234";
const OPENAI_KEY = "sk-openai-secret-value-123456";

/** Sign in, create an API key from the dashboard and read it from the one-time display. */
async function createApiKey(
  browser: Browser,
  name = "ci",
  scopes: readonly string[] = DEFAULT_API_KEY_SCOPES,
): Promise<string> {
  const dashboard = await (await browser.request("/dashboard")).text();
  const created = await browser.post("/dashboard/api-keys", [
    ["csrf", hiddenField(dashboard, "csrf")],
    ["name", name],
    ["intent", "create"],
    ...scopes.map((scope): [string, string] => ["scope", scope]),
  ]);
  expect(created.status).toBe(200);
  const page = await created.text();
  expect(page).toContain('aria-label="Copy New API key"');
  const match = /id="new-api-key-value" readonly value="(mxk_[A-Za-z0-9_-]{43})"/.exec(page);
  if (!match?.[1]) throw new Error("no new key on the page");
  return match[1];
}

function api(browser: Browser, key: string | undefined, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (key) headers.set("authorization", `Bearer ${key}`);
  if (init.body) headers.set("content-type", "application/json");
  return browser.request(`/api/v1${path}`, { ...init, headers });
}

async function signedInBrowser(overrides = {}) {
  const env = oauthEnv(overrides);
  const browser = newBrowser(env, githubFetch(OCTOCAT, dns).fetch);
  await signIn(browser);
  return { env, browser };
}

describe("REST API keys", () => {
  it("shows a new key once, stores only its hash, and lists it without the value", async () => {
    const { env, browser } = await signedInBrowser();
    const key = await createApiKey(browser, "laptop");
    const kv = JSON.stringify([
      ...(env.ACCOUNTS_KV as unknown as { dump(): Map<string, unknown> }).dump(),
    ]);
    expect(kv).not.toContain(key);
    const dashboard = await (await browser.request("/dashboard")).text();
    expect(dashboard).toContain("laptop");
    expect(dashboard).not.toContain(key);

    const list = await body(await api(browser, key, "/api-keys"));
    expect(list.api_keys).toHaveLength(1);
    expect(list.api_keys[0]).toMatchObject({ name: "laptop", prefix: key.slice(0, 12) });
    expect(JSON.stringify(list)).not.toContain(key);
  });

  it("rejects missing, malformed and revoked keys", async () => {
    const { browser } = await signedInBrowser();
    expect((await api(browser, undefined, "/me")).status).toBe(401);
    expect((await api(browser, "mxk_not-a-real-key", "/me")).status).toBe(401);
    const key = await createApiKey(browser);
    const me = await api(browser, key, "/me");
    expect(me.status).toBe(200);
    const me1 = await body(me);
    expect(me1).toMatchObject({ id: "gh-1", login: "octocat" });

    const revoked = await api(browser, key, `/api-keys/${me1.api_key_id}`, { method: "DELETE" });
    expect(revoked.status).toBe(200);
    const after = await api(browser, key, "/me");
    expect(after.status).toBe(401);
    expect(await after.json()).toMatchObject({ error: { code: "unauthorized" } });
  });

  it("revokes from the dashboard and stops a key whose account left the allowlist", async () => {
    const { env, browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    env.MULTIX_ALLOWED_USERS = "someone-else";
    expect((await api(browser, key, "/me")).status).toBe(403);
  });

  it("keeps every key listed when keys are created at the same time", async () => {
    const store = new ApiKeyStore(fakeKv());
    const created = await Promise.all(
      ["a", "b", "c"].map((name) => store.create("gh-1", name, ["jobs"])),
    );
    expect((await store.list("gh-1")).map((r) => r.name).sort()).toEqual(["a", "b", "c"]);
    expect(await store.list("gh-12")).toEqual([]);
    expect(await store.revoke("gh-2", created[0]?.record.id ?? "")).toBe(false);
    expect(await store.revoke("gh-1", created[0]?.record.id ?? "")).toBe(true);
    expect(await store.verify(created[0]?.key ?? "")).toBeNull();
    expect(await store.verify(created[1]?.key ?? "")).toMatchObject({
      userId: "gh-1",
      scopes: ["jobs"],
    });
  });

  it("offers scopes when creating a key, with workflow authorization unticked", async () => {
    const { browser } = await signedInBrowser();
    const dashboard = await (await browser.request("/dashboard")).text();
    expect(dashboard).toContain('name="scope" value="jobs" checked');
    expect(dashboard).toContain('name="scope" value="workflows:authorize">');
    const create = (scopes: string[]) =>
      browser.post("/dashboard/api-keys", [
        ["csrf", hiddenField(dashboard, "csrf")],
        ["name", "ci"],
        ["intent", "create"],
        ...scopes.map((scope): [string, string] => ["scope", scope]),
      ]);
    expect((await create([])).headers.get("location")).toContain("api-key-invalid-scopes");
    expect((await create(["jobs", "admin"])).headers.get("location")).toContain(
      "api-key-invalid-scopes",
    );
    const key = await createApiKey(browser, "runner", ["jobs"]);
    const me = await body(await api(browser, key, "/me"));
    expect(me.api_key_scopes).toEqual(["jobs"]);
    const list = await (await browser.request("/dashboard")).text();
    expect(list).toMatch(/runner<\/strong>[\s\S]*Scopes: <span class="mono">jobs<\/span>/);
  });

  it("lets the owner expand and reduce the same key through the dashboard only", async () => {
    const { env, browser } = await signedInBrowser();
    const key = await createApiKey(browser, "runner", ["jobs"]);
    const store = new ApiKeyStore(env.ACCOUNTS_KV);
    const [record] = await store.list("gh-1");
    if (!record) throw new Error("missing key");
    const page = await (await browser.request("/dashboard")).text();
    expect(page).toContain('name="original_scopes" value="jobs"');
    expect(page).toContain('value="update-scopes"');
    const csrf = hiddenField(page, "csrf");
    const signedOut = newBrowser(env, githubFetch(OCTOCAT).fetch);
    const withoutSession = await signedOut.request("/dashboard/api-keys", {
      method: "POST",
      headers: { origin: ORIGIN, authorization: `Bearer ${key}` },
      body: new URLSearchParams({
        csrf,
        id: record.id,
        intent: "update-scopes",
        original_scopes: "jobs",
        scope: "account",
      }),
    });
    expect(withoutSession.headers.get("location")).toBe("/dashboard");
    const edit = (original: string, scopes: readonly string[], token = csrf, id = record.id) =>
      browser.post("/dashboard/api-keys", [
        ["csrf", token],
        ["id", id],
        ["intent", "update-scopes"],
        ["original_scopes", original],
        ...scopes.map((s): [string, string] => ["scope", s]),
      ]);
    expect((await edit("jobs", ["account"], "bad")).status).toBe(403);
    for (const scopes of [[], ["jobs", "fake"]]) {
      expect((await edit("jobs", scopes)).headers.get("location")).toContain(
        "api-key-invalid-scopes",
      );
    }
    const foreign = await store.create("gh-2", "other", ["jobs"]);
    expect(
      (await edit("jobs", ["account"], csrf, foreign.record.id)).headers.get("location"),
    ).toContain("api-key-not-found");
    expect((await store.verify(foreign.key))?.scopes).toEqual(["jobs"]);
    expect((await api(browser, key, "/api-keys")).status).toBe(403);
    expect((await edit("jobs", API_KEY_SCOPES)).headers.get("location")).toContain(
      "api-key-scopes-updated",
    );
    expect(await store.list("gh-1")).toEqual([{ ...record, scopes: API_KEY_SCOPES }]);
    expect(await body(await api(browser, key, "/me"))).toMatchObject({
      api_key_id: record.id,
      api_key_scopes: API_KEY_SCOPES,
    });
    expect((await api(browser, key, "/api-keys")).status).toBe(200);
    const patch = await api(signedOut, key, `/api-keys/${record.id}`, {
      method: "PATCH",
      body: JSON.stringify({ scopes: ["jobs"] }),
    });
    expect(patch.status).toBe(405);
    expect((await edit("jobs", ["jobs"])).headers.get("location")).toContain(
      "api-key-scopes-stale",
    );
    const after = await (await browser.request("/dashboard")).text();
    expect(after).not.toContain(key);
    expect(after).not.toContain(record.hash);
    expect(after).toContain('name="scope" value="library:write" checked');
    expect(
      (await edit(API_KEY_SCOPES.join(","), ["jobs", "jobs"])).headers.get("location"),
    ).toContain("api-key-scopes-updated");
    expect((await api(browser, key, "/api-keys")).status).toBe(403);
    expect(await store.revoke("gh-1", record.id)).toBe(true);
    expect((await edit("jobs", API_KEY_SCOPES)).headers.get("location")).toContain(
      "api-key-not-found",
    );
    expect(await store.verify(key)).toBeNull();
  });

  it("does not grant access from a stale record after revocation or a dangling lookup", async () => {
    const kv = fakeKv();
    const store = new ApiKeyStore(kv);
    const { key, record } = await store.create("gh-1", "runner", ["jobs"]);
    const path = `apikeys:gh-1:${record.id}`;
    await kv.delete(path);
    expect(await store.verify(key)).toBeNull();
    await kv.put(path, JSON.stringify(record), { metadata: record });
    await store.revoke("gh-1", record.id);
    // A concurrent edit may finish writing its account record after the revoke.
    await kv.put(path, JSON.stringify(record), { metadata: record });
    expect(await store.updateScopes("gh-1", record.id, "jobs", ["account"])).toBe("not-found");
    expect(await store.verify(key)).toBeNull();
  });

  it("refuses routes outside a key's scopes but lets a key revoke itself", async () => {
    const { browser } = await signedInBrowser();
    const key = await createApiKey(browser, "runner", ["jobs"]);
    const refused = await api(browser, key, "/provider-keys");
    expect(refused.status).toBe(403);
    expect(refused.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
    expect(refused.headers.get("www-authenticate")).toContain('scope="account"');
    expect(await refused.json()).toMatchObject({ error: { code: "insufficient_scope" } });
    expect((await api(browser, key, "/skills")).status).toBe(403);
    expect((await api(browser, key, "/workflow-runs")).status).toBe(403);
    expect((await api(browser, key, "/catalog")).status).toBe(200);

    const other = await createApiKey(browser, "other", ["skills"]);
    const { api_key_id: otherId } = await body(await api(browser, other, "/me"));
    expect((await api(browser, key, `/api-keys/${otherId}`, { method: "DELETE" })).status).toBe(
      403,
    );
    const { api_key_id: ownId } = await body(await api(browser, key, "/me"));
    expect((await api(browser, key, `/api-keys/${ownId}`, { method: "DELETE" })).status).toBe(200);
    expect((await api(browser, key, "/me")).status).toBe(401);
  });

  it("gives a key created before scopes every scope except workflow authorization", async () => {
    const { env, browser } = await signedInBrowser();
    const kv = env.ACCOUNTS_KV as KVNamespace;
    const { key, record } = await new ApiKeyStore(kv).create("gh-1", "old", ["account"]);
    // The two entries as they were written before keys had scopes.
    const { scopes: _dropped, ...legacy } = record;
    await kv.put(`apikeys:gh-1:${record.id}`, JSON.stringify(legacy), { metadata: legacy });
    await kv.put(`apikey:${record.hash}`, JSON.stringify({ userId: "gh-1", id: record.id }));

    const me = await body(await api(browser, key, "/me"));
    expect(me.api_key_scopes).toEqual(["account", "jobs", "skills", "workflows"]);
    const listed = await body(await api(browser, key, "/api-keys"));
    expect(listed.api_keys[0].scopes).toEqual(["account", "jobs", "skills", "workflows"]);
    const authorize = await api(browser, key, "/workflow-authorizations", {
      method: "POST",
      body: JSON.stringify({ uri: "skill://private/x/SKILL.md", revision: 1, digest: "x" }),
    });
    expect(authorize.status).toBe(403);
    expect(await authorize.json()).toMatchObject({ error: { code: "insufficient_scope" } });
    const store = new ApiKeyStore(kv);
    expect(
      await store.updateScopes("gh-1", record.id, DEFAULT_API_KEY_SCOPES.join(","), [
        "library:read",
      ]),
    ).toBe("updated");
    expect((await store.verify(key))?.scopes).toEqual(["library:read"]);
  });

  it("says so when a dashboard revoke matches no key", async () => {
    const { browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    const { api_key_id: id } = await body(await api(browser, key, "/me"));
    const dashboard = await (await browser.request("/dashboard")).text();
    const revoke = (keyId: string) =>
      browser.post("/dashboard/api-keys", {
        csrf: hiddenField(dashboard, "csrf"),
        intent: "revoke",
        id: keyId,
      });
    expect((await revoke("no-such-key")).headers.get("location")).toContain("api-key-not-found");
    expect((await revoke(id)).headers.get("location")).toContain("api-key-revoked");
    expect((await api(browser, key, "/me")).status).toBe(401);
  });
});

describe("REST API account endpoints", () => {
  it("sets provider keys in bulk, never returns values, and validates before writing", async () => {
    const { env, browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    const patch = (keys: Record<string, unknown>) =>
      api(browser, key, "/provider-keys", { method: "PATCH", body: JSON.stringify({ keys }) });

    const saved = await patch({ GEMINI_API_KEY: GEMINI_KEY, OPENAI_API_KEY: OPENAI_KEY });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      saved: ["GEMINI_API_KEY", "OPENAI_API_KEY"],
      removed: [],
    });

    const bad = await patch({ GEMINI_API_KEY: null, NOT_A_KEY: "x" });
    expect(bad.status).toBe(400);
    const badBody = await bad.text();
    expect(badBody).toContain("NOT_A_KEY");
    const spaced = await patch({ OPENAI_API_KEY: "has spaces in it" });
    expect(spaced.status).toBe(400);
    expect(await spaced.text()).not.toContain("has spaces");

    const list = await body(await api(browser, key, "/provider-keys"));
    const status = Object.fromEntries(
      list.keys.map((k: { name: string; set: boolean }) => [k.name, k.set]),
    );
    // The rejected PATCH removed nothing.
    expect(status).toMatchObject({ GEMINI_API_KEY: true, OPENAI_API_KEY: true });
    expect(JSON.stringify(list)).not.toContain(GEMINI_KEY);

    expect(
      (await api(browser, key, "/provider-keys/OPENAI_API_KEY", { method: "DELETE" })).status,
    ).toBe(200);
    const one = await api(browser, key, "/provider-keys/OPENAI_API_KEY", {
      method: "PUT",
      body: JSON.stringify({ value: OPENAI_KEY }),
    });
    expect(await one.json()).toEqual({ saved: ["OPENAI_API_KEY"], removed: [] });

    const stored = JSON.stringify([
      ...(env.ACCOUNTS_KV as unknown as { dump(): Map<string, unknown> }).dump(),
    ]);
    expect(stored).not.toContain(GEMINI_KEY);
    expect(stored).not.toContain(OPENAI_KEY);
  });

  it("needs a JSON body and reports storage validation without echoing values", async () => {
    const { browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    const form = await browser.request("/api/v1/storage", {
      method: "PUT",
      headers: { authorization: `Bearer ${key}`, "content-type": "text/plain" },
      body: "x",
    });
    expect(form.status).toBe(415);
    const invalid = await api(browser, key, "/storage", {
      method: "PUT",
      body: JSON.stringify({
        account_id: "nothex",
        access_key_id: "AKIA-secret-ish-value",
        secret_access_key: "very-secret-value-0000",
        bucket: "b",
      }),
    });
    expect(invalid.status).toBe(400);
    const text = await invalid.text();
    expect(text).toContain("account_id");
    expect(text).not.toContain("very-secret-value-0000");
    const badPrefix = await api(browser, key, "/storage", {
      method: "PUT",
      body: JSON.stringify({
        account_id: "0123456789abcdef0123456789abcdef",
        access_key_id: "AKIDEXAMPLE0123456789",
        secret_access_key: "very-secret-value-0000",
        bucket: "my-bucket",
        prefix: "out/../etc",
      }),
    });
    expect(badPrefix.status).toBe(400);
    expect(await badPrefix.text()).toContain("prefix may only use");
    expect(await body(await api(browser, key, "/storage"))).toEqual({ configured: false });
  });

  it("saves an S3-compatible endpoint and reports it without credentials", async () => {
    const ok = () => new Response(null, { status: 200 });
    const env = oauthEnv({ MULTIX_OUTPUT_LINK_MAX_SECONDS: "7200" });
    const fetcher = githubFetch(
      OCTOCAT,
      dns,
      route("GET", /^https:\/\/my-bucket\.store\.example\.com\/\?list-type=2/, ok),
      route("PUT", /^https:\/\/my-bucket\.store\.example\.com\/out\/\.multix-probe-/, ok),
      route("DELETE", /^https:\/\/my-bucket\.store\.example\.com\/out\/\.multix-probe-/, ok),
    );
    const browser = newBrowser(env, fetcher.fetch);
    await signIn(browser);
    const key = await createApiKey(browser);
    const input = {
      endpoint: "https://store.example.com",
      region: "auto",
      addressing: "virtual",
      access_key_id: "AKIDEXAMPLE0123456789",
      secret_access_key: "very-secret-value-0000",
      bucket: "my-bucket",
      prefix: "out",
      link_expiry_seconds: 86_400,
    };
    const saved = await api(browser, key, "/storage", {
      method: "PUT",
      body: JSON.stringify(input),
    });
    expect(saved.status).toBe(200);
    const expected = {
      configured: true,
      provider: "s3",
      account_id: null,
      endpoint: "https://store.example.com",
      region: "auto",
      addressing: "virtual",
      bucket: "my-bucket",
      public_base_url: null,
      prefix: "out",
      // The operator cap (2 hours) is lower than the account's choice (1 day).
      link_expiry_seconds: 7_200,
    };
    expect(await saved.json()).toEqual(expected);
    expect(await body(await api(browser, key, "/storage"))).toEqual(expected);
    expect(JSON.stringify(fetcher.calls)).not.toContain("very-secret-value-0000");

    const privateEndpoint = await api(browser, key, "/storage", {
      method: "PUT",
      body: JSON.stringify({
        ...input,
        endpoint: "https://private.example.com",
        addressing: "path",
      }),
    });
    expect(privateEndpoint.status).toBe(422);
    expect(await privateEndpoint.text()).toContain("endpoint-not-public");
    const both = await api(browser, key, "/storage", {
      method: "PUT",
      body: JSON.stringify({ ...input, account_id: "0123456789abcdef0123456789abcdef" }),
    });
    expect(both.status).toBe(400);
    expect(await both.text()).toContain("not both");
    const expiry = await api(browser, key, "/storage", {
      method: "PUT",
      body: JSON.stringify({ ...input, link_expiry_seconds: true }),
    });
    expect(expiry.status).toBe(400);
    expect(await expiry.text()).toContain("link_expiry_seconds");
    // Failed attempts left the saved settings alone.
    expect(await body(await api(browser, key, "/storage"))).toEqual(expected);
  });

  it("answers unknown paths and wrong methods with JSON errors", async () => {
    const { browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    const missing = await api(browser, key, "/nope");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "not_found" } });
    const wrong = await api(browser, key, "/me", { method: "POST" });
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("GET");
  });
});

describe("REST API jobs", () => {
  it("estimates a Kling reference draft and refuses expired conversion or an insufficient cap without a job", async () => {
    const { namespace, specs } = fakeNamespace();
    const { browser } = await signedInBrowser({
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    });
    const key = await createApiKey(browser);
    const post = (op: string, input: object, extra: object) =>
      api(browser, key, "/jobs", {
        method: "POST",
        body: JSON.stringify({
          command: "fal run",
          args: [`kling/v4.5-preview/${op}`],
          options: { input: JSON.stringify(input) },
          ...extra,
        }),
      });
    const ref = {
      prompt: "@image_1 walks",
      image_urls: ["https://example.invalid/a.png"],
      resolution: "480p",
    };
    const quote = await post("reference-to-video", ref, { estimate: true, max_cost_usd: 0.66 });
    expect(await body(quote)).toMatchObject({ estimate: { high_usd: 0.66 }, budget: { ok: true } });
    const denied = await post("reference-to-video", ref, { max_cost_usd: 0.65 });
    expect((await body(denied)).error.message).toMatch(/exceeds max_cost_usd/);
    const expired = await post(
      "draft-to-video",
      { draft_id: "d", draft_expires_at: 1 },
      { max_cost_usd: 10 },
    );
    expect((await body(expired)).error.message).toMatch(/expired/);
    expect(specs.size).toBe(0);
  });
  it("runs a CLI command with the account's keys and scrubs them from the output", async () => {
    const { namespace, specs } = fakeNamespace();
    const { browser } = await signedInBrowser({
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    });
    const key = await createApiKey(browser);
    await api(browser, key, "/provider-keys", {
      method: "PATCH",
      body: JSON.stringify({ keys: { GEMINI_API_KEY: GEMINI_KEY } }),
    });
    const catalog = await body(await api(browser, key, "/catalog?group=gemini"));
    expect(catalog.has_keys).toBe(true);
    const speech = await body(await api(browser, key, "/catalog?task=speech&group=gemini"));
    expect(speech.commands).toEqual([
      expect.objectContaining({ command: "gemini generate-speech" }),
    ]);
    const model = await body(await api(browser, key, "/catalog?model=elevenlabs/tts/eleven-v4"));
    expect(model.verified.inputs.text.required).toBe(true);
    expect((await api(browser, key, "/catalog?task=telepathy")).status).toBe(400);
    expect((await api(browser, key, "/catalog?model=bad%20id")).status).toBe(400);

    const run = await api(browser, key, "/jobs", {
      method: "POST",
      body: JSON.stringify({ command: "gemini generate", options: { prompt: "a cat" } }),
    });
    expect(run.status).toBe(200);
    const job = await body(run);
    expect(job).toMatchObject({ status: "succeeded", stdout: "key=[redacted]" });
    expect(specs.get(job.job_id)?.env).toEqual({ GEMINI_API_KEY: GEMINI_KEY });

    const status = await api(browser, key, `/jobs/${job.job_id}`);
    expect(status.status).toBe(200);
    expect((await body(status)).status).toBe("succeeded");

    const bad = await api(browser, key, "/jobs", {
      method: "POST",
      body: JSON.stringify({ command: "gemini generate", wait_seconds: 999 }),
    });
    expect(bad.status).toBe(400);
  });

  it("does not show another account's job", async () => {
    const { namespace } = fakeNamespace();
    const env = oauthEnv({
      MULTIX_ALLOWED_USERS: "octocat,hubot",
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    });
    const owner = newBrowser(env, githubFetch(OCTOCAT, dns).fetch);
    await signIn(owner);
    const ownerKey = await createApiKey(owner);
    const job = await body(
      await api(owner, ownerKey, "/jobs", {
        method: "POST",
        body: JSON.stringify({ command: "gemini generate", options: { prompt: "p" } }),
      }),
    );

    const other = newBrowser(env, githubFetch({ id: 2, login: "hubot" }, dns).fetch);
    await signIn(other);
    const otherKey = await createApiKey(other);
    expect((await api(other, otherKey, `/jobs/${job.job_id}`)).status).toBe(404);
  });

  it("refuses a run the caps cannot bound unless its price is proven within max_cost_usd", async () => {
    const { namespace, specs } = fakeNamespace();
    const { browser } = await signedInBrowser({
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    });
    const key = await createApiKey(browser);
    const falRun = { command: "fal run", args: ["fal-ai/any-model"], options: { input: "{}" } };
    const post = (extra: Record<string, unknown>) =>
      api(browser, key, "/jobs", { method: "POST", body: JSON.stringify({ ...falRun, ...extra }) });

    const missing = await post({});
    expect(missing.status).toBe(400);
    const missingError = (await body(missing)).error;
    expect(missingError.message).toContain("Pass max_cost_usd");
    expect(missingError).toMatchObject({ code: "bad_request", reason: "BUDGET_REQUIRED" });
    const unknown = await post({ max_cost_usd: 1 });
    expect(unknown.status).toBe(400);
    const unknownError = (await body(unknown)).error;
    expect(unknownError.message).toMatch(/^Refusing to run: cost of .* is unknown/);
    expect(unknownError.reason).toBe("BUDGET_UNPROVEN");
    const text = await post({ max_cost_usd: "1" });
    expect(text.status).toBe(400);
    expect((await body(text)).error.message).toBe(
      "max_cost_usd must be a number of USD, at least 0",
    );
    const loose = await post({ cost_policy: "loose" });
    expect(loose.status).toBe(400);
    expect((await body(loose)).error.message).toBe("cost_policy must be strict or estimate");
    expect(specs.size).toBe(0);
  });

  it("checks Muse budgets against the duration passed to the worker", async () => {
    const { namespace, specs } = fakeNamespace();
    const { browser } = await signedInBrowser({
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    });
    const key = await createApiKey(browser);
    const submit = (max: number) =>
      api(browser, key, "/jobs", {
        method: "POST",
        body: JSON.stringify({
          command: "openrouter image-to-video",
          options: { model: "meta/muse-video-2", prompt: "waves", resolution: "720p" },
          inputs: { "ref-image": ["https://cdn.example.com/guide.jpg"] },
          max_cost_usd: max,
        }),
      });
    expect((await submit(0.39)).status).toBe(400);
    expect(specs.size).toBe(0);
    const accepted = await submit(0.4);
    expect(accepted.status).toBe(200);
    expect(specs.get((await body(accepted)).job_id)?.argv).toContain("--duration=5");
  });

  it("reports jobs as unavailable without the job bindings", async () => {
    const { browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    const run = await api(browser, key, "/jobs", {
      method: "POST",
      body: JSON.stringify({ command: "gemini generate", options: { prompt: "p" } }),
    });
    expect(run.status).toBe(503);
  });
});

describe("REST API events", () => {
  const CALLBACK = "https://hooks.example.com/multix?token=abc";

  it("creates, lists, reads and revokes a subscription, showing the secret only once", async () => {
    const events = fakeEventsNamespace();
    const { browser } = await signedInBrowser({ MULTIX_EVENTS: events.namespace });
    const key = await createApiKey(browser);

    const catalog = await body(await api(browser, key, "/events"));
    expect(catalog.events.map((e: Json) => e.name)).toContain("multix.job.completed");

    const created = await api(browser, key, "/events/subscriptions", {
      method: "POST",
      body: JSON.stringify({ callback_url: CALLBACK, events: ["multix.job.failed"] }),
    });
    expect(created.status).toBe(201);
    const { subscription, secret, signing } = await body(created);
    expect(secret).toMatch(/^whsec_/);
    expect(signing.headers).toEqual(["webhook-id", "webhook-timestamp", "webhook-signature"]);
    expect(subscription).toMatchObject({ status: "active", events: ["multix.job.failed"] });
    expect(subscription.callback_url).not.toContain("abc");

    const listed = await api(browser, key, "/events/subscriptions");
    const listText = await listed.text();
    expect(JSON.parse(listText).subscriptions).toHaveLength(1);
    expect(listText).not.toContain(secret);
    const one = await body(await api(browser, key, `/events/subscriptions/${subscription.id}`));
    expect(one.subscription.id).toBe(subscription.id);

    const revoked = await api(browser, key, `/events/subscriptions/${subscription.id}`, {
      method: "DELETE",
    });
    expect(await body(revoked)).toEqual({ revoked: subscription.id });
    expect((await api(browser, key, `/events/subscriptions/${subscription.id}`)).status).toBe(404);
    expect(
      (await api(browser, key, `/events/subscriptions/${subscription.id}`, { method: "DELETE" }))
        .status,
    ).toBe(404);

    const audit = await body(await api(browser, key, "/events/audit"));
    expect(audit.audit.map((e: Json) => e.action)).toEqual([
      "subscription.revoked",
      "subscription.created",
    ]);
    expect(audit.audit[0].actor).toMatch(/^api_key:/);
    expect(await body(await api(browser, key, "/events/dead-letters"))).toEqual({
      dead_letters: [],
    });
  });

  it("keeps each account's subscriptions and deliveries to itself", async () => {
    const events = fakeEventsNamespace();
    const env = oauthEnv({
      MULTIX_ALLOWED_USERS: "octocat,hubot",
      MULTIX_EVENTS: events.namespace,
    });
    const owner = newBrowser(env, githubFetch(OCTOCAT, dns).fetch);
    await signIn(owner);
    const ownerKey = await createApiKey(owner);
    const { subscription } = await body(
      await api(owner, ownerKey, "/events/subscriptions", {
        method: "POST",
        body: JSON.stringify({ callback_url: "https://owner.example.com/in" }),
      }),
    );

    const other = newBrowser(env, githubFetch({ id: 2, login: "hubot" }, dns).fetch);
    await signIn(other);
    const otherKey = await createApiKey(other);
    const path = `/events/subscriptions/${subscription.id}`;
    expect((await api(other, otherKey, path)).status).toBe(404);
    expect((await api(other, otherKey, path, { method: "DELETE" })).status).toBe(404);
    expect(await body(await api(other, otherKey, "/events/subscriptions"))).toEqual({
      subscriptions: [],
    });
    expect((await api(owner, ownerKey, path)).status).toBe(200);

    // A job event published to one account reaches only that account's callback.
    expect([...events.hubs.keys()]).toEqual(["gh-1", "gh-2"]);
    const finished = jobEvents(
      { jobId: "00000000-0000-4000-8000-000000000001", command: "gemini generate" },
      { status: "failed", createdAt: 1, finishedAt: 2 },
    );
    const ownerHub = events.namespace.getByName("gh-1") as EventHub;
    await ownerHub.publish(finished);
    await ownerHub.alarm();
    expect(events.sent.map((s) => [s.account, s.url])).toEqual([
      ["gh-1", "https://owner.example.com/in"],
    ]);
  });

  it("rejects bad callbacks and answers 503 without the events binding", async () => {
    const events = fakeEventsNamespace();
    const { browser } = await signedInBrowser({ MULTIX_EVENTS: events.namespace });
    const key = await createApiKey(browser);
    for (const callback_url of [
      "http://hooks.example.com/in",
      "https://10.0.0.1/in",
      `${ORIGIN}/x`,
      "https://private.example.com/in",
    ]) {
      const bad = await api(browser, key, "/events/subscriptions", {
        method: "POST",
        body: JSON.stringify({ callback_url }),
      });
      expect(bad.status, callback_url).toBe(400);
    }
    const rebound = await api(browser, key, "/events/subscriptions", {
      method: "POST",
      body: JSON.stringify({ callback_url: "https://private.example.com/in" }),
    });
    expect(await body(rebound)).toEqual({
      error: {
        code: "bad_request",
        message: "callback_url resolves to a private or reserved address",
      },
    });
    const unresolved = await api(browser, key, "/events/subscriptions", {
      method: "POST",
      body: JSON.stringify({ callback_url: "https://dnsfail.example.com/in" }),
    });
    expect(unresolved.status).toBe(503);
    expect(unresolved.headers.get("retry-after")).toBe("30");
    expect(await body(unresolved)).toMatchObject({ error: { code: "unavailable" } });
    expect(await body(await api(browser, key, "/events/subscriptions"))).toEqual({
      subscriptions: [],
    });

    const bare = await signedInBrowser();
    const bareKey = await createApiKey(bare.browser);
    expect((await api(bare.browser, bareKey, "/events")).status).toBe(200);
    const unavailable = await api(bare.browser, bareKey, "/events/subscriptions");
    expect(unavailable.status).toBe(503);
    expect(await body(unavailable)).toMatchObject({ error: { code: "unavailable" } });
  });
});

describe("REST API documentation", () => {
  it("serves the OpenAPI document and the HTML reference without authentication", async () => {
    const { browser } = await signedInBrowser();
    const spec = await browser.request("/api/v1/openapi.json");
    expect(spec.status).toBe(200);
    const doc = await body(spec);
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.servers[0].url).toBe(`${ORIGIN}/api/v1`);
    const docs = await browser.request("/api/docs");
    expect(docs.status).toBe(200);
    expect(docs.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await docs.text()).toContain("/api/v1/provider-keys");
  });

  it("documents only routes the router answers", async () => {
    const { browser } = await signedInBrowser({ MULTIX_SKILLS: fakeRegistries() });
    const key = await createApiKey(browser);
    const paths = openApiDocument(ORIGIN).paths as Record<string, Record<string, Json>>;
    for (const [path, item] of Object.entries(paths)) {
      for (const method of ["get", "put", "patch", "post", "delete"]) {
        // The bootstrap claim takes no API key and is off here (bootstrap-claim.test.ts).
        if (!item[method] || !item[method].security[0].apiKey) continue;
        const concrete = path
          .replace("{name}", "GEMINI_API_KEY")
          .replace("{id}", "00000000-0000-4000-8000-000000000000")
          .replace("{skill}", "brand-voice")
          .replace("{revision}", "1")
          .replace("{scope}", "default")
          .replace("{action}", "pause")
          .replace("{account}", "gh-2")
          .replace("{owner}", "gh-2");
        const response = await api(browser, key, concrete, {
          method: method.toUpperCase(),
          body: ["put", "patch", "post"].includes(method) ? "{}" : undefined,
        });
        expect(response.status, `${method} ${path}`).not.toBe(405);
        // Only an unknown job, API key id, skill or preset may be "not found"; the route itself must exist.
        if (response.status === 404) {
          expect(path, `${method} ${path}`).toMatch(/\{id\}|\{skill\}|^\/model-presets\/\{name\}$/);
        }
      }
    }
  });

  it("documents the scope each operation needs, and the router enforces exactly it", async () => {
    const paths = openApiDocument(ORIGIN).paths as Record<string, Record<string, Json>>;
    expect(paths["/workflow-authorizations"]?.post?.security).toEqual([
      { apiKey: ["workflows:authorize"] },
    ]);
    expect(paths["/me"]?.get?.security).toEqual([{ apiKey: [] }]);
    for (const missing of API_KEY_SCOPES) {
      // There are more scopes than keys an account can hold.
      const { browser } = await signedInBrowser({ MULTIX_SKILLS: fakeRegistries() });
      const key = await createApiKey(
        browser,
        `without ${missing}`,
        API_KEY_SCOPES.filter((scope) => scope !== missing),
      );
      for (const [path, item] of Object.entries(paths)) {
        for (const method of ["get", "put", "patch", "post", "delete"]) {
          const operation = item[method];
          if (!operation?.security[0].apiKey) continue;
          const needed: string[] = operation.security[0].apiKey;
          const concrete = path
            .replace("{name}", "GEMINI_API_KEY")
            .replace("{id}", "00000000-0000-4000-8000-000000000000")
            .replace("{skill}", "brand-voice")
            .replace("{revision}", "1")
            .replace("{scope}", "default")
            .replace("{action}", "pause")
            .replace("{account}", "gh-2")
            .replace("{owner}", "gh-2");
          const response = await api(browser, key, concrete, {
            method: method.toUpperCase(),
            body: ["put", "patch", "post"].includes(method) ? "{}" : undefined,
          });
          const refused =
            response.status === 403 && (await body(response)).error.code === "insufficient_scope";
          expect(refused, `${method} ${path} without ${missing}`).toBe(needed.includes(missing));
        }
      }
    }
  });
});

describe("REST API model catalogue", () => {
  it("compares offerings for one request and rejects bad parameters", async () => {
    const { browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    const compare = await api(
      browser,
      key,
      "/model-catalog?view=compare&task=video&resolution=720p&duration_s=10&audio=true&aspect_ratio=16:9",
    );
    expect(compare.status).toBe(200);
    const rows = (await body(compare)).comparison.rows as Json[];
    const seedance = rows.find(
      (r) =>
        r.offering === "fal:bytedance/seedance-2.5/text-to-video" && r.price_rank !== undefined,
    );
    expect(seedance?.total_usd).toBeCloseTo(4.6224, 4);

    // Every row is priced, so the OpenRouter fallback is not needed and not read.
    const models = await body(await api(browser, key, "/model-catalog?task=video&priced=true"));
    expect(models.offerings.length).toBeGreaterThan(0);
    expect(models.price_fallback).toBeUndefined();
    // Rows without a price ask OpenRouter (offline in tests) and say it was unavailable.
    const meta = await body(await api(browser, key, "/model-catalog?provider=meta"));
    expect(meta.price_fallback).toMatchObject({ provider: "openrouter", state: "unavailable" });
    expect((await api(browser, key, "/model-catalog?duration_s=abc&view=compare")).status).toBe(
      400,
    );
    expect((await api(browser, key, "/model-catalog?view=everything")).status).toBe(400);
    expect((await api(browser, key, "/model-catalog?view=compare&images=2.5")).status).toBe(400);
    expect((await api(browser, key, "/model-catalog?view=compare&duration_s=3601")).status).toBe(
      400,
    );
    expect((await api(browser, key, "/model-catalog?view=compare&duration_s=0")).status).toBe(400);
    expect((await api(browser, key, "/model-catalog?task=telepathy")).status).toBe(400);
    expect((await api(browser, undefined, "/model-catalog")).status).toBe(401);
  });
});

describe("REST API workflows", () => {
  const SKILL_MD =
    "---\nname: storyboard\ndescription: Draw a storyboard frame\n---\n\nRun the workflow.";
  const WORKFLOW = JSON.stringify({
    version: 1,
    inputs: { subject: { type: "string", required: true } },
    steps: [{ id: "draw", command: "gemini generate", options: { prompt: "{{inputs.subject}}" } }],
  });
  const URI = "skill://private/storyboard/SKILL.md";
  const post = (value: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(value) });

  it("runs a workflow only after the account authorized its revision and digest", async () => {
    const { namespace, specs } = fakeNamespace();
    const { browser } = await signedInBrowser({
      MULTIX_SKILLS: fakeRegistries(),
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    });
    const key = await createApiKey(browser, "owner", [
      ...DEFAULT_API_KEY_SCOPES,
      "workflows:authorize",
    ]);
    await api(browser, key, "/provider-keys", {
      method: "PATCH",
      body: JSON.stringify({ keys: { GEMINI_API_KEY: GEMINI_KEY } }),
    });
    const files = [
      { path: "SKILL.md", text: SKILL_MD },
      { path: "multix.workflow.json", text: WORKFLOW },
    ];
    await api(browser, key, "/skills/storyboard/draft", {
      method: "PUT",
      body: JSON.stringify({ files }),
    });
    expect((await api(browser, key, "/skills/storyboard/publish", post({}))).status).toBe(201);

    const described = await body(
      await api(browser, key, `/workflows?uri=${encodeURIComponent(URI)}`),
    );
    expect(described).toMatchObject({ authorized: false, revision: 1 });
    const refused = await api(browser, key, "/workflow-runs", post({ uri: URI, inputs: {} }));
    expect(refused.status).toBe(403);
    expect((await body(refused)).error.code).toBe("forbidden");
    expect(specs.size).toBe(0);

    const stale = await api(
      browser,
      key,
      "/workflow-authorizations",
      post({ uri: URI, revision: 2, digest: described.digest }),
    );
    expect(stale.status).toBe(409);
    // A key without workflows:authorize (the dashboard default) cannot authorize.
    const agentKey = await createApiKey(browser, "agent");
    const unscoped = await api(
      browser,
      agentKey,
      "/workflow-authorizations",
      post({ uri: URI, revision: 1, digest: described.digest }),
    );
    expect(unscoped.status).toBe(403);
    expect((await body(unscoped)).error.code).toBe("insufficient_scope");
    expect((await api(browser, agentKey, "/workflow-authorizations")).status).toBe(200);
    const granted = await api(
      browser,
      key,
      "/workflow-authorizations",
      post({ uri: URI, revision: 1, digest: described.digest }),
    );
    expect(granted.status).toBe(201);

    const badInputs = await api(browser, key, "/workflow-runs", post({ uri: URI, inputs: {} }));
    expect(badInputs.status).toBe(400);
    const started = await api(
      browser,
      key,
      "/workflow-runs",
      post({ uri: URI, inputs: { subject: "a fox" } }),
    );
    expect(started.status).toBe(201);
    const run = await body(started);
    expect(run.steps[0].job_id).toEqual(expect.any(String));
    expect(specs.get(run.steps[0].job_id)?.env).toEqual({ GEMINI_API_KEY: GEMINI_KEY });

    const read = await body(await api(browser, key, `/workflow-runs/${run.run_id}`));
    expect(read.status).toBe("succeeded");
    expect(JSON.stringify(read)).not.toContain(GEMINI_KEY);
    const list = await body(await api(browser, key, "/workflow-runs"));
    expect(list.runs.map((r: Json) => r.run_id)).toEqual([run.run_id]);

    const me = await body(await api(browser, key, "/me"));
    const revoked = await api(browser, key, `/workflow-authorizations/${me.id}/storyboard`, {
      method: "DELETE",
    });
    expect(await body(revoked)).toEqual({ revoked: true });
    expect(
      (await api(browser, key, "/workflow-runs", post({ uri: URI, inputs: { subject: "x" } })))
        .status,
    ).toBe(403);
    expect((await api(browser, key, "/workflow-runs/wfr_nope")).status).toBe(404);
    expect((await api(browser, key, "/workflows", post({}))).status).toBe(405);
  });
});

describe("REST API skills", () => {
  const SKILL_MD =
    "---\nname: brand-voice\ndescription: Write in our brand voice\n---\n\nUse short sentences.";
  const json = (value: unknown, method = "POST"): RequestInit => ({
    method,
    body: JSON.stringify(value),
  });

  it("drafts, publishes, rolls back and refuses stale writes", async () => {
    const { browser } = await signedInBrowser({ MULTIX_SKILLS: fakeRegistries() });
    const key = await createApiKey(browser);

    const saved = await api(
      browser,
      key,
      "/skills/brand-voice/draft",
      json({ files: [{ path: "SKILL.md", text: SKILL_MD }], expected_digest: null }, "PUT"),
    );
    expect(saved.status).toBe(200);
    const draft = (await body(saved)).draft;
    expect(draft).toMatchObject({ name: "brand-voice", base_revision: null });

    // A second "create" with expected_digest null loses to the draft that exists.
    const stale = await api(
      browser,
      key,
      "/skills/brand-voice/draft",
      json({ files: [{ path: "a.md", text: "x" }], expected_digest: null }, "PUT"),
    );
    expect(stale.status).toBe(409);
    expect((await body(stale)).error.code).toBe("conflict");

    const published = await api(
      browser,
      key,
      "/skills/brand-voice/publish",
      json({ expected_digest: draft.digest }),
    );
    expect(published.status).toBe(201);
    expect((await body(published)).skill).toMatchObject({
      uri: "skill://private/brand-voice/SKILL.md",
      current_revision: 1,
    });

    await api(
      browser,
      key,
      "/skills/brand-voice/draft",
      json({ files: [{ path: "SKILL.md", text: `${SKILL_MD}\nAvoid jargon.` }] }, "PUT"),
    );
    expect(
      (await api(browser, key, "/skills/brand-voice/publish", { method: "POST" })).status,
    ).toBe(201);
    const file = await body(
      await api(browser, key, "/skills/brand-voice/files?path=SKILL.md&revision=1"),
    );
    expect(file.text).toBe(SKILL_MD);

    const revisions = await body(await api(browser, key, "/skills/brand-voice/revisions"));
    expect(revisions.current_revision).toBe(2);
    expect(revisions.revisions.map((r: Json) => r.revision)).toEqual([1, 2]);

    const rolledBack = await api(
      browser,
      key,
      "/skills/brand-voice/current",
      json({ revision: 1, expected_revision: 2 }),
    );
    expect(rolledBack.status).toBe(200);
    expect((await body(rolledBack)).skill.current_revision).toBe(1);
    const lost = await api(
      browser,
      key,
      "/skills/brand-voice/current",
      json({ revision: 2, expected_revision: 2 }),
    );
    expect(lost.status).toBe(409);

    expect(
      (await api(browser, key, "/skills/brand-voice/revisions/1", { method: "DELETE" })).status,
    ).toBe(400);
    const list = await body(await api(browser, key, "/skills"));
    expect(list.skills.map((s: Json) => s.name)).toEqual(["brand-voice"]);

    const deleted = await api(browser, key, "/skills/brand-voice", { method: "DELETE" });
    expect(await body(deleted)).toMatchObject({ deleted: true, name: "brand-voice" });
    expect((await api(browser, key, "/skills/brand-voice")).status).toBe(404);
  });

  it("rejects bad input and unknown routes", async () => {
    const { browser } = await signedInBrowser({ MULTIX_SKILLS: fakeRegistries() });
    const key = await createApiKey(browser);
    const bad = await api(
      browser,
      key,
      "/skills/brand-voice/draft",
      json({ files: [{ path: "SKILL.md", text: "x", base64: "eA==" }] }, "PUT"),
    );
    expect(bad.status).toBe(400);
    expect((await api(browser, key, "/skills/Bad_Name")).status).toBe(404);
    expect((await api(browser, key, "/skills/brand-voice/revisions/0")).status).toBe(404);
    expect((await api(browser, key, "/skills/brand-voice/publish")).status).toBe(405);
    expect((await api(browser, key, "/skills/brand-voice/files")).status).toBe(400);
    const share = await api(
      browser,
      key,
      "/skill-shares",
      json({ uri: "skill://private/x/SKILL.md" }),
    );
    expect(share.status).toBe(400);
  });

  it("answers 503 when the server keeps no skills", async () => {
    const { browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    expect((await api(browser, key, "/skills")).status).toBe(503);
  });
});

describe("REST API model presets", () => {
  it("creates, lists, sets the default and deletes presets, validating input", async () => {
    const { browser } = await signedInBrowser();
    const key = await createApiKey(browser);
    expect(await body(await api(browser, key, "/model-presets"))).toMatchObject({
      schema: "multix.model-presets/v1",
      presets: [],
    });
    const created = await api(browser, key, "/model-presets/fast", {
      method: "PUT",
      body: JSON.stringify({
        models: { image: "gemini:gemini-2.5-flash-image" },
        description: "cheap",
        default: true,
      }),
    });
    expect(created.status).toBe(201);
    const again = await api(browser, key, "/model-presets/fast", {
      method: "PUT",
      body: JSON.stringify({ models: { image: ["gemini:gemini-3-pro-image-preview"] } }),
    });
    expect(again.status).toBe(200);
    expect(await body(again)).toMatchObject({ created: false, default: "fast" });
    const replaced = await body(await api(browser, key, "/model-presets/fast"));
    // PUT replaces: the description it left out is gone, the default status stays.
    expect(replaced.preset.description).toBeUndefined();
    expect(replaced).toMatchObject({
      default: true,
      preset: { models: { image: ["gemini:gemini-3-pro-image-preview"] } },
    });

    for (const bad of [
      { models: { telepathy: "fal:x" } },
      { models: { image: "no-provider" } },
      { description: "no models" },
    ]) {
      const r = await api(browser, key, "/model-presets/bad", {
        method: "PUT",
        body: JSON.stringify(bad),
      });
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await api(browser, key, "/model-presets/missing")).status).toBe(404);
    expect(
      (
        await api(browser, key, "/model-presets", {
          method: "PATCH",
          body: JSON.stringify({ default: "missing" }),
        })
      ).status,
    ).toBe(404);
    const cleared = await api(browser, key, "/model-presets", {
      method: "PATCH",
      body: JSON.stringify({ default: null }),
    });
    expect(await body(cleared)).toMatchObject({ default: null });
    expect((await api(browser, key, "/model-presets/fast", { method: "DELETE" })).status).toBe(200);
    expect((await api(browser, key, "/model-presets/fast", { method: "DELETE" })).status).toBe(404);
  });

  it("runs a job with the default preset's model unless the run names one", async () => {
    const { namespace, specs } = fakeNamespace();
    const { browser } = await signedInBrowser({
      MULTIX_JOBS: namespace,
      MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
      // The fake jobs never release their quota slot; five runs follow.
      MULTIX_MAX_JOBS_PER_ACCOUNT: "5",
    });
    const key = await createApiKey(browser);
    await api(browser, key, "/provider-keys", {
      method: "PATCH",
      body: JSON.stringify({ keys: { GEMINI_API_KEY: GEMINI_KEY } }),
    });
    for (const [name, model, isDefault] of [
      ["fast", "gemini:gemini-2.5-flash-image", true],
      ["quality", "gemini:gemini-3-pro-image-preview", false],
    ] as const) {
      await api(browser, key, `/model-presets/${name}`, {
        method: "PUT",
        body: JSON.stringify({ models: { image: model }, default: isDefault }),
      });
    }
    const run = async (extra: Record<string, unknown>) => {
      const response = await api(browser, key, "/jobs", {
        method: "POST",
        body: JSON.stringify({
          command: "gemini generate",
          options: { prompt: "a cat" },
          ...extra,
        }),
      });
      const job = await body(response);
      return { status: response.status, job, argv: specs.get(job.job_id)?.argv ?? [] };
    };

    const byDefault = await run({});
    expect(byDefault.job.preset).toEqual({
      name: "fast",
      task: "image",
      model: "gemini:gemini-2.5-flash-image",
    });
    expect(byDefault.argv).toContain("--model=gemini-2.5-flash-image");

    const named = await run({ preset: "quality" });
    expect(named.argv).toContain("--model=gemini-3-pro-image-preview");

    const none = await run({ preset: "none" });
    expect(none.job.preset).toBeUndefined();
    expect(none.argv.some((a: string) => a.startsWith("--model="))).toBe(false);

    const explicit = await run({
      options: { prompt: "a cat", model: "gemini-3.1-flash-image" },
    });
    expect(explicit.job.preset).toBeUndefined();
    expect(explicit.argv).toContain("--model=gemini-3.1-flash-image");

    expect((await run({ preset: "typo" })).status).toBe(400);
  });
});
