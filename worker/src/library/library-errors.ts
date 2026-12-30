/**
 * What can go wrong with a library request. Every client (REST, MCP, CLI,
 * dashboard) reports the same `code`, so a caller can react to it without
 * reading the message. An id of another account answers exactly like an id
 * that does not exist.
 */

import { R2RequestError } from "../storage/r2-client.js";
import type { LineageProblem } from "./lineage-types.js";

export const LIBRARY_ERRORS = {
  bad_request: 400,
  /** The API key may not read the library. */
  insufficient_scope: 403,
  not_found: 404,
  folder_not_found: 404,
  project_not_found: 404,
  collection_not_found: 404,
  run_not_found: 404,
  version_not_found: 404,
  /** The account's prompt library holds as many entries as it may. */
  prompt_limit: 409,
  /** Only a job that succeeded can be saved. */
  job_not_ready: 409,
  alert_not_found: 404,
  backup_not_found: 404,
  restore_not_found: 404,
  /** There is no recovery key yet, or a restore was not given one. */
  recovery_key_needed: 409,
  /** There is a recovery key: replacing it has to be asked for. */
  recovery_key_exists: 409,
  /** The backup was made with another recovery key. */
  wrong_recovery_key: 422,
  /** Files of the backup are not there. */
  backup_incomplete: 409,
  /** What is stored is not what was backed up. Nothing was restored. */
  backup_corrupt: 422,
  /** Its format or schema is one this server does not know, or no longer knows. */
  backup_unsupported: 422,
  /** The backup is from another bucket, and nobody said where its files are now. */
  storage_map_needed: 409,
  share_not_found: 404,
  /** A link that keeps today's files of a collection needs at least one. */
  share_empty: 409,
  /** The collection has more files than a link can keep. */
  share_too_large: 409,
  /** Only files in the trash can be restored or deleted for good. */
  not_in_trash: 409,
  /** The file is being deleted for good at this moment. */
  purge_running: 409,
  /** Something in the way of deleting files for good; none was deleted. */
  purge_blocked: 409,
  /** What a preview showed is not true any more, or the preview is too old; nothing was done. */
  plan_changed: 409,
  /** The file would be made from itself, directly or through other runs. */
  lineage_cycle: 409,
  /** This run is recorded with other inputs. */
  lineage_conflict: 409,
  /** The run cannot be repeated as asked: something it needs is unknown or gone. */
  rerun_blocked: 409,
  /** This idempotency key was used for another request. */
  idempotency_conflict: 409,
  /** A folder cannot be moved into itself or into a folder inside it. */
  folder_cycle: 409,
  /** Files are not put into a smart collection by hand, and only a smart one has a filter. */
  wrong_collection_kind: 409,
  /** `@project/alias` could be more than one file, because two projects are written alike. */
  ambiguous_reference: 409,
  /** Another file of the project has this alias. */
  alias_taken: 409,
  /** An alias names a file inside a project, and this file is in none. */
  alias_needs_project: 409,
  /** The input of the command does not take this kind of file. */
  incompatible_media: 422,
  /** AI descriptions are turned off, or no longer allow what a job was started with. */
  ai_off: 409,
  ai_search_off: 409,
  /** The account has no key for the provider that was chosen. */
  ai_key_missing: 409,
  /** Every file is done, queued or left out already. */
  ai_nothing_to_do: 409,
  /** Without a known price no budget can be kept, so nothing is sent. */
  ai_price_unknown: 409,
  /** More than the monthly budget, or than the caller agreed to. */
  ai_over_limit: 409,
  ai_job_not_found: 404,
  ai_job_finished: 409,
  /** The file is larger than a job can take as an input. */
  input_too_large: 413,
  /** This name is already used in the same place. */
  name_taken: 409,
  /** The account has as many folders, projects or collections as it can have. */
  limit_reached: 409,
  /** The file would have more tags than a file can have. */
  too_many_tags: 409,
  /** The account has no output storage at all. */
  storage_not_configured: 409,
  /** The file is in another bucket than the one configured now. */
  storage_disconnected: 409,
  /** The bucket no longer has the file. */
  file_missing: 410,
  /** The file is larger than the library takes; nothing was stored. */
  upload_too_large: 413,
  /** The file has not arrived in the bucket yet: send it, then finish the upload. */
  upload_incomplete: 409,
  /** What arrived is not the announced file; it is deleted. Start again. */
  content_mismatch: 422,
  /** The upload was given up. Start again. */
  upload_expired: 410,
  /** Too many uploads under way: finish some first. */
  busy: 429,
  /** The bucket did not answer, or refused the saved credentials. */
  storage_error: 502,
  /** This server has no library, or it is turned off. */
  unavailable: 503,
} as const;

export type LibraryErrorCode = keyof typeof LIBRARY_ERRORS;

export class LibraryError extends Error {
  readonly status: number;

  constructor(
    readonly code: LibraryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LibraryError";
    this.status = LIBRARY_ERRORS[code];
  }
}

const LINEAGE_PROBLEMS: Record<LineageProblem, string> = {
  not_found: "An input of this run is not in your library",
  lineage_cycle:
    "A file cannot be an input of the run that made it, directly or through other runs",
  lineage_conflict: "This run is recorded with other inputs already",
};
export const lineageError = (problem: LineageProblem): LibraryError =>
  new LibraryError(problem, LINEAGE_PROBLEMS[problem]);

/** Run a request to the bucket; a failure of it becomes `storage_error`. */
export async function storageCall<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof R2RequestError) throw new LibraryError("storage_error", error.message);
    throw error;
  }
}
