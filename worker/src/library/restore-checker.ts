/** Looks up restored files in the bucket, some at a time, and compares them with the index. */

import { R2RequestError } from "../storage/r2-client.js";
import type { FileCheck, RestoredFile } from "./backup-types.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import type { RestoreStore } from "./restore-store.js";

const FILES_PER_RUN = 60;
/** Workers keep at most six requests of one invocation open. */
const AT_ONCE = 6;
/** The MD5 of the content, which S3 services use for a plain file sent in one piece. */
const PLAIN_ETAG_RE = /^[0-9a-f]{32}$/;

export async function lookUp(
  { client, binding }: ConnectedStorage,
  file: RestoredFile,
): Promise<FileCheck> {
  const head = await client.headObject(binding.bucket, file.key);
  if (!head) return "missing";
  if (head.bytes !== file.bytes) return "different";
  if (file.sha256 && head.sha256) return file.sha256 === head.sha256 ? "ok" : "different";
  // Another tag proves nothing: some services encrypt the file first or take it in pieces.
  return file.etag && PLAIN_ETAG_RE.test(file.etag) && file.etag === head.etag ? "ok" : "size_only";
}

/** The next files of the restore that is due, if there is one. */
export async function checkRestoredFiles(
  restores: RestoreStore,
  storage: ConnectedStorage | null,
): Promise<void> {
  const restore = restores.due();
  if (!restore) return;
  if (storage?.binding.id !== restore.bindingId) {
    return restores.retry(restore.id, "storage_disconnected");
  }
  const files = restores.files(restore.id, ["waiting"], FILES_PER_RUN);
  const results: { file: RestoredFile; state: FileCheck }[] = [];
  try {
    for (let i = 0; i < files.length; i += AT_ONCE) {
      const states = files
        .slice(i, i + AT_ONCE)
        .map(async (file) => ({ file, state: await lookUp(storage, file) }));
      results.push(...(await Promise.all(states)));
    }
  } catch (error) {
    if (results.length > 0) restores.checked(restore.id, results);
    const reason =
      error instanceof R2RequestError ? error.message : "The storage could not be read";
    return restores.retry(restore.id, reason);
  }
  restores.checked(restore.id, results);
}
