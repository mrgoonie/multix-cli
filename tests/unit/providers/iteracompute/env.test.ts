import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadTooLargeError } from "../../../../src/core/http-client.js";
import {
  copyFinalizedOutput,
  resolveIteraComputeImageFile,
  saveIteraComputeImages,
  sniffImageMime,
} from "../../../../src/providers/iteracompute/commands/env.js";

// Valid 1x1 PNG bytes (magic header + valid IHDR/IDAT/IEND).
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-ic-env-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("sniffImageMime", () => {
  it("recognizes PNG, JPEG, WebP, GIF and returns undefined for unknown bytes", () => {
    expect(sniffImageMime(PNG_BYTES)).toBe("image/png");
    expect(sniffImageMime(JPEG_BYTES)).toBe("image/jpeg");
    expect(sniffImageMime(WEBP_BYTES)).toBe("image/webp");
    expect(sniffImageMime(Buffer.from("GIF89a\x01\x00"))).toBe("image/gif");
    expect(sniffImageMime(Buffer.from("<html>error</html>"))).toBeUndefined();
    expect(sniffImageMime(Buffer.from([0x00, 0x01, 0x02]))).toBeUndefined();
  });
});

describe("saveIteraComputeImages", () => {
  it("enforces MULTIX_MAX_DOWNLOAD_MB on remote url responses", async () => {
    vi.stubEnv("MULTIX_MAX_DOWNLOAD_MB", "0.0001"); // ~104 bytes
    const outDir = makeTempDir();
    const oversized = Buffer.concat([PNG_BYTES, Buffer.alloc(512, 0x41)]);
    const fakeFetch = async () =>
      new Response(oversized, {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });

    await expect(
      saveIteraComputeImages({
        data: [{ url: "https://cdn.example/huge.png" }],
        task: "image",
        outDir,
        fetch: fakeFetch as typeof globalThis.fetch,
      }),
    ).rejects.toBeInstanceOf(DownloadTooLargeError);
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it("refuses private/non-https redirect targets and unknown image bytes instead of falling back to .png", async () => {
    const outDir = makeTempDir();
    const redirectToPrivate = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1/secret.png" },
      });

    await expect(
      saveIteraComputeImages({
        data: [{ url: "https://cdn.example/redirect.png" }],
        task: "image",
        outDir,
        fetch: redirectToPrivate as typeof globalThis.fetch,
      }),
    ).rejects.toThrow(/https:\/\/|local or private/i);

    // Non-image bytes inside b64_json must fail, never save as .png
    await expect(
      saveIteraComputeImages({
        data: [{ b64_json: Buffer.from("not an image payload").toString("base64") }],
        task: "image",
        outDir,
      }),
    ).rejects.toThrow(/not a recognized/i);

    // Non-image bytes downloaded over https must fail and clean up the temp file
    const garbageFetch = async () =>
      new Response(Buffer.from("plain binary garbage"), {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" },
      });
    await expect(
      saveIteraComputeImages({
        data: [{ url: "https://cdn.example/blob.bin" }],
        task: "image",
        outDir,
        fetch: garbageFetch as typeof globalThis.fetch,
      }),
    ).rejects.toThrow(/not a recognized/i);
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it("saves recognized remote JPEG with .jpg extension and copies finalized image to --output only via copyFinalizedOutput", async () => {
    const outDir = makeTempDir();
    const fakeFetch = async () =>
      new Response(JPEG_BYTES, {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      });

    const saved = await saveIteraComputeImages({
      data: [{ url: "https://cdn.example/output" }],
      task: "image",
      outDir,
      fetch: fakeFetch as typeof globalThis.fetch,
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]?.endsWith(".jpg")).toBe(true);

    // Simulate post-finalize WebP output being copied to --output
    const finalizedPath = path.join(outDir, "finalized.webp");
    fs.writeFileSync(finalizedPath, WEBP_BYTES);
    const outTarget = path.join(outDir, "nested", "custom.webp");
    copyFinalizedOutput([finalizedPath], outTarget);
    expect(fs.readFileSync(outTarget).equals(WEBP_BYTES)).toBe(true);
  });
});

describe("resolveIteraComputeImageFile", () => {
  it("caps remote reference images by MULTIX_MAX_DOWNLOAD_MB and rejects non-image bytes", async () => {
    vi.stubEnv("MULTIX_MAX_DOWNLOAD_MB", "0.0001"); // ~104 bytes
    const oversized = Buffer.concat([PNG_BYTES, Buffer.alloc(512, 0x42)]);
    const oversizedFetch = async () =>
      new Response(oversized, {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });

    await expect(
      resolveIteraComputeImageFile("https://cdn.example/ref.png", {
        fetch: oversizedFetch as typeof globalThis.fetch,
      }),
    ).rejects.toBeInstanceOf(DownloadTooLargeError);

    vi.unstubAllEnvs();
    const htmlFetch = async () =>
      new Response("<html>not found</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    await expect(
      resolveIteraComputeImageFile("https://cdn.example/ref.png", {
        fetch: htmlFetch as typeof globalThis.fetch,
      }),
    ).rejects.toThrow(/not an image/i);

    const validFetch = async () =>
      new Response(PNG_BYTES, {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    const resolved = await resolveIteraComputeImageFile("https://cdn.example/photo", {
      fetch: validFetch as typeof globalThis.fetch,
    });
    expect(resolved.blob.type).toBe("image/png");
    expect(resolved.filename).toBe("reference.png");

    // Local .png containing non-image bytes must fail
    const dir = makeTempDir();
    const fakePng = path.join(dir, "fake.png");
    fs.writeFileSync(fakePng, "definitely not png bytes");
    await expect(resolveIteraComputeImageFile(fakePng)).rejects.toThrow(/not a recognized/i);
  });
});
