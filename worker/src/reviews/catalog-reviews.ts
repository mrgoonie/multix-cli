/**
 * The Durable Object behind MULTIX_REVIEWS: one per server (SHARED_REVIEWS_NAME)
 * holding its team and public catalogue reviews and notes. The logic lives in
 * ReviewBook (review-book.ts); this class binds it to Durable Object storage
 * and runs every write inside blockConcurrencyWhile (errors are carried out of
 * the block, never thrown in it).
 */

import { DurableObject } from "cloudflare:workers";
import {
  type BookStorage,
  type NoteFields,
  ReviewBook,
  type ReviewBookStub,
  type ReviewFields,
  type SaveReviewFields,
  type StoredNote,
  type StoredReview,
} from "./review-book.js";

export class CatalogReviews extends DurableObject implements ReviewBookStub {
  private readonly book: ReviewBook;

  /** `now` is for tests; the runtime constructs the object with (ctx, env). */
  constructor(ctx: DurableObjectState, env: unknown, now: () => number = Date.now) {
    super(ctx, env as never);
    this.book = new ReviewBook(ctx.storage as unknown as BookStorage, now);
  }

  /**
   * Run one write alone: caps, the write limit and job uniqueness read, then
   * write. An exception thrown inside blockConcurrencyWhile terminates and
   * resets the object, so a refusal (ReviewBookError) or any other error is
   * caught inside, returned as a tagged result and rethrown outside, where it
   * fails only this call. Input gates alone would serialise these
   * storage-only writes on Cloudflare, but the self-hosted runtime's storage
   * adapter has no input gates, so the explicit block stays.
   */
  private async write<T>(fn: () => Promise<T>): Promise<T> {
    const outcome = await this.ctx.blockConcurrencyWhile(
      async (): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> => {
        try {
          return { ok: true, value: await fn() };
        } catch (error) {
          return { ok: false, error };
        }
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  async reviews(): Promise<StoredReview[]> {
    return this.book.reviews();
  }

  async notes(): Promise<StoredNote[]> {
    return this.book.notes();
  }

  async saveReview(author: string, fields: SaveReviewFields): Promise<StoredReview> {
    return this.write(() => this.book.saveReview(author, fields));
  }

  async replaceReview(author: string, id: string, fields: ReviewFields): Promise<StoredReview> {
    return this.write(() => this.book.replaceReview(author, id, fields));
  }

  async deleteReview(author: string, id: string, moderator: boolean): Promise<boolean> {
    return this.write(() => this.book.deleteReview(author, id, moderator));
  }

  async addNote(author: string, fields: NoteFields): Promise<StoredNote> {
    return this.write(() => this.book.addNote(author, fields));
  }

  async replaceNote(author: string, id: string, fields: NoteFields): Promise<StoredNote> {
    return this.write(() => this.book.replaceNote(author, id, fields));
  }

  async deleteNote(author: string, id: string, moderator: boolean): Promise<boolean> {
    return this.write(() => this.book.deleteNote(author, id, moderator));
  }
}
