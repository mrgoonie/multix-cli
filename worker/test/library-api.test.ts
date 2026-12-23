/** The media library over REST, with two accounts and a mock S3 bucket. */

import { describe, expect, it } from "vitest";
import { DEFAULT_API_KEY_SCOPES } from "../src/accounts/api-key-scopes.js";
import { resolveAppContext } from "../src/app-context.js";
import { accountFolder } from "../src/library/storage-binding.js";
import { OTHER_BUCKET, S3_KEYS, SETTINGS, world } from "./library-helpers.js";
import { githubFetch, hiddenField, newBrowser, oauthEnv, signIn } from "./oauth-harness.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;
type Scopes = readonly string[];

const READ: Scopes = ["library:read"];
const BOTH: Scopes = ["library:read", "library:write"];

async function setup(overrides = {}) {
  const w = world();
  w.clock.set(Date.now());
  const env = oauthEnv({
    MULTIX_ALLOWED_USERS: "octocat,hubot",
    MULTIX_LIBRARY: w.namespace,
    ...overrides,
  });
  const account = async (user: { id: number; login: string }) => {
    const github = githubFetch(user).fetch;
    const browser = newBrowser(env, (async (input: string, init?: RequestInit) =>
      new URL(input).host.endsWith(".r2.cloudflarestorage.com")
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
      const headers: Record<string, string> = { authorization: `Bearer ${as}` };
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
    return { call, key, connect, seed, scan, userId };
  };
  return { ...w, env, account, a: await account({ id: 1, login: "octocat" }) };
}

const JOB = "11111111-2222-4333-8444-555555555555";

describe("library access", () => {
  it("keeps the library closed to keys that were not given its scopes", async () => {
    const { a } = await setup();
    const usual = await a.key(DEFAULT_API_KEY_SCOPES);
    const reader = await a.key(READ);
    const post = { method: "POST", body: "{}" };
    expect((await a.call("/library", {}, usual)).status).toBe(403);
    expect((await a.call("/library/assets", {}, usual)).status).toBe(403);
    expect((await a.call("/library", {}, reader)).status).toBe(200);
    const refused = await a.call("/library/backfill", post, reader);
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "insufficient_scope" } } });
    expect(JSON.stringify(refused.body)).toContain("library:write");
  });

  it("answers another account's file exactly like one that does not exist", async () => {
    const { a, account } = await setup();
    await a.connect(SETTINGS);
    await a.seed(JOB, "cat.png");
    await a.scan();
    const [file] = (await a.call("/library/assets")).body.assets;
    const b = await account({ id: 2, login: "hubot" });
    await b.connect(SETTINGS);
    expect((await b.call("/library/assets")).body).toEqual({ assets: [], next_cursor: null });
    const unknown = `med_${"0".repeat(32)}`;
    for (const suffix of ["", "/download"]) {
      const foreign = await b.call(`/library/assets/${file.id}${suffix}`);
      expect(foreign.status).toBe(404);
      expect(foreign).toEqual(await b.call(`/library/assets/${unknown}${suffix}`));
    }
    expect((await b.call("/library/assets/..%2f..")).status).toBe(404);
  });

  it("is absent when it is switched off or not deployed", async () => {
    for (const overrides of [{ MULTIX_LIBRARY_ENABLED: "false" }, { MULTIX_LIBRARY: undefined }]) {
      const { a } = await setup(overrides);
      expect(await a.call("/library")).toMatchObject({
        status: 503,
        body: { error: { code: "unavailable" } },
      });
    }
  });
});

describe("library files", () => {
  it("lists, searches and pages the files a scan found, without keys, links or credentials", async () => {
    const { a, s3 } = await setup();
    await a.connect(SETTINGS);
    for (const name of ["cat one.png", "cat two.png", "talk.mp3"]) await a.seed(JOB, name);
    const dry = await a.scan(true);
    expect(dry).toMatchObject({ status: 202, body: { dry_run: true, state: "running" } });
    expect((await a.call("/library/backfill")).body).toMatchObject({ state: "done", added: 3 });
    expect((await a.call("/library/assets")).body.assets).toEqual([]);
    await a.scan();
    const first = (await a.call("/library/assets?limit=2")).body;
    const rest = (await a.call(`/library/assets?limit=2&cursor=${first.next_cursor}`)).body;
    expect([first.assets.length, rest.assets.length, rest.next_cursor]).toEqual([2, 1, null]);
    const found = (await a.call("/library/assets?q=CAT&kind=image")).body.assets;
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({
      ref: `multix://media/${found[0].id}`,
      kind: "image",
      mime: "image/png",
      status: "ready",
      sha256: null,
      duration_s: null,
      public: false,
      origin: { job_id: JOB, provider: null },
    });
    expect((await a.call(`/library/assets/${found[0].id}`)).body).toEqual(found[0]);
    const everything = JSON.stringify([first, rest, (await a.call("/library")).body]);
    for (const secret of [...Object.values(S3_KEYS), "X-Amz", "cloudflarestorage", "multix/"]) {
      expect(everything).not.toContain(secret);
    }
    expect(s3.requests.some((r) => r.method === "PUT")).toBe(false);
  });

  it("refuses filters it does not know instead of ignoring them", async () => {
    const { a } = await setup();
    for (const query of ["kind=film", "source=x", "limit=0", "limit=101", "cursor=zzz"]) {
      expect(await a.call(`/library/assets?${query}`), query).toMatchObject({
        status: 400,
        body: { error: { code: "bad_request" } },
      });
    }
  });

  it("gives a link that downloads the file under its name and then expires", async () => {
    const { a, clock, s3 } = await setup();
    await a.connect(SETTINGS);
    await a.seed(JOB, "ảnh mèo.png", "PIXELS");
    await a.scan();
    const { id } = (await a.call("/library/assets")).body.assets[0];
    const link = (await a.call(`/library/assets/${id}/download?expires_seconds=60`)).body;
    expect(link.asset.id).toBe(id);
    expect(Date.parse(link.expires_at) - Date.now()).toBeLessThanOrEqual(60_000);
    expect(new URL(link.url).searchParams.get("response-content-disposition")).toMatch(
      /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/,
    );
    expect(await (await s3.fetch(link.url)).text()).toBe("PIXELS");
    clock.advance(120_000);
    expect((await s3.fetch(link.url)).status).toBe(403);
  });

  it("tells apart a file that is gone, a disconnected bucket, no storage and a failing bucket", async () => {
    const { a, s3 } = await setup();
    expect(
      (await a.call("/library/backfill", { method: "POST", body: "{}" })).body.error.code,
    ).toBe("storage_not_configured");
    expect((await a.call("/library/backfill")).status).toBe(404);
    await a.connect(SETTINGS);
    await a.seed(JOB, "cat.png");
    await a.scan();
    const { id } = (await a.call("/library/assets")).body.assets[0];
    const download = () => a.call(`/library/assets/${id}/download`);

    await a.connect(OTHER_BUCKET);
    expect(await download()).toMatchObject({
      status: 409,
      body: { error: { code: "storage_disconnected" } },
    });
    expect((await a.call(`/library/assets/${id}`)).body.status).toBe("disconnected");

    await a.connect(SETTINGS);
    s3.failWith(() => "unreachable");
    expect(await download()).toMatchObject({
      status: 502,
      body: { error: { code: "storage_error" } },
    });
    s3.failWith(undefined);
    const [path, object] = [...s3.objects][0] as [string, never];
    s3.objects.delete(path);
    expect(await download()).toMatchObject({
      status: 410,
      body: { error: { code: "file_missing" } },
    });
    expect((await a.call(`/library/assets/${id}`)).body.status).toBe("missing");
    s3.objects.set(path, object);
    expect((await download()).status).toBe(200);
    expect((await a.call(`/library/assets/${id}`)).body.status).toBe("ready");
  });

  it("says when the bucket is served publicly", async () => {
    const { a } = await setup();
    await a.connect({ ...SETTINGS, publicBaseUrl: "https://files.example.com" });
    await a.seed(JOB, "cat.png");
    await a.scan();
    expect((await a.call("/library")).body.storage).toMatchObject({
      configured: true,
      public: true,
    });
    expect((await a.call("/library/assets")).body.assets[0].public).toBe(true);
  });

  it("documents every route it serves", async () => {
    const { a } = await setup();
    const { paths } = (await a.call("/openapi.json")).body;
    expect(Object.keys(paths).filter((p) => p.includes("/library"))).toHaveLength(5);
    expect((await a.call("/library/nope")).status).toBe(404);
    expect((await a.call("/library/assets", { method: "DELETE" })).status).toBe(405);
  });
});
