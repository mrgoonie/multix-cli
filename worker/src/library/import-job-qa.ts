/** A job's stdout is truncated. Read its complete, checksum-verified private
 * report, then attach it to the actual pinned input recorded at submission. */
import { KEY, QA_MAX_BYTES, parseQaRun } from "../../../src/video-qa/validation.js";
import type { LibraryCoreOptions } from "./library-core.js";
import type { QaStore } from "./qa-store.js";
import { sha256Hex } from "./storage-binding.js";

export async function importJobQa(
  qa: QaStore,
  options: LibraryCoreOptions,
  user: string,
  jobId: string,
  digest: string,
) {
  // The public run view hides trashed inputs. Completion must retain their pinned results.
  const source = options.sql.exec<{ assetId: string; version: number; present: number | null }>(
    `SELECT i.asset_id AS assetId, i.version, v.version AS present
     FROM runs r JOIN run_inputs i ON i.run_id = r.id
     LEFT JOIN asset_versions v ON v.asset_id = i.asset_id AND v.version = i.version
     WHERE r.id = ? AND r.command IN ('video judge', 'video defects')
       AND i.input = 'video' AND i.asset_id IS NOT NULL AND i.version IS NOT NULL`,
    jobId,
  )[0];
  if (!source || !KEY.test(digest)) throw new Error("Missing film QA job");
  if (source.present === null) return; // Already purged.
  const storage = await options.storage(user);
  if (!storage) throw new Error("Cannot read the film QA report");
  const prefix = await options.jobPrefix(user, storage.settings, jobId);
  const response = await storage.client.getObject(
    storage.binding.bucket,
    `${prefix}/video-qa.json`,
    { start: 0, end: QA_MAX_BYTES },
  );
  if (!response.ok || Number(response.headers.get("content-length")) > QA_MAX_BYTES)
    throw new Error("Invalid film QA report");
  const json = await response.text();
  if (json.length > QA_MAX_BYTES || (await sha256Hex(json)) !== digest)
    throw new Error("Film QA report checksum mismatch");
  const report = parseQaRun(JSON.parse(json));
  const { assetId, version } = source;
  // Purge can also finish during the read from the bucket.
  if (
    !(await qa.save(assetId, version, report, true)) &&
    options.sql.exec(
      "SELECT 1 FROM asset_versions WHERE asset_id = ? AND version = ?",
      assetId,
      version,
    ).length
  )
    throw new Error("Film QA source mismatch");
}
