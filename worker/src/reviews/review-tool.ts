/**
 * `multix_model_review`: write the caller's team and public catalogue reviews
 * and use-case notes on this server. Reading goes through
 * multix_model_catalog (view reviews). Only the author changes a record; a
 * moderator (MULTIX_REVIEW_MODERATORS) may also delete one.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { REVIEW_ASPECTS } from "../../../src/catalog/catalog-types.js";
import { LIMITS } from "../../../src/catalog/reviews.js";
import { SHARED_SCOPES } from "../../../src/catalog/shared-reviews.js";
import { ValidationError } from "../../../src/core/errors.js";
import type { RunToolFn } from "../jobs/job-tools.js";
import { toolInput } from "../jobs/tool-input-schema.js";
import { REVIEW_CAPS } from "./review-book.js";
import {
  type NoteInput,
  type ReviewInput,
  type ReviewsContext,
  addNote,
  deleteNote,
  deleteReview,
  saveReview,
  updateNote,
  updateReview,
} from "./shared-review-service.js";

export const REVIEW_ACTIONS = [
  "save_review",
  "update_review",
  "delete_review",
  "add_note",
  "update_note",
  "delete_note",
] as const;

const text = (max: number) => z.string().max(max * 8);
const list = z.array(text(LIMITS.item)).max(LIMITS.items);
const clearable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

function required<T>(value: T | undefined, field: string, action: string): T {
  if (value === undefined) throw new ValidationError(`${field} is required for action=${action}`);
  return value;
}

export function registerReviewTool(
  server: McpServer,
  ctx: ReviewsContext,
  runTool: RunToolFn,
): void {
  server.registerTool(
    "multix_model_review",
    {
      title: "multix team and public model reviews",
      description: `Write your team or public review or use-case note of a model offering (<provider>:<model>) on this multix server. save_review adds a review or updates yours for the same offering and use case (score 1-5, aspects, text, pros, cons, tags, version); pass job_id of a successful multix_run job of yours that ran that provider and model (with --model or the command's default model, no --fallback) to mark it verified (refused otherwise). update_review / update_note change your own record by id (null clears a field); delete_* removes it. add_note: verdict recommended, avoid or mixed for a use case. scope: team or public (team for a new review; saving again without scope keeps the stored one); every account of this server (its team) reads both, and they feed the shared rating in multix_model_catalog view recommend. Text is scrubbed of URL queries, key-shaped tokens and e-mail addresses. At most ${REVIEW_CAPS.writesPerHour} writes per hour. Read them with multix_model_catalog view reviews.`,
      inputSchema: toolInput({
        action: z.enum(REVIEW_ACTIONS),
        id: z
          .string()
          .regex(/^[rn]_[a-z0-9]{1,30}$/)
          .optional()
          .describe("update_* and delete_*: the record id"),
        offering: z
          .string()
          .max(250)
          .optional()
          .describe("save_review, add_note: <provider>:<model>"),
        scope: z
          .enum(SHARED_SCOPES)
          .optional()
          .describe(
            "team or public; omitted: team for a new record, the stored scope on save_review of an existing one",
          ),
        use_case: clearable(z.string().max(LIMITS.useCase * 2)).describe(
          "Use case, e.g. product-ugc (one review per offering and use case)",
        ),
        score: clearable(z.number().int().min(1).max(5)).describe("Stars 1-5"),
        aspects: clearable(z.partialRecord(z.enum(REVIEW_ASPECTS), z.number().int().min(1).max(5))),
        text: clearable(text(LIMITS.text)).describe(`At most ${LIMITS.text} characters`),
        pros: clearable(list),
        cons: clearable(list),
        tags: clearable(list),
        version: clearable(text(LIMITS.version)).describe("Model version the record is about"),
        job_id: clearable(z.string().max(64)).describe(
          "save_review / update_review: a successful multix_run job of yours that ran this offering's provider and model",
        ),
        verdict: z.enum(["recommended", "avoid", "mixed"]).optional().describe("Notes"),
        strengths: clearable(list),
        weaknesses: clearable(list),
        limitations: clearable(list),
        source: clearable(text(LIMITS.item)).describe("Notes: where the finding comes from"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) =>
      runTool("multix_model_review", { action: args.action, id: args.id }, async () => {
        const { action, id, ...fields } = args;
        switch (action) {
          case "save_review":
            return saveReview(ctx, fields as ReviewInput);
          case "update_review":
            return updateReview(ctx, required(id, "id", action), fields as ReviewInput);
          case "delete_review":
            return deleteReview(ctx, required(id, "id", action));
          case "add_note":
            return addNote(ctx, fields as NoteInput);
          case "update_note":
            return updateNote(ctx, required(id, "id", action), fields as NoteInput);
          case "delete_note":
            return deleteNote(ctx, required(id, "id", action));
        }
      }),
  );
}
