/** What a job reports about its files when some of them cannot be uploaded. */

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { S3_KEYS, SETTINGS } from "./library-helpers.js";
import { mockS3 } from "./mock-s3.js";

// biome-ignore lint/suspicious/noExplicitAny: untyped .mjs module
const outputs: any = await import(
  /* @vite-ignore */ new URL("../container/job-outputs.mjs", import.meta.url).href
);
const { MAX_UPLOAD_BYTES, collectOutputs, uploadOutputs } = outputs;

const PREFIX = "multix/0123456789abcdef/job";
const upload = { r2: SETTINGS, keyPrefix: PREFIX };
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "multix-outputs-"));
  writeFileSync(join(dir, "a.png"), "first");
  writeFileSync(join(dir, "b.png"), "second");
  writeFileSync(join(dir, "c.mp4"), "third");
  writeFileSync(join(dir, "d.mov"), "");
  // Sparse: over the limit without using the disk.
  truncateSync(join(dir, "d.mov"), MAX_UPLOAD_BYTES + 1);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("uploading a job's outputs", () => {
  it("reports every file, and keeps those stored when a later upload fails", async () => {
    const s3 = mockS3(S3_KEYS);
    s3.failWith((_method, path) =>
      path.endsWith("/b.png") ? new Response(null, { status: 503 }) : undefined,
    );
    const done = await uploadOutputs(await collectOutputs(dir), upload, {
      fetch: s3.fetch as typeof fetch,
    });
    expect(done.files).toEqual([
      {
        name: "a.png",
        bytes: 5,
        state: "stored",
        mime: "image/png",
        sha256: createHash("sha256").update("first").digest("hex"),
      },
      { name: "b.png", bytes: 6, state: "failed", mime: "image/png" },
      expect.objectContaining({ name: "c.mp4", state: "stored", mime: "video/mp4" }),
      { name: "d.mov", bytes: MAX_UPLOAD_BYTES + 1, state: "too_large" },
    ]);
    expect(done.outputs.map((o: { url: string | null }) => o.url !== null)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(String(done.error)).toContain("HTTP 503");
    expect(JSON.stringify(done.files)).not.toMatch(/https?:|X-Amz/);
    expect([...s3.objects.keys()]).toEqual([`media/${PREFIX}/a.png`, `media/${PREFIX}/c.mp4`]);
  });

  it("stops sending when the job is stopped, and says which files were not sent", async () => {
    const s3 = mockS3(S3_KEYS);
    const stop = new AbortController();
    s3.failWith((_method, path) => {
      if (path.endsWith("/a.png")) stop.abort(new Error("canceled"));
      return undefined;
    });
    const done = await uploadOutputs(await collectOutputs(dir), upload, {
      fetch: s3.fetch as typeof fetch,
      signal: stop.signal,
    });
    expect(done.files.map((f: { name: string; state: string }) => [f.name, f.state])).toEqual([
      ["a.png", "stored"],
      ["b.png", "not_sent"],
      ["c.mp4", "not_sent"],
      ["d.mov", "too_large"],
    ]);
    expect(String(done.error)).toContain("canceled");
  });
});
