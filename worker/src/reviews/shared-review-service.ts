/**
 * Team and public catalogue reviews and notes for one authenticated caller,
 * shared by the MCP tools (multix_model_review, multix_model_catalog views
 * reviews / recommend / usage) and the REST API (/api/v1/model-reviews,
 * /api/v1/model-notes, GET /api/v1/model-catalog?view=…).
 *
 * - Every field is validated and scrubbed with the CLI's own code
 *   (cleanReview / cleanNote), so URL queries, key-shaped tokens, e-mail
 *   addresses and invisible characters never reach storage.
 * - A review is verified only when its job_id is a successful job of the
 *   caller's own account on this server (job ownership record and job status)
 *   that ran the offering's provider and model (recorded with the job);
 *   otherwise the job is refused, and a review without a job is kept and
 *   shown as unverified.
 * - Readers never see who wrote a record (only `mine`), and the job behind a
 *   verified review is shown to its author only. Text stays user-written
 *   data: every payload carries the `user_content` notice.
 * - Usage per offering is not joined to the account ledger yet: the usage view says so instead of
 *   inventing rows. It is filled once the remote ledger exists.
 */

import { buildOfferings } from "../../../src/catalog/catalog-build.js";
import { quoteRequestOf } from "../../../src/catalog/catalog-query.js";
import { CATALOG_SCHEMA } from "../../../src/catalog/catalog-types.js";
import { USAGE_GROUPS } from "../../../src/catalog/catalog-types.js";
import { recommend } from "../../../src/catalog/recommend.js";
import {
  LIMITS,
  USER_CONTENT_NOTICE,
  cleanNote,
  cleanReview,
  parseAspects,
  parseScore,
  slug,
} from "../../../src/catalog/reviews.js";
import {
  SHARED_SCOPES,
  type SharedNote,
  type SharedRating,
  type SharedReview,
  type SharedScope,
  offeringRef,
  parseSharedScope,
  summarizeShared,
} from "../../../src/catalog/shared-reviews.js";
import { MultixError, ValidationError } from "../../../src/core/errors.js";
import type { WorkerEnv } from "../config.js";
import type { JobBackend, JobStore } from "../jobs/job-store.js";
import {
  type NoteFields,
  type ReviewBookNamespace,
  type ReviewBookReason,
  type ReviewBookStub,
  type ReviewFields,
  SHARED_REVIEWS_NAME,
  type SaveReviewFields,
  type StoredNote,
  type StoredReview,
  reviewBookRefusal,
} from "./review-book.js";
import { isReviewModerator } from "./review-moderators.js";

export interface ReviewsContext {
  /** The authenticated account; the only author its writes can carry. */
  userId: string;
  book: ReviewBookStub;
  /** Listed in MULTIX_REVIEW_MODERATORS: may delete any shared review or note. */
  moderator: boolean;
  /** Job ownership and status, to verify a job_id; absent when the server runs no jobs. */
  jobs?: { store: JobStore; backend: JobBackend };
}

/** A refusal of the shared review store, with the reason the REST API maps to a status. */
export class SharedReviewError extends MultixError {
  constructor(
    message: string,
    readonly reason: ReviewBookReason | "unavailable",
  ) {
    super(message, reason === "rate_limited" ? "RATE_LIMITED" : "VALIDATION_ERROR");
    this.name = "SharedReviewError";
  }
}

export const NO_REVIEW_STORE =
  "Team and public reviews are not available on this server (no MULTIX_REVIEWS binding).";

/** The caller's reviews context, or undefined when the server has no review store. */
export function reviewsContextFor(
  env: WorkerEnv,
  account: { id: string; login: string; emails: string[] },
  jobs: { store: JobStore; backend: JobBackend } | undefined,
  namespace?: ReviewBookNamespace,
): ReviewsContext | undefined {
  const ns = namespace ?? env.MULTIX_REVIEWS;
  if (!ns) return undefined;
  return {
    userId: account.id,
    book: ns.getByName(SHARED_REVIEWS_NAME),
    moderator: isReviewModerator(env.MULTIX_REVIEW_MODERATORS, account),
    ...(jobs ? { jobs: { store: jobs.store, backend: jobs.backend } } : {}),
  };
}

function need(ctx: ReviewsContext | undefined): ReviewsContext {
  if (!ctx) throw new SharedReviewError(NO_REVIEW_STORE, "unavailable");
  return ctx;
}

/** A book call with its refusals turned into SharedReviewError (the class is lost across the DO call). */
async function book<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const reason = reviewBookRefusal(error);
    if (reason) throw new SharedReviewError((error as Error).message, reason);
    throw error;
  }
}

/** A stored review as the caller may see it: no author, the job only for its author. */
export function reviewView(r: StoredReview, userId: string): SharedReview {
  const { author, job_id, ...rest } = r;
  const mine = author === userId;
  return { ...rest, verified: Boolean(job_id), mine, ...(mine && job_id ? { job_id } : {}) };
}

export function noteView(n: StoredNote, userId: string): SharedNote {
  const { author, ...rest } = n;
  return { ...rest, mine: author === userId };
}

/** Shared ratings for the summary and recommend; `author` stays on the server. */
function ratingsOf(reviews: StoredReview[]): SharedRating[] {
  return reviews.flatMap((r) =>
    r.score === undefined
      ? []
      : [
          {
            offering: r.offering,
            ...(r.use_case ? { use_case: r.use_case } : {}),
            score: r.score,
            scope: r.scope,
            verified: Boolean(r.job_id),
            author: r.author,
            updated_at: r.updated_at,
          },
        ],
  );
}

// ---------------------------------------------------------------- input

/** Review fields as MCP and REST take them; null clears a field on update. */
export interface ReviewInput {
  offering?: string;
  use_case?: string | null;
  score?: number | null;
  aspects?: Record<string, number> | null;
  text?: string | null;
  pros?: string[] | null;
  cons?: string[] | null;
  tags?: string[] | null;
  version?: string | null;
  scope?: string;
  job_id?: string | null;
}

export interface NoteInput {
  offering?: string;
  use_case?: string;
  verdict?: string;
  text?: string | null;
  strengths?: string[] | null;
  weaknesses?: string[] | null;
  limitations?: string[] | null;
  tags?: string[] | null;
  version?: string | null;
  source?: string | null;
  scope?: string;
}

const str = (v: unknown, name: string): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new ValidationError(`${name} must be a string.`);
  return v;
};

const strs = (v: unknown, name: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
    throw new ValidationError(`${name} must be a list of strings.`);
  }
  return v;
};

function aspectsOf(v: unknown): ReviewFields["aspects"] {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) {
    throw new ValidationError("aspects must be an object of aspect: score (1-5).");
  }
  return parseAspects(
    Object.entries(v as Record<string, unknown>).map(([k, s]) =>
      typeof s === "number" ? `${k}=${s}` : `${k}=`,
    ),
  );
}

/** Keys a JSON body may set: `undefined` keeps, `null` clears. */
function merged<T extends object>(prev: T, patch: object): T {
  const out: Record<string, unknown> = { ...(prev as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (v !== undefined) out[k] = v;
  }
  return out as T;
}

/** Validated and scrubbed review fields, as cleanReview stores a local review. */
function cleanShared(input: ReviewInput, offering: string, scope: SharedScope): ReviewFields {
  const score = input.score ?? undefined;
  if (score !== undefined && typeof score !== "number") {
    throw new ValidationError("score must be a whole number from 1 to 5.");
  }
  const aspects = aspectsOf(input.aspects);
  const text = str(input.text, "text");
  const useCase = str(input.use_case, "use_case");
  const version = str(input.version, "version");
  const pros = strs(input.pros, "pros");
  const cons = strs(input.cons, "cons");
  const tags = strs(input.tags, "tags");
  const { scope: _local, ...fields } = cleanReview({
    offering,
    scope: "private",
    ...(useCase !== undefined ? { use_case: useCase } : {}),
    ...(score !== undefined ? { score: parseScore("score", score) as number } : {}),
    ...(aspects ? { aspects } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(pros ? { pros } : {}),
    ...(cons ? { cons } : {}),
    ...(tags ? { tags } : {}),
    ...(version !== undefined ? { version } : {}),
  });
  return { ...fields, scope };
}

function cleanSharedNote(input: NoteInput, offering: string, scope: SharedScope): NoteFields {
  const useCase = str(input.use_case, "use_case");
  const verdict = str(input.verdict, "verdict");
  if (!useCase || !verdict) throw new ValidationError("A note needs use_case and verdict.");
  const text = str(input.text, "text");
  const version = str(input.version, "version");
  const source = str(input.source, "source");
  const lists = Object.fromEntries(
    (["strengths", "weaknesses", "limitations", "tags"] as const)
      .map((k) => [k, strs(input[k], k)] as const)
      .filter(([, v]) => v !== undefined),
  );
  const { scope: _local, ...fields } = cleanNote({
    offering,
    use_case: useCase,
    verdict,
    scope: "private",
    ...lists,
    ...(text !== undefined ? { text } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(source !== undefined ? { source } : {}),
  });
  return { ...fields, scope };
}

function offeringOf(ref: unknown): string {
  const value = str(ref, "offering");
  if (!value) throw new ValidationError("offering is required (<provider>:<model id>).");
  return offeringRef(buildOfferings(), value);
}

/**
 * The job id when it is a successful job of the caller's own account on this
 * server that ran the offering's provider and model; refused otherwise.
 */
async function verifiedJob(ctx: ReviewsContext, jobId: string, offering: string): Promise<string> {
  if (!ctx.jobs) {
    throw new ValidationError(
      "This server runs no jobs, so job_id cannot be verified; leave it out to post an unverified review.",
    );
  }
  const record = await ctx.jobs.store.ownedBy(jobId, ctx.userId);
  if (!record) {
    throw new ValidationError(
      `No job ${jobId} of yours on this server (jobs are kept for 7 days).`,
    );
  }
  const colon = offering.indexOf(":");
  const provider = offering.slice(0, colon);
  const model = offering.slice(colon + 1);
  if (!record.provider || !record.model) {
    throw new ValidationError(
      `Job ${jobId} has no recorded model (it ran before models were recorded, with a fallback route, or without a fixed --model), so it cannot back a review.`,
    );
  }
  if (record.provider !== provider) {
    throw new ValidationError(`Job ${jobId} ran on ${record.provider}, not ${provider}.`);
  }
  if (record.model !== model) {
    throw new ValidationError(
      `Job ${jobId} ran ${record.provider}:${record.model}, not ${offering}.`,
    );
  }
  const view = await ctx.jobs.backend.status(jobId);
  if (view?.status !== "succeeded") {
    throw new ValidationError(
      `Job ${jobId} did not succeed; only a successful job backs a review.`,
    );
  }
  return jobId;
}

// ---------------------------------------------------------------- writes

const payload = (body: Record<string, unknown>) => ({
  schema: CATALOG_SCHEMA,
  ...body,
  user_content: USER_CONTENT_NOTICE,
});

/** Add the caller's review, or update their review of the same offering and use case. */
export async function saveReview(
  context: ReviewsContext | undefined,
  input: ReviewInput,
): Promise<Record<string, unknown>> {
  const ctx = need(context);
  const offering = offeringOf(input.offering);
  const scopeArg = str(input.scope, "scope");
  const { scope, ...rest } = cleanShared(input, offering, parseSharedScope(scopeArg));
  // Without a scope, an update of the same offering and use case keeps the stored one (the book decides).
  const fields: SaveReviewFields = scopeArg === undefined ? rest : { ...rest, scope };
  const jobId = str(input.job_id, "job_id");
  if (jobId) fields.job_id = await verifiedJob(ctx, jobId, offering);
  const saved = await book(() => ctx.book.saveReview(ctx.userId, fields));
  return payload({ review: reviewView(saved, ctx.userId) });
}

/** Change fields of the caller's own review `id`; null clears one. */
export async function updateReview(
  context: ReviewsContext | undefined,
  id: string,
  input: ReviewInput,
): Promise<Record<string, unknown>> {
  const ctx = need(context);
  const prev = (await book(() => ctx.book.reviews())).find(
    (r) => r.id === id && r.author === ctx.userId,
  );
  if (!prev) throw new SharedReviewError(`No review ${id} of yours on this server.`, "not_found");
  const { id: _id, author: _a, created_at: _c, updated_at: _u, ...before } = prev;
  const next = merged<ReviewInput>(before as ReviewInput, {
    ...input,
    offering: undefined,
  });
  const fields = cleanShared(next, prev.offering, parseSharedScope(str(next.scope, "scope")));
  const jobId = str(next.job_id, "job_id");
  if (jobId) {
    fields.job_id = jobId === prev.job_id ? jobId : await verifiedJob(ctx, jobId, prev.offering);
  }
  const saved = await book(() => ctx.book.replaceReview(ctx.userId, id, fields));
  return payload({ review: reviewView(saved, ctx.userId) });
}

export async function deleteReview(
  context: ReviewsContext | undefined,
  id: string,
): Promise<Record<string, unknown>> {
  const ctx = need(context);
  if (!(await book(() => ctx.book.deleteReview(ctx.userId, id, ctx.moderator)))) {
    throw new SharedReviewError(`No review ${id} you may remove on this server.`, "not_found");
  }
  return { schema: CATALOG_SCHEMA, removed: id };
}

export async function addNote(
  context: ReviewsContext | undefined,
  input: NoteInput,
): Promise<Record<string, unknown>> {
  const ctx = need(context);
  const offering = offeringOf(input.offering);
  const fields = cleanSharedNote(input, offering, parseSharedScope(str(input.scope, "scope")));
  const saved = await book(() => ctx.book.addNote(ctx.userId, fields));
  return payload({ note: noteView(saved, ctx.userId) });
}

export async function updateNote(
  context: ReviewsContext | undefined,
  id: string,
  input: NoteInput,
): Promise<Record<string, unknown>> {
  const ctx = need(context);
  const prev = (await book(() => ctx.book.notes())).find(
    (n) => n.id === id && n.author === ctx.userId,
  );
  if (!prev) throw new SharedReviewError(`No note ${id} of yours on this server.`, "not_found");
  const { id: _id, author: _a, created_at: _c, updated_at: _u, ...before } = prev;
  const next = merged<NoteInput>(before as NoteInput, { ...input, offering: undefined });
  const fields = cleanSharedNote(next, prev.offering, parseSharedScope(str(next.scope, "scope")));
  const saved = await book(() => ctx.book.replaceNote(ctx.userId, id, fields));
  return payload({ note: noteView(saved, ctx.userId) });
}

export async function deleteNote(
  context: ReviewsContext | undefined,
  id: string,
): Promise<Record<string, unknown>> {
  const ctx = need(context);
  if (!(await book(() => ctx.book.deleteNote(ctx.userId, id, ctx.moderator)))) {
    throw new SharedReviewError(`No note ${id} you may remove on this server.`, "not_found");
  }
  return { schema: CATALOG_SCHEMA, removed: id };
}

// ---------------------------------------------------------------- views

export const MAX_PAGE = 100;
const DEFAULT_PAGE = 50;

export interface SharedViewQuery {
  offering?: string;
  use_case?: string;
  scope?: string;
  mine?: boolean;
  limit?: number;
  offset?: number;
}

const newestFirst = (a: { updated_at: string }, b: { updated_at: string }) =>
  b.updated_at.localeCompare(a.updated_at);

/** The reviews view: team and public reviews and notes, newest first, with rating summaries. */
export async function reviewsView(
  context: ReviewsContext | undefined,
  q: SharedViewQuery,
): Promise<Record<string, unknown>> {
  const ctx = need(context);
  const offering = q.offering ? offeringOf(q.offering) : undefined;
  const useCase = slug("use case", q.use_case, LIMITS.useCase);
  const scope = q.scope === undefined ? undefined : parseSharedScope(q.scope);
  const limit = Math.min(Math.max(1, Math.trunc(q.limit ?? DEFAULT_PAGE)), MAX_PAGE);
  const offset = Math.max(0, Math.trunc(q.offset ?? 0));
  const keep = (r: { offering: string; use_case?: string; scope: SharedScope; author: string }) =>
    (!offering || r.offering === offering) &&
    (!useCase || r.use_case === useCase) &&
    (!scope || r.scope === scope) &&
    (!q.mine || r.author === ctx.userId);
  const [allReviews, allNotes] = await Promise.all([
    book(() => ctx.book.reviews()),
    book(() => ctx.book.notes()),
  ]);
  const reviews = allReviews.filter(keep).sort(newestFirst);
  const notes = allNotes.filter(keep).sort(newestFirst);
  const byOffering = new Map<string, StoredReview[]>();
  for (const r of reviews) byOffering.set(r.offering, [...(byOffering.get(r.offering) ?? []), r]);
  const summaries = Object.fromEntries(
    [...byOffering].map(([id, rows]) => [id, summarizeShared(ratingsOf(rows))]),
  );
  return payload({
    view: "reviews",
    scopes: SHARED_SCOPES,
    total: { reviews: reviews.length, notes: notes.length },
    limit,
    offset,
    reviews: reviews.slice(offset, offset + limit).map((r) => reviewView(r, ctx.userId)),
    notes: notes.slice(offset, offset + limit).map((n) => noteView(n, ctx.userId)),
    summaries,
  });
}

export interface RecommendQuery {
  task?: string;
  use_case?: string;
  provider?: string;
  family?: string;
  ready?: boolean;
  resolution?: string;
  duration_s?: number;
  audio?: boolean;
  aspect_ratio?: string;
  images?: number;
}

/**
 * The recommend view: the CLI's explainable ranking with the price for this
 * exact request and, when the server has a review store, the team and public
 * rating as the `shared_rating` factor. The server keeps no run ledger and no
 * private reviews, so reliability and the caller's own ratings stay absent.
 */
export async function recommendView(
  context: ReviewsContext | undefined,
  ready: (provider: string) => boolean,
  q: RecommendQuery,
): Promise<Record<string, unknown>> {
  const request = quoteRequestOf({ view: "compare", ...q });
  if (!request.task) throw new ValidationError("recommend needs a task.");
  const useCase = slug("use case", q.use_case, LIMITS.useCase);
  const offerings = buildOfferings().filter(
    (o) => (!q.provider || o.provider === q.provider) && (!q.family || o.family === q.family),
  );
  const shared = await sharedRatings(context);
  const result = recommend({
    offerings,
    request,
    ...(useCase ? { use_case: useCase } : {}),
    usage: [],
    reviews: [],
    notes: [],
    ready,
    ready_only: Boolean(q.ready),
    ...(shared ? { shared } : {}),
  });
  return payload({
    view: "recommend",
    ...result,
    evidence: {
      shared_rating: shared ? "team and public reviews on this server" : NO_REVIEW_STORE,
      reliability: "not on the server: multix catalog recommend reads your local run ledger",
      rating: "not on the server: your private and project reviews stay on your machine",
    },
  });
}

/** Every team and public rating on this server; undefined without a review store. */
export async function sharedRatings(
  context: ReviewsContext | undefined,
): Promise<ReturnType<typeof ratingsOf> | undefined> {
  return context ? ratingsOf(await book(() => context.book.reviews())) : undefined;
}

/**
 * The usage view. The account's usage ledger counts runs, cost and latency by
 * provider, model and command, not by catalog offering yet, so this view
 * returns no rows and says where usage is counted instead of guessing.
 */
export function usageView(by: string | undefined): Record<string, unknown> {
  const group = by ?? "offering";
  if (!(USAGE_GROUPS as readonly string[]).includes(group)) {
    throw new ValidationError(`Invalid by: ${group}. Valid: ${USAGE_GROUPS.join(", ")}`);
  }
  return {
    schema: CATALOG_SCHEMA,
    view: "usage",
    by: group,
    scope: "multix server",
    usage: [],
    ledger: {
      available: false,
      reason:
        "Usage is not grouped by offering on this server yet. multix_usage, GET /api/v1/usage/summary and the dashboard show what your account used and spent; multix catalog usage counts the runs in the run ledger on your machine.",
    },
  };
}
