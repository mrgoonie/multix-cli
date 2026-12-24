/** Servers with a library, each with its own bucket, and copies between them as a person would make them. */

import { vi } from "vitest";
import type { R2Settings } from "../src/accounts/r2-settings.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { S3_KEYS, SETTINGS } from "./library-helpers.js";
import { send } from "./library-runs.js";
import { lineageSetup } from "./lineage-setup.js";
import { mockS3 } from "./mock-s3.js";

/** Another S3 service: other host, region and bucket. */
export const ELSEWHERE: R2Settings = {
  endpoint: "https://s3.example.net",
  region: "eu-test-1",
  bucket: "recovered",
  ...S3_KEYS,
};

export async function backupServer({ settings = SETTINGS }: { settings?: R2Settings } = {}) {
  const w = await lineageSetup();
  if (settings.region) {
    // Signed for its own region, so its bucket has to check with that one.
    const s3 = mockS3({ ...S3_KEYS, region: settings.region, now: w.clock.now });
    Object.assign(w.s3, s3);
  }
  await w.a.connect(settings as typeof SETTINGS);
  const ok = async (path: string, init: RequestInit = {}) => {
    const { status, body } = await w.call(path, init);
    if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
    return body;
  };
  /** Let time pass for the server and its bucket; needs fake dates. */
  const pass = (ms: number) => {
    w.clock.set(Date.now() + ms);
    vi.setSystemTime(Date.now() + ms);
  };
  const binding = await storageBindingOf(settings);
  /** A stored file, in a bucket the library knows as it does after a job or an upload. */
  const add: typeof w.add = (...file) => {
    w.core(w.a.userId).index.saveBinding(binding);
    return w.add(...file);
  };
  return { ...w, add, ok, pass, bucket: settings.bucket };
}
export type Server = Awaited<ReturnType<typeof backupServer>>;

/** Copy the encrypted files of a backup with the links both servers hand out. */
export async function sendBackup(from: Server, to: Server, id: string): Promise<void> {
  const { files } = await from.ok(`/library/backups/${id}/download`);
  const copies = [];
  for (const { name, url } of files) {
    const body = new Uint8Array(await (await from.s3.fetch(url)).arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
    copies.push({ name, body, sha256: Buffer.from(digest).toString("hex") });
  }
  const { files: links } = await to.ok(
    `/library/backups/${id}/upload`,
    send("POST", {
      files: copies.map(({ name, body, sha256 }) => ({ name, sha256, bytes: body.byteLength })),
    }),
  );
  for (const { name, send: link } of links) {
    const body = copies.find((copy) => copy.name === name)?.body;
    const { status } = await to.s3.fetch(link.url, {
      method: "PUT",
      headers: link.headers,
      body: body as BodyInit,
    });
    if (status !== 200) throw new Error(`${name}: ${status}`);
  }
}

/** Copy the media files under the same keys, as a tool such as rclone does. */
export async function copyFiles(from: Server, to: Server): Promise<void> {
  for (const [path, object] of from.s3.objects) {
    if (path.includes("/backups/")) continue;
    to.s3.objects.set(path.replace(`${from.bucket}/`, `${to.bucket}/`), object);
  }
}
