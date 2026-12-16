/**
 * Team and public reviews, kept on a multix server (the MCP Worker or the
 * self-hosted server) rather than on one machine. Runtime-neutral pieces the
 * server and its tests share: the scopes, the records as a reader sees them,
 * offering references, and the shared rating summary that `recommend` uses as
 * its `shared_rating` factor.
 *
 * Who reads what: every account that may use the server reads its team and
 * public reviews; only the author edits or deletes one (a moderator listed by
 * the operator may also delete). The author's account is never returned, and
 * the job behind a verified review is shown to its author only. Text is
 * scrubbed like a local review (cleanReview) and stays user-written data.
 */

import { ValidationError } from "../core/errors.js";
import { PROVIDER_INFO, findOfferings } from "./catalog-build.js";
import type { Offering, Review, UseCaseNote } from "./catalog-types.js";
import { parseOffering } from "./reviews.js";

export type SharedScope = "team" | "public";
export const SHARED_SCOPES: readonly SharedScope[] = ["team", "public"];

/** Accounts whose ratings an offering needs before the shared rating counts in `recommend`. */
export const MIN_SHARED_RATINGS = 5;

/** A team or public review as a reader sees it. */
export interface SharedReview extends Omit<Review, "scope" | "verified_usage"> {
  scope: SharedScope;
  /** Tied to a successful job the author's own account ran on this server. */
  verified: boolean;
  /** Written by the caller; only the author may edit it. */
  mine: boolean;
  /** The job behind a verified review; returned to its author only. */
  job_id?: string;
}

/** A team or public use-case note as a reader sees it. */
export interface SharedNote extends Omit<UseCaseNote, "scope"> {
  scope: SharedScope;
  mine: boolean;
}

/** One rating as the shared summary counts it. `author` is an opaque key, never returned. */
export interface SharedRating {
  offering: string;
  use_case?: string;
  score: number;
  scope: SharedScope;
  verified: boolean;
  author: string;
  updated_at: string;
}

export interface SharedSourceSummary {
  /** Accounts whose rating counts (one rating per account). */
  accounts: number;
  /** Mean score, null without ratings. */
  average: number | null;
}

export interface SharedRatingSummary extends SharedSourceSummary {
  /** Counted ratings tied to a job of the author's account on this server. */
  verified: number;
  by_source: Record<SharedScope, SharedSourceSummary>;
}

export function parseSharedScope(value: string | undefined): SharedScope {
  const v = (value ?? "team").toLowerCase();
  if ((SHARED_SCOPES as readonly string[]).includes(v)) return v as SharedScope;
  throw new ValidationError(`Invalid scope ${value}. Valid: ${SHARED_SCOPES.join(", ")}`);
}

const mean = (scores: number[]): number | null =>
  scores.length
    ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100
    : null;

/**
 * Shared ratings summarized with one rating per account (its latest), so one
 * account rating many use cases, or rating again, counts once.
 */
export function summarizeShared(ratings: readonly SharedRating[]): SharedRatingSummary {
  const latest = new Map<string, SharedRating>();
  for (const r of ratings) {
    const prev = latest.get(r.author);
    if (!prev || r.updated_at > prev.updated_at) latest.set(r.author, r);
  }
  const counted = [...latest.values()];
  const source = (scope: SharedScope): SharedSourceSummary => {
    const scores = counted.filter((r) => r.scope === scope).map((r) => r.score);
    return { accounts: scores.length, average: mean(scores) };
  };
  return {
    accounts: counted.length,
    average: mean(counted.map((r) => r.score)),
    verified: counted.filter((r) => r.verified).length,
    by_source: { team: source("team"), public: source("public") },
  };
}

/** One offering by "<provider>:<model>" or an unambiguous model id. */
export function oneOffering(offerings: Offering[], ref: string): Offering {
  const found = findOfferings(offerings, ref);
  if (found.length === 1) return found[0] as Offering;
  if (found.length > 1) {
    throw new ValidationError(
      `${ref} is offered by ${found.map((o) => o.provider).join(", ")}; use one of ${found.map((o) => o.id).join(", ")}.`,
    );
  }
  throw new ValidationError(`No offering ${ref}. List them: multix catalog models`);
}

/** Offering id a review or note is about: a catalogue id, or any well-formed id of a known provider. */
export function offeringRef(offerings: Offering[], ref: string): string {
  const found = findOfferings(offerings, ref);
  if (found.length === 1) return (found[0] as Offering).id;
  if (found.length > 1) return oneOffering(offerings, ref).id;
  return parseOffering(
    ref,
    new Set([...Object.keys(PROVIDER_INFO), ...offerings.map((o) => o.provider)]),
  );
}
