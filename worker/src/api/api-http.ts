/**
 * Request and response helpers for the REST API: JSON bodies with a size
 * limit, the `{ "error": { "code", "message" } }` error shape, and mapping
 * of thrown errors to HTTP statuses. Error messages never carry submitted
 * values; job output is scrubbed by the job runner before it gets here.
 */

import { BudgetError, MultixError } from "../../../src/core/errors.js";
import { MAX_BODY_BYTES } from "../config.js";
import { BodyTooLargeError, readBodyLimited } from "../http-guards.js";
import { json } from "../http-responses.js";
import {
  BudgetBlockedError,
  JobCapacityError,
  JobNotFoundError,
  LedgerUnavailableError,
} from "../jobs/job-runner.js";
import { LibraryError, type LibraryErrorCode } from "../library/library-errors.js";
import { logEvent, sanitizeText } from "../redaction.js";
import { SharedReviewError } from "../reviews/shared-review-service.js";
import { registryRefusal } from "../skills/skill-registry.js";
import { WorkflowError, type WorkflowErrorReason } from "../skills/workflow-manager.js";

export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "insufficient_scope"
  | "not_found"
  | "method_not_allowed"
  | "conflict"
  | "already_claimed"
  | "payload_too_large"
  | "unsupported_media_type"
  | "rate_limited"
  | "busy"
  | "limit_reached"
  | "unavailable"
  | "storage_check_failed"
  | "budget_exceeded"
  | LibraryErrorCode
  | "internal";

const SHARED_REVIEW_STATUS: Record<SharedReviewError["reason"], [number, ApiErrorCode]> = {
  invalid: [400, "bad_request"],
  not_found: [404, "not_found"],
  conflict: [409, "conflict"],
  rate_limited: [429, "rate_limited"],
  limit: [409, "limit_reached"],
  unavailable: [503, "unavailable"],
};

/** A failure with a fixed code and a caller-safe message. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function apiError(
  status: number,
  code: ApiErrorCode,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return json(status, { error: { code, message } }, headers);
}

/** Parse a JSON object body (application/json, at most `maxBytes`, MAX_BODY_BYTES by default). */
export async function readJsonObject(
  request: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json\b/i.test(type)) {
    throw new ApiError(415, "unsupported_media_type", "Send the body as application/json");
  }
  let body: unknown;
  try {
    body = JSON.parse(await readBodyLimited(request, maxBytes));
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      throw new ApiError(413, "payload_too_large", `The body must be at most ${maxBytes} bytes`);
    }
    throw new ApiError(400, "bad_request", "The body is not valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "bad_request", "The body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

const WORKFLOW_STATUS: Record<WorkflowErrorReason, [number, ApiErrorCode]> = {
  invalid: [400, "bad_request"],
  not_found: [404, "not_found"],
  not_authorized: [403, "forbidden"],
  conflict: [409, "conflict"],
  busy: [429, "busy"],
  unavailable: [503, "unavailable"],
};

/**
 * Turn a thrown error into a response. Expected errors keep their message
 * (validation, unknown job, capacity, budget block) after the caller's key values, bearer
 * tokens and URL query strings are scrubbed; anything else is logged and
 * becomes a generic 500.
 */
export function errorResponse(
  error: unknown,
  route: string,
  secrets: readonly string[] = [],
): Response {
  if (error instanceof ApiError) {
    return apiError(error.status, error.code, error.message, error.headers);
  }
  if (error instanceof LibraryError) {
    return apiError(error.status, error.code, sanitizeText(error.message, secrets));
  }
  if (error instanceof JobNotFoundError) return apiError(404, "not_found", error.message);
  if (error instanceof JobCapacityError) {
    return apiError(429, "busy", error.message, { "retry-after": "60" });
  }
  if (error instanceof WorkflowError) {
    const [status, code] = WORKFLOW_STATUS[error.reason];
    return apiError(status, code, sanitizeText(error.message, secrets));
  }
  if (error instanceof SharedReviewError) {
    const [status, code] = SHARED_REVIEW_STATUS[error.reason];
    return apiError(status, code, sanitizeText(error.message, secrets), {
      ...(error.reason === "rate_limited" ? { "retry-after": "3600" } : {}),
    });
  }
  const refusal = registryRefusal(error);
  if (refusal && refusal !== "corrupt") {
    const message = (error as Error).message;
    if (refusal === "not_found") return apiError(404, "not_found", message);
    if (refusal === "conflict") return apiError(409, "conflict", message);
    return apiError(400, "bad_request", message);
  }
  // Before MultixError: a budget block is a ValidationError too, but not a malformed request.
  if (error instanceof BudgetBlockedError) {
    return apiError(402, "budget_exceeded", sanitizeText(error.message, secrets));
  }
  if (error instanceof LedgerUnavailableError) {
    return apiError(503, "unavailable", error.message, { "retry-after": "10" });
  }
  if (error instanceof BudgetError) {
    // `code` stays bad_request; `reason` tells a missing budget, an unknown price and an exceeded one apart.
    const message = sanitizeText(error.message, secrets);
    return json(400, { error: { code: "bad_request", message, reason: error.code } });
  }
  if (error instanceof MultixError) {
    return apiError(400, "bad_request", sanitizeText(error.message, secrets));
  }
  logEvent("error", "api_error", {
    route,
    error: error instanceof Error ? error.name : "unknown",
  });
  return apiError(500, "internal", "Internal error");
}
