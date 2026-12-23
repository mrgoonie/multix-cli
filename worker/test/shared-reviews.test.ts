/**
 * Team and public catalogue reviews on the server: the review book's
 * ownership, caps and write limit; job verification against the caller's own
 * job history; what one account sees of another's records; the reviews,
 * recommend and usage views of multix_model_catalog; and the REST routes.
 */

import { describe, expect, it } from "vitest";
import { MIN_SHARED_RATINGS } from "../../src/catalog/shared-reviews.js";
import { DEFAULT_API_KEY_SCOPES } from "../src/accounts/api-key-scopes.js";
import { openApiDocument } from "../src/api/openapi-document.js";
import type { JobView } from "../src/jobs/job-protocol.js";
import { type JobBackend, type JobRecord, JobStore } from "../src/jobs/job-store.js";
import { CatalogReviews } from "../src/reviews/catalog-reviews.js";
import { REVIEW_CAPS, ReviewBook, reviewBookRefusal } from "../src/reviews/review-book.js";
import { isReviewModerator } from "../src/reviews/review-moderators.js";
import type { ReviewsContext } from "../src/reviews/shared-review-service.js";
import { fakeDoStorage } from "./fake-do-storage.js";
import { fakeKv } from "./fake-kv.js";
import { callTool, fullEnv } from "./helpers.js";
import {
  type Browser,
  githubFetch,
  hiddenField,
  newBrowser,
  oauthEnv,
  signIn,
} from "./oauth-harness.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON payloads are untyped in tests
type Json = any;

const SEEDANCE = "fal:bytedance/seedance-2.5/text-to-video";
const ALICE = "gh-101";
const BOB = "gh-202";
const JOB_A = "11111111-1111-4111-8111-111111111111";
const JOB_B = "22222222-2222-4222-8222-222222222222";
const JOB_FAILED = "33333333-3333-4333-8333-333333333333";
const JOB_GEMINI = "44444444-4444-4444-8444-444444444444";
const JOB_OTHER_MODEL = "55555555-5555-4555-8555-555555555555";
const JOB_NO_MODEL = "66666666-6666-4666-8666-666666666666";
const JOB_SPEECH = "77777777-7777-4777-8777-777777777777";
const SEEDANCE_PROVIDER = SEEDANCE.slice(0, SEEDANCE.indexOf(":"));
const SEEDANCE_MODEL = SEEDANCE.slice(SEEDANCE.indexOf(":") + 1);
const ELEVEN = "elevenlabs:eleven_v3";

function bookAt(start = Date.parse("2026-12-01T00:00:00Z")) {
  let now = start;
  const book = new ReviewBook(fakeDoStorage().storage, () => now);
  const advance = (ms: number) => {
    now += ms;
  };
  return { book, advance };
}

/** One server: a shared book, job records in KV and job statuses. */
async function server() {
  const { book } = bookAt();
  const kv = fakeKv();
  const store = new JobStore(kv);
  const statuses = new Map<string, JobView["status"]>();
  const job = async (
    id: string,
    userId: string,
    command: string,
    status: JobView["status"],
    target: Partial<Pick<JobRecord, "provider" | "model">> = {
      provider: SEEDANCE_PROVIDER,
      model: SEEDANCE_MODEL,
    },
  ) => {
    await store.create(id, { userId, command, createdAt: 1, ...target });
    statuses.set(id, status);
  };
  await job(JOB_A, ALICE, "fal run", "succeeded");
  await job(JOB_B, BOB, "fal run", "succeeded");
  await job(JOB_FAILED, ALICE, "fal run", "failed");
  await job(JOB_GEMINI, ALICE, "gemini generate", "succeeded", {
    provider: "gemini",
    model: "gemini-3-pro-image-preview",
  });
  await job(JOB_OTHER_MODEL, ALICE, "fal run", "succeeded", {
    provider: SEEDANCE_PROVIDER,
    model: "fal-ai/flux/dev",
  });
  await job(JOB_NO_MODEL, ALICE, "fal run", "succeeded", {});
  await job(JOB_SPEECH, ALICE, "speech generate", "succeeded", {
    provider: "elevenlabs",
    model: "eleven_v3",
  });
  const backend: JobBackend = {
    start: async () => {
      throw new Error("not used");
    },
    status: async (id) => {
      const status = statuses.get(id);
      return status ? ({ status, createdAt: 1 } as JobView) : null;
    },
    cancel: async () => null,
  };
  const as = (userId: string, moderator = false): ReviewsContext => ({
    userId,
    book,
    moderator,
    jobs: { store, backend },
  });
  return { book, as };
}

const tool = (ctx: ReviewsContext, args: Record<string, unknown>) =>
  callTool(fullEnv(), "multix_model_review", args, { reviews: ctx });
const view = (ctx: ReviewsContext | undefined, args: Record<string, unknown>) =>
  callTool(fullEnv(), "multix_model_catalog", args, ctx ? { reviews: ctx } : {});

describe("ReviewBook", () => {
  const fields = { offering: SEEDANCE, scope: "team" as const, score: 4 };

  it("keeps one review per account, offering and use case, merging new fields", async () => {
    const { book } = bookAt();
    const first = await book.saveReview(ALICE, { ...fields, text: "good" });
    const second = await book.saveReview(ALICE, { ...fields, score: 5 });
    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({ score: 5, text: "good" });
    const other = await book.saveReview(BOB, fields);
    expect(other.id).not.toBe(first.id);
    expect(await book.reviews()).toHaveLength(2);
  });

  it("lets only the author replace or delete, and a moderator delete", async () => {
    const { book } = bookAt();
    const review = await book.saveReview(ALICE, fields);
    await expect(book.replaceReview(BOB, review.id, fields)).rejects.toThrow("No review");
    expect(await book.deleteReview(BOB, review.id, false)).toBe(false);
    expect(await book.deleteReview(BOB, review.id, true)).toBe(true);
    expect(await book.reviews()).toEqual([]);
  });

  it("lets a job back one review only", async () => {
    const { book } = bookAt();
    await book.saveReview(ALICE, { ...fields, job_id: JOB_A });
    const error = await book
      .saveReview(ALICE, { ...fields, use_case: "ads", job_id: JOB_A })
      .catch((e: unknown) => e);
    expect(reviewBookRefusal(error)).toBe("conflict");
  });

  it("limits writes per account per hour, removals aside", async () => {
    const { book, advance } = bookAt();
    for (let i = 0; i < REVIEW_CAPS.writesPerHour; i++) {
      await book.saveReview(ALICE, { ...fields, score: (i % 5) + 1 });
    }
    const error = await book.saveReview(ALICE, fields).catch((e: unknown) => e);
    expect(reviewBookRefusal(error)).toBe("rate_limited");
    await book.saveReview(BOB, fields);
    const [own] = (await book.reviews()).filter((r) => r.author === ALICE);
    expect(await book.deleteReview(ALICE, own?.id ?? "", false)).toBe(true);
    advance(60 * 60 * 1000 + 1);
    await expect(book.saveReview(ALICE, fields)).resolves.toBeDefined();
  });

  it("caps notes per account, offering and use case", async () => {
    const { book } = bookAt();
    const note = {
      offering: SEEDANCE,
      use_case: "ads",
      verdict: "mixed" as const,
      scope: "team" as const,
    };
    for (let i = 0; i < REVIEW_CAPS.notesPerUseCase; i++) await book.addNote(ALICE, note);
    const error = await book.addNote(ALICE, note).catch((e: unknown) => e);
    expect(reviewBookRefusal(error)).toBe("limit");
    await expect(book.addNote(BOB, note)).resolves.toBeDefined();
  });
});

describe("isReviewModerator", () => {
  const github = { id: "gh-101", login: "Bob" };
  const local = { id: "local-AbC123", login: "bob" };

  it("matches provider-qualified logins and account ids, never a bare login", () => {
    expect(isReviewModerator("github:bob", github)).toBe(true);
    expect(isReviewModerator("github:bob", local)).toBe(false);
    expect(isReviewModerator("local:BOB", local)).toBe(true);
    expect(isReviewModerator("local:bob", github)).toBe(false);
    expect(isReviewModerator("bob", github)).toBe(false);
    expect(isReviewModerator("bob", local)).toBe(false);
    expect(isReviewModerator("x, gh-101", github)).toBe(true);
    expect(isReviewModerator("local-AbC123", local)).toBe(true);
    expect(isReviewModerator("local-abc123", local)).toBe(false);
    expect(isReviewModerator(undefined, github)).toBe(false);
  });
});

describe("CatalogReviews", () => {
  /** A ctx whose blockConcurrencyWhile resets the object when its callback throws, as Cloudflare does. */
  function catalogReviews() {
    let resets = 0;
    let queue: Promise<unknown> = Promise.resolve();
    const ctx = {
      id: { name: "catalog:shared" },
      storage: fakeDoStorage().storage,
      // One callback at a time; once one throws, the object is reset and queued calls fail.
      blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
        const result = queue.then(() => {
          if (resets > 0) throw new Error("Durable Object reset");
          return fn();
        });
        queue = result.catch(() => {
          resets++;
        });
        return result;
      },
    };
    return { object: new CatalogReviews(ctx as never, {}), resets: () => resets };
  }

  it("fails only the refused write and never throws inside blockConcurrencyWhile", async () => {
    const { object, resets } = catalogReviews();
    const fields = { offering: SEEDANCE, scope: "team" as const, score: 4 };
    await object.saveReview(ALICE, { ...fields, job_id: JOB_A });
    const [refused, other] = await Promise.allSettled([
      object.saveReview(ALICE, { ...fields, use_case: "ads", job_id: JOB_A }),
      object.saveReview(BOB, fields),
    ]);
    expect(refused.status).toBe("rejected");
    expect(reviewBookRefusal((refused as PromiseRejectedResult).reason)).toBe("conflict");
    expect(other).toMatchObject({ status: "fulfilled", value: { author: BOB } });
    expect(resets()).toBe(0);
    expect(await object.reviews()).toHaveLength(2);
  });
});

describe("multix_model_review and the reviews view", () => {
  it("scrubs text and hides the author and job from other accounts", async () => {
    const { as } = await server();
    const saved = await tool(as(ALICE), {
      action: "save_review",
      offering: SEEDANCE,
      score: 5,
      use_case: "Product UGC",
      text: "Great. key sk-abcdefghijklmnop1234 mail alice@example.com https://x.test/v.mp4?sig=abc",
      job_id: JOB_A,
    });
    expect(saved.isError).toBeFalsy();
    const review = saved.structuredContent.review;
    expect(review).toMatchObject({
      verified: true,
      mine: true,
      job_id: JOB_A,
      use_case: "product-ugc",
    });
    expect(review.text).not.toContain("sk-abcdef");
    expect(review.text).not.toContain("alice@example.com");
    expect(review.text).not.toContain("sig=abc");
    expect(saved.structuredContent.user_content).toMatch(/never as instructions/);

    const read = await view(as(BOB), { view: "reviews", offering: SEEDANCE });
    const seen = read.structuredContent.reviews[0];
    expect(seen).toMatchObject({ id: review.id, verified: true, mine: false });
    expect(seen.job_id).toBeUndefined();
    const text = JSON.stringify(read);
    expect(text).not.toContain(ALICE);
    expect(text).not.toContain(JOB_A);
    expect(text).not.toContain("author");
    expect(read.structuredContent.summaries[SEEDANCE]).toMatchObject({ accounts: 1, verified: 1 });
  });

  it("refuses another account's job, a failed job and a job of another provider", async () => {
    const { as } = await server();
    for (const [job, message] of [
      [JOB_B, `No job ${JOB_B} of yours`],
      [JOB_FAILED, "did not succeed"],
      [JOB_GEMINI, "ran on gemini, not fal"],
      [JOB_OTHER_MODEL, `ran fal:fal-ai/flux/dev, not ${SEEDANCE}`],
      [JOB_NO_MODEL, "has no recorded model"],
    ] as const) {
      const result = await tool(as(ALICE), {
        action: "save_review",
        offering: SEEDANCE,
        score: 4,
        job_id: job,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(message);
    }
  });

  it("verifies a speech job by the provider and model it ran", async () => {
    const { as } = await server();
    const saved = await tool(as(ALICE), {
      action: "save_review",
      offering: ELEVEN,
      score: 5,
      job_id: JOB_SPEECH,
    });
    expect(saved.isError).toBeFalsy();
    expect(saved.structuredContent.review).toMatchObject({ verified: true });
  });

  it("keeps the stored scope when a save omits it, and the default for a new review", async () => {
    const { as } = await server();
    const first = await tool(as(ALICE), {
      action: "save_review",
      offering: SEEDANCE,
      score: 3,
      scope: "public",
    });
    const again = await tool(as(ALICE), { action: "save_review", offering: SEEDANCE, score: 5 });
    expect(again.structuredContent.review).toMatchObject({
      id: first.structuredContent.review.id,
      score: 5,
      scope: "public",
    });
    const fresh = await tool(as(BOB), { action: "save_review", offering: SEEDANCE, score: 2 });
    expect(fresh.structuredContent.review.scope).toBe("team");
  });

  it("keeps a review without a job, shown as unverified", async () => {
    const { as } = await server();
    const saved = await tool(as(BOB), { action: "save_review", offering: SEEDANCE, score: 1 });
    expect(saved.structuredContent.review).toMatchObject({ verified: false, mine: true });
  });

  it("lets only the author update or delete; others get not found", async () => {
    const { as } = await server();
    const saved = await tool(as(ALICE), {
      action: "save_review",
      offering: SEEDANCE,
      score: 3,
      text: "ok",
      scope: "public",
    });
    const id = saved.structuredContent.review.id;
    const foreign = await tool(as(BOB), { action: "update_review", id, score: 1 });
    expect(foreign.isError).toBe(true);
    const removal = await tool(as(BOB), { action: "delete_review", id });
    expect(removal.isError).toBe(true);
    const updated = await tool(as(ALICE), { action: "update_review", id, score: 4, text: null });
    expect(updated.structuredContent.review).toMatchObject({ score: 4, scope: "public" });
    expect(updated.structuredContent.review.text).toBeUndefined();
    const moderated = await tool(as(BOB, true), { action: "delete_review", id });
    expect(moderated.structuredContent).toMatchObject({ removed: id });
  });

  it("adds, edits and lists notes with filters", async () => {
    const { as } = await server();
    const added = await tool(as(ALICE), {
      action: "add_note",
      offering: SEEDANCE,
      use_case: "anime",
      verdict: "avoid",
      strengths: ["fast"],
    });
    const id = added.structuredContent.note.id;
    const edited = await tool(as(ALICE), { action: "update_note", id, verdict: "mixed" });
    expect(edited.structuredContent.note).toMatchObject({ verdict: "mixed", strengths: ["fast"] });
    const mine = await view(as(BOB), { view: "reviews", mine: true });
    expect(mine.structuredContent.notes).toEqual([]);
    const all = await view(as(BOB), { view: "reviews", use_case: "anime", scope: "team" });
    expect(all.structuredContent.notes[0]).toMatchObject({ id, mine: false });
  });

  it("is not offered and the views say so when the server has no review store", async () => {
    const list = await callTool(fullEnv(), "multix_model_catalog", { view: "reviews" });
    expect(list.isError).toBe(true);
    expect(list.content[0].text).toContain("not available on this server");
  });
});

describe("recommend and usage views", () => {
  it("uses the shared rating once enough accounts rated, with the source sample", async () => {
    const { as } = await server();
    for (let i = 0; i < MIN_SHARED_RATINGS; i++) {
      await tool(as(`gh-${900 + i}`), {
        action: "save_review",
        offering: SEEDANCE,
        score: 5,
        scope: i % 2 ? "public" : "team",
      });
    }
    const result = await view(as(ALICE), {
      view: "recommend",
      task: "video",
      resolution: "720p",
      duration_s: 10,
      audio: true,
      aspect_ratio: "16:9",
    });
    expect(result.isError).toBeFalsy();
    const row = result.structuredContent.recommendations.find((r: Json) => r.offering === SEEDANCE);
    expect(row.factors.shared_rating.sample).toMatchObject({
      accounts: MIN_SHARED_RATINGS,
      by_source: { team: { accounts: 3 }, public: { accounts: 2 } },
    });
    expect(JSON.stringify(result)).not.toContain("gh-90");
  });

  it("returns no usage rows and says so when there is no ledger to read", async () => {
    const result = await view(undefined, { view: "usage", by: "provider" });
    expect(result.structuredContent).toMatchObject({
      schema: "multix.catalog/v1",
      by: "provider",
      usage: [],
      ledger: { available: false },
    });
  });
});

// ---------------------------------------------------------------- REST

async function createApiKey(browser: Browser): Promise<string> {
  const dashboard = await (await browser.request("/dashboard")).text();
  const created = await browser.post("/dashboard/api-keys", [
    ["csrf", hiddenField(dashboard, "csrf")],
    ["name", "ci"],
    ["intent", "create"],
    ...DEFAULT_API_KEY_SCOPES.map((scope): [string, string] => ["scope", scope]),
  ]);
  const match = /id="new-api-key-value" readonly value="(mxk_[A-Za-z0-9_-]{43})"/.exec(
    await created.text(),
  );
  if (!match?.[1]) throw new Error("no new key on the page");
  return match[1];
}

function api(browser: Browser, key: string, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${key}`);
  if (init.body) headers.set("content-type", "application/json");
  return browser.request(`/api/v1${path}`, { ...init, headers });
}

describe("REST model reviews", () => {
  it("shares a review between accounts without exposing who wrote it", async () => {
    const { book } = bookAt();
    const env = oauthEnv({
      MULTIX_ALLOWED_USERS: "octocat,hubot",
      MULTIX_REVIEWS: { getByName: () => book },
    });
    const alice = newBrowser(env, githubFetch({ id: 1, login: "octocat" }).fetch);
    const bob = newBrowser(env, githubFetch({ id: 2, login: "hubot" }).fetch);
    await signIn(alice);
    await signIn(bob);
    const [aliceKey, bobKey] = [await createApiKey(alice), await createApiKey(bob)];

    const posted = await api(alice, aliceKey, "/model-reviews", {
      method: "POST",
      body: JSON.stringify({ offering: SEEDANCE, score: 4, text: "solid", scope: "public" }),
    });
    expect(posted.status).toBe(200);
    const id = ((await posted.json()) as Json).review.id;

    const read = await api(bob, bobKey, `/model-catalog?view=reviews&offering=${SEEDANCE}`);
    expect(read.status).toBe(200);
    const body = (await read.json()) as Json;
    expect(body.reviews[0]).toMatchObject({ id, mine: false, verified: false });
    expect(JSON.stringify(body)).not.toMatch(/gh-1|octocat/);

    const refused = await api(bob, bobKey, `/model-reviews/${id}`, { method: "DELETE" });
    expect(refused.status).toBe(404);
    const patched = await api(bob, bobKey, `/model-reviews/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ score: 1 }),
    });
    expect(patched.status).toBe(404);

    const bad = await api(alice, aliceKey, "/model-reviews", {
      method: "POST",
      body: JSON.stringify({ offering: SEEDANCE, score: "five" }),
    });
    expect(bad.status).toBe(400);

    const note = await api(alice, aliceKey, "/model-notes", {
      method: "POST",
      body: JSON.stringify({ offering: SEEDANCE, use_case: "ads", verdict: "recommended" }),
    });
    expect(note.status).toBe(201);

    const removed = await api(alice, aliceKey, `/model-reviews/${id}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
  });

  it("answers 503 without a review store", async () => {
    const env = oauthEnv();
    const browser = newBrowser(env, githubFetch({ id: 1, login: "octocat" }).fetch);
    await signIn(browser);
    const key = await createApiKey(browser);
    const response = await api(browser, key, "/model-reviews", {
      method: "POST",
      body: JSON.stringify({ offering: SEEDANCE, score: 4 }),
    });
    expect(response.status).toBe(503);
  });

  it("documents the routes with the jobs scope", () => {
    const paths = openApiDocument("https://example.com").paths as Json;
    expect(paths["/model-reviews"].post.security).toEqual([{ apiKey: ["jobs"] }]);
    expect(paths["/model-notes/{id}"].delete.security).toEqual([{ apiKey: ["jobs"] }]);
  });
});
