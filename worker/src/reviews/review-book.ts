/**
 * Team and public catalogue reviews and use-case notes of one multix server,
 * kept by one Durable Object (catalog-reviews.ts,
 * `MULTIX_REVIEWS.getByName(SHARED_REVIEWS_NAME)`), so
 * ownership checks, the per-account write limit and the caps are strongly
 * consistent (an object runs one write at a time, inside
 * blockConcurrencyWhile).
 *
 * Storage keys:
 *   r:<id>      StoredReview
 *   n:<id>      StoredNote
 *   w:<author>  write times (epoch ms) of the last hour, for the write limit
 *
 * The Worker validates and scrubs every field (shared-review-service.ts)
 * before it calls here, and passes the authenticated account as `author`.
 * Records keep the author's account id so only the author may change them;
 * the Worker never returns it. A job backs at most one review, and the Worker
 * checked that it is a successful job of the author's own account before it
 * hands its id over.
 */

import type { Review, UseCaseNote } from "../../../src/catalog/catalog-types.js";
import type { SharedScope } from "../../../src/catalog/shared-reviews.js";

/** Durable Object name of the server's shared reviews (account ids are `gh-…`/`local-…`). */
export const SHARED_REVIEWS_NAME = "catalog:shared";

export const REVIEW_CAPS = {
  /** Writes (save, update) one account may make per hour; removals are not counted. */
  writesPerHour: 30,
  /** Reviews one account may keep on the server. */
  reviewsPerAccount: 200,
  /** Notes one account may keep on the server. */
  notesPerAccount: 200,
  /** Notes one account may keep per offering and use case. */
  notesPerUseCase: 5,
  /** Reviews (and, separately, notes) the whole server keeps. */
  records: 5000,
} as const;

const HOUR_MS = 60 * 60 * 1000;

type ReviewBody = Omit<Review, "id" | "scope" | "verified_usage" | "created_at" | "updated_at">;
type NoteBody = Omit<UseCaseNote, "id" | "scope" | "created_at" | "updated_at">;

export interface ReviewFields extends ReviewBody {
  scope: SharedScope;
  /** A successful job of the author's account (checked by the Worker). */
  job_id?: string;
}

/** saveReview fields: without a scope, an update keeps the stored one and a new review is `team`. */
export type SaveReviewFields = Omit<ReviewFields, "scope"> & { scope?: SharedScope };

/** Scope of a review saved without one. */
export const DEFAULT_SHARED_SCOPE: SharedScope = "team";

export interface NoteFields extends NoteBody {
  scope: SharedScope;
}

interface Stamps {
  id: string;
  author: string;
  created_at: string;
  updated_at: string;
}

export type StoredReview = ReviewFields & Stamps;
export type StoredNote = NoteFields & Stamps;

export type ReviewBookReason = "invalid" | "not_found" | "conflict" | "rate_limited" | "limit";

/**
 * A refused write; the message is safe to show the caller. Durable Object
 * calls rethrow it as a plain Error that keeps `name` and `reason`.
 */
export class ReviewBookError extends Error {
  override name = "ReviewBookError";
  constructor(
    message: string,
    readonly reason: ReviewBookReason,
  ) {
    super(message);
  }
}

const REASONS: ReadonlySet<string> = new Set<ReviewBookReason>([
  "invalid",
  "not_found",
  "conflict",
  "rate_limited",
  "limit",
]);

/** The reason of a review book refusal, also across a Durable Object call. */
export function reviewBookRefusal(error: unknown): ReviewBookReason | undefined {
  if (!(error instanceof Error) || error.name !== "ReviewBookError") return undefined;
  const reason = (error as { reason?: unknown }).reason;
  return typeof reason === "string" && REASONS.has(reason)
    ? (reason as ReviewBookReason)
    : undefined;
}

export interface BookStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<number>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

/** Calls the Worker makes; `author` is the authenticated account. */
export interface ReviewBookStub {
  reviews(): Promise<StoredReview[]>;
  notes(): Promise<StoredNote[]>;
  saveReview(author: string, fields: SaveReviewFields): Promise<StoredReview>;
  replaceReview(author: string, id: string, fields: ReviewFields): Promise<StoredReview>;
  deleteReview(author: string, id: string, moderator: boolean): Promise<boolean>;
  addNote(author: string, fields: NoteFields): Promise<StoredNote>;
  replaceNote(author: string, id: string, fields: NoteFields): Promise<StoredNote>;
  deleteNote(author: string, id: string, moderator: boolean): Promise<boolean>;
}

export interface ReviewBookNamespace {
  getByName(name: string): ReviewBookStub;
}

const RECORD_ID = /^[rn]_[a-z0-9]{1,30}$/;

function newId(prefix: "r" | "n", now: number): string {
  const random = crypto.getRandomValues(new Uint8Array(6));
  return `${prefix}_${now.toString(36)}${[...random].map((b) => (b % 36).toString(36)).join("")}`;
}

/** The storage logic, apart from the Durable Object so tests can drive it directly. */
export class ReviewBook {
  constructor(
    private readonly storage: BookStorage,
    private readonly now: () => number = Date.now,
  ) {}

  async reviews(): Promise<StoredReview[]> {
    return [...(await this.storage.list<StoredReview>({ prefix: "r:" })).values()];
  }

  async notes(): Promise<StoredNote[]> {
    return [...(await this.storage.list<StoredNote>({ prefix: "n:" })).values()];
  }

  /** Throws when `author` made REVIEW_CAPS.writesPerHour writes in the last hour; else records one. */
  private async countWrite(author: string, entries: Record<string, unknown>): Promise<void> {
    const now = this.now();
    const recent = ((await this.storage.get<number[]>(`w:${author}`)) ?? []).filter(
      (t) => t > now - HOUR_MS,
    );
    if (recent.length >= REVIEW_CAPS.writesPerHour) {
      throw new ReviewBookError(
        `rate limited: at most ${REVIEW_CAPS.writesPerHour} review and note writes per hour; try again later`,
        "rate_limited",
      );
    }
    entries[`w:${author}`] = [...recent, now];
  }

  private refuseSharedJob(reviews: StoredReview[], jobId: string | undefined, self?: string) {
    if (!jobId) return;
    const holder = reviews.find((r) => r.job_id === jobId && r.id !== self);
    if (holder) {
      throw new ReviewBookError(
        `Job ${jobId} already backs review ${holder.id}; a job can back one review.`,
        "conflict",
      );
    }
  }

  /**
   * Add a review, or update the author's review of the same offering and use
   * case (one per account): fields given now replace the stored ones, the
   * others (the scope included) are kept.
   */
  async saveReview(author: string, fields: SaveReviewFields): Promise<StoredReview> {
    const all = await this.reviews();
    const prev = all.find(
      (r) =>
        r.author === author &&
        r.offering === fields.offering &&
        (r.use_case ?? "") === (fields.use_case ?? ""),
    );
    if (!prev) this.checkCaps(all, author, "review");
    this.refuseSharedJob(all, fields.job_id, prev?.id);
    const entries: Record<string, unknown> = {};
    await this.countWrite(author, entries);
    const at = new Date(this.now()).toISOString();
    const review: StoredReview = {
      ...prev,
      ...fields,
      scope: fields.scope ?? prev?.scope ?? DEFAULT_SHARED_SCOPE,
      id: prev?.id ?? newId("r", this.now()),
      author,
      created_at: prev?.created_at ?? at,
      updated_at: at,
    };
    entries[`r:${review.id}`] = review;
    await this.storage.put(entries);
    return review;
  }

  /** Replace every field of the author's review `id` (the Worker merged them). */
  async replaceReview(author: string, id: string, fields: ReviewFields): Promise<StoredReview> {
    const all = await this.reviews();
    const prev = this.own(all, author, id, "review");
    const clash = all.find(
      (r) =>
        r.id !== id &&
        r.author === author &&
        r.offering === fields.offering &&
        (r.use_case ?? "") === (fields.use_case ?? ""),
    );
    if (clash) {
      throw new ReviewBookError(
        `You already have review ${clash.id} for this offering and use case; edit that one.`,
        "conflict",
      );
    }
    this.refuseSharedJob(all, fields.job_id, id);
    const entries: Record<string, unknown> = {};
    await this.countWrite(author, entries);
    const review: StoredReview = {
      ...fields,
      id,
      author,
      created_at: prev.created_at,
      updated_at: new Date(this.now()).toISOString(),
    };
    entries[`r:${id}`] = review;
    await this.storage.put(entries);
    return review;
  }

  async addNote(author: string, fields: NoteFields): Promise<StoredNote> {
    const all = await this.notes();
    this.checkCaps(all, author, "note");
    this.checkNotesPerUseCase(all, author, fields);
    const entries: Record<string, unknown> = {};
    await this.countWrite(author, entries);
    const at = new Date(this.now()).toISOString();
    const note: StoredNote = {
      ...fields,
      id: newId("n", this.now()),
      author,
      created_at: at,
      updated_at: at,
    };
    entries[`n:${note.id}`] = note;
    await this.storage.put(entries);
    return note;
  }

  async replaceNote(author: string, id: string, fields: NoteFields): Promise<StoredNote> {
    const all = await this.notes();
    const prev = this.own(all, author, id, "note");
    this.checkNotesPerUseCase(all, author, fields, id);
    const entries: Record<string, unknown> = {};
    await this.countWrite(author, entries);
    const note: StoredNote = {
      ...fields,
      id,
      author,
      created_at: prev.created_at,
      updated_at: new Date(this.now()).toISOString(),
    };
    entries[`n:${id}`] = note;
    await this.storage.put(entries);
    return note;
  }

  /** Remove a review: its author, or a moderator, may. */
  async deleteReview(author: string, id: string, moderator: boolean): Promise<boolean> {
    return this.remove("r", author, id, moderator);
  }

  async deleteNote(author: string, id: string, moderator: boolean): Promise<boolean> {
    return this.remove("n", author, id, moderator);
  }

  private async remove(
    prefix: "r" | "n",
    author: string,
    id: string,
    moderator: boolean,
  ): Promise<boolean> {
    if (!RECORD_ID.test(id)) return false;
    const record = await this.storage.get<Stamps>(`${prefix}:${id}`);
    if (!record || (record.author !== author && !moderator)) return false;
    return (await this.storage.delete([`${prefix}:${id}`])) > 0;
  }

  /** The author's own record; anyone else's reads as missing (no probing other accounts' ids). */
  private own<T extends Stamps>(all: T[], author: string, id: string, kind: string): T {
    const record = all.find((r) => r.id === id);
    if (!record || record.author !== author) {
      throw new ReviewBookError(`No ${kind} ${id} of yours on this server.`, "not_found");
    }
    return record;
  }

  private checkCaps(all: Stamps[], author: string, kind: "review" | "note"): void {
    if (all.length >= REVIEW_CAPS.records) {
      throw new ReviewBookError(
        `This server keeps at most ${REVIEW_CAPS.records} shared ${kind}s.`,
        "limit",
      );
    }
    const cap = kind === "review" ? REVIEW_CAPS.reviewsPerAccount : REVIEW_CAPS.notesPerAccount;
    if (all.filter((r) => r.author === author).length >= cap) {
      throw new ReviewBookError(
        `At most ${cap} shared ${kind}s per account; remove one first.`,
        "limit",
      );
    }
  }

  private checkNotesPerUseCase(
    all: StoredNote[],
    author: string,
    fields: NoteFields,
    except?: string,
  ): void {
    const same = all.filter(
      (n) =>
        n.author === author &&
        n.offering === fields.offering &&
        n.use_case === fields.use_case &&
        n.id !== except,
    );
    if (same.length >= REVIEW_CAPS.notesPerUseCase) {
      throw new ReviewBookError(
        `At most ${REVIEW_CAPS.notesPerUseCase} of your notes per offering and use case; edit or remove one.`,
        "limit",
      );
    }
  }
}
