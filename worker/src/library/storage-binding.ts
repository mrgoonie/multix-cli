/**
 * Identity of the bucket an account's objects are in, and of the account's
 * own folders inside it. Two settings that reach the same bucket the same way
 * give the same binding id, so new credentials keep every asset reachable and
 * another bucket never takes over an old asset's key.
 */

import { DEFAULT_R2_PREFIX, type R2Settings, r2Prefix } from "../accounts/r2-settings.js";
import { resolveTarget } from "../storage/r2-client.js";
import type { StorageBinding } from "./library-types.js";

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function storageBindingOf(settings: R2Settings): Promise<StorageBinding> {
  const { origin, region, addressing } = resolveTarget(settings);
  const { bucket } = settings;
  const id = await sha256Hex(["s3", origin, region, addressing, bucket].join("\n"));
  return { id: `sb_${id.slice(0, 32)}`, endpoint: origin, region, addressing, bucket };
}

/** What the folders of an account are called, in every directory of a bucket. */
export async function accountName(userId: string): Promise<string> {
  return (await sha256Hex(userId)).slice(0, 16);
}

/** `<directory>/<account hash>`: the only folder of a bucket the library reads for an account. */
export async function accountFolder(userId: string, directory: string): Promise<string> {
  return `${directory}/${await accountName(userId)}`;
}

/** The directories job outputs of these settings may be in: the chosen one, then the default. */
export function outputDirectories(settings: R2Settings, extra: readonly string[] = []): string[] {
  return [...new Set([r2Prefix(settings), DEFAULT_R2_PREFIX, ...extra])];
}

const JOB_ID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * The job and file name of a job output key `<folder>/<job id>/<name>`;
 * undefined for any other key, which the library leaves alone.
 */
export function parseOutputKey(
  folder: string,
  key: string,
): { jobId: string; name: string } | undefined {
  if (!key.startsWith(`${folder}/`)) return undefined;
  const parts = key.slice(folder.length + 1).split("/");
  const [jobId, name] = parts;
  if (parts.length !== 2 || !jobId || !name || !JOB_ID_RE.test(jobId)) return undefined;
  return { jobId, name };
}
