/**
 * REST routes for team and public catalogue reviews and notes. They call the
 * same service as multix_model_review, so validation, scrubbing, job
 * verification, ownership and the write limit are identical on both surfaces.
 *
 *   POST          /model-reviews        add a review, or update yours for the same offering and use case
 *   PATCH|DELETE  /model-reviews/{id}   change or remove your own review
 *   POST          /model-notes          add a use-case note
 *   PATCH|DELETE  /model-notes/{id}     change or remove your own note
 *
 * Reading is GET /model-catalog?view=reviews.
 */

import { json } from "../http-responses.js";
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
} from "../reviews/shared-review-service.js";
import { ApiError, readJsonObject } from "./api-http.js";

function methodNotAllowed(allow: string): never {
  throw new ApiError(405, "method_not_allowed", "Method not allowed", { allow });
}

export async function routeModelReviews(
  ctx: ReviewsContext | undefined,
  request: Request,
  parts: string[],
): Promise<Response> {
  const [id, extra] = parts;
  if (extra !== undefined) throw new ApiError(404, "not_found", "Not found");
  const method = request.method;
  if (!id) {
    if (method !== "POST") methodNotAllowed("POST");
    return json(200, await saveReview(ctx, (await readJsonObject(request)) as ReviewInput));
  }
  if (method === "PATCH") {
    return json(200, await updateReview(ctx, id, (await readJsonObject(request)) as ReviewInput));
  }
  if (method === "DELETE") return json(200, await deleteReview(ctx, id));
  methodNotAllowed("PATCH, DELETE");
}

export async function routeModelNotes(
  ctx: ReviewsContext | undefined,
  request: Request,
  parts: string[],
): Promise<Response> {
  const [id, extra] = parts;
  if (extra !== undefined) throw new ApiError(404, "not_found", "Not found");
  const method = request.method;
  if (!id) {
    if (method !== "POST") methodNotAllowed("POST");
    return json(201, await addNote(ctx, (await readJsonObject(request)) as NoteInput));
  }
  if (method === "PATCH") {
    return json(200, await updateNote(ctx, id, (await readJsonObject(request)) as NoteInput));
  }
  if (method === "DELETE") return json(200, await deleteNote(ctx, id));
  methodNotAllowed("PATCH, DELETE");
}
