import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composeSheet } from "../../src/commands/media/media-sheet.js";
import { isolatedEnv } from "./child-env.js";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const ff = (...args: string[]) =>
  execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", ...args]);
const rgb = (image: string) => ff("-i", image, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
const hash = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

describe.skipIf(!hasFfmpeg)("media sheet", { timeout: 60_000 }, () => {
  let dir: string;
  const file = (name: string) => path.join(dir, name);
  const names = ["red tile.png", "green.png", "blue%03d.png"] as const;
  const grid = { columns: 2, rows: 2, tileWidth: 64, tileHeight: 64, padding: 3 };
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-stills-"));
    for (const [i, name] of names.entries()) {
      const spec = ["red:s=64x64", "lime:s=32x64", "blue:s=64x32"][i];
      ff(
        "-f",
        "lavfi",
        "-i",
        `color=${spec},format=rgb24`,
        "-frames:v",
        "1",
        "-threads",
        "1",
        "-update",
        "1",
        file(name),
      );
    }
  });
  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps list order, aspect, black gaps and empty cells with labels on the review only", async () => {
    const sources = names.map(file);
    const digests = sources.map(hash);
    const outDir = file("clean 100%");
    const history = file("history.jsonl");
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [
          cli,
          "media",
          "sheet",
          ...names,
          "--columns",
          "2",
          "--rows",
          "2",
          "--tile-width",
          "64",
          "--tile-height",
          "64",
          "--padding",
          "3",
          "--numbered",
          "--output-dir",
          outDir,
          "--json",
        ],
        {
          cwd: dir,
          encoding: "utf8",
          env: { ...isolatedEnv(dir), MULTIX_HISTORY: "1", MULTIX_HISTORY_FILE: history },
        },
      ),
    );
    expect(result).toMatchObject({
      ok: true,
      command: "media sheet",
      data: { schema: "multix.media-sheet/v1" },
    });
    expect(fs.existsSync(history)).toBe(false); // nothing to auto-sync
    const manifest = result.data;
    expect(JSON.parse(fs.readFileSync(path.join(outDir, "sheet.json"), "utf8"))).toEqual(manifest);
    expect(manifest.grid).toMatchObject({ width: 131, height: 131, padding: 3 });
    expect(manifest.tiles).toEqual(
      names.map((name, i) => ({
        index: i + 1,
        source: `../${name}`,
        sha256: digests[i],
        column: (i % 2) + 1,
        row: Math.floor(i / 2) + 1,
        bounds: { x: (i % 2) * 67, y: Math.floor(i / 2) * 67, width: 64, height: 64 },
      })),
    );
    const clean = path.join(outDir, "sheet.png");
    const review = path.join(outDir, "review.png");
    expect(manifest.sheet).toEqual({ file: "sheet.png", sha256: hash(clean) });
    expect(manifest.review).toEqual({ file: "review.png", sha256: hash(review) });
    const pixels = rgb(clean);
    const labels = rgb(review);
    expect(labels.equals(pixels)).toBe(false);
    // Compare every RGB triplet, including the corner where a number would appear.
    const expected = Buffer.alloc(131 * 131 * 3);
    for (let y = 0; y < 131; y++)
      for (let x = 0; x < 131; x++) {
        const p = 3 * (y * 131 + x);
        if (y < 64 && x < 64) expected[p] = 255;
        if (y < 64 && x >= 83 && x < 115) expected[p + 1] = 255;
        if (x < 64 && y >= 83 && y < 115) expected[p + 2] = 255;
      }
    expect(pixels.equals(expected)).toBe(true);
    const repeat = await composeSheet(sources, { ...grid, outDir: file("repeat"), numbered: true });
    expect(repeat).toEqual(manifest);
    const plain = await composeSheet(sources, { ...grid, outDir: file("plain") });
    expect(plain.review).toBeNull();
    expect(fs.existsSync(file("plain/review.png"))).toBe(false);
    expect(plain.sheet).toEqual(manifest.sheet);
    expect(sources.map(hash)).toEqual(digests);
  });

  it("composites semi-transparent pixels onto black", async () => {
    const image = file("half.png");
    ff("-f", "lavfi", "-i", "color=0xff000080:s=64x64,format=rgba", "-frames:v", "1", image);
    const outDir = file("alpha");
    await composeSheet([image], { ...grid, columns: 1, rows: 1, outDir });
    const pixels = rgb(path.join(outDir, "sheet.png"));
    expect(pixels.equals(Buffer.alloc(64 * 64 * 3, Buffer.from([128, 0, 0])))).toBe(true);
  });

  it("rejects overflow, unsafe dimensions, remote inputs and corrupt stills without publishing", async () => {
    const opts = { ...grid, outDir: file("bad") };
    const first = file(names[0]);
    await expect(composeSheet(Array(5).fill(first), opts)).rejects.toThrow(/2x2/);
    await expect(composeSheet([first], { ...opts, rows: 1.5 })).rejects.toThrow(/integers/);
    await expect(composeSheet([first], { ...opts, tileWidth: 1_000_000 })).rejects.toThrow(
      /pixels/,
    );
    await expect(composeSheet(["https://example.invalid/1.png"], opts)).rejects.toThrow(/local/);
    await expect(composeSheet([file("absent.png")], opts)).rejects.toThrow(/not found/);
    fs.writeFileSync(file("bad.png"), fs.readFileSync(first).subarray(0, 40));
    await expect(composeSheet([first, file("bad.png")], opts)).rejects.toThrow(/ffmpeg/);
    ff(
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=64x64:r=2:d=1",
      "-frames:v",
      "2",
      "-f",
      "apng",
      file("anim.png"),
    );
    await expect(composeSheet([file("anim.png")], opts)).rejects.toThrow(/ffmpeg/);
    expect(fs.readdirSync(opts.outDir)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "resolves directory symlinks before parent segments",
    async () => {
      fs.mkdirSync(file("batch/nested"), { recursive: true });
      fs.symlinkSync(file("batch/nested"), file("current"), "dir");
      const selected = file("batch/green.png");
      fs.copyFileSync(file(names[0]), selected);
      const manifest = await composeSheet([`${dir}/current/../green.png`], {
        ...grid,
        outDir: file("links"),
      });
      expect(manifest.tiles[0]).toMatchObject({
        source: "../batch/green.png",
        sha256: hash(selected),
      });
    },
  );

  it("protects existing files even when an input itself has the destination name", async () => {
    const outDir = file("occupied");
    fs.mkdirSync(outDir);
    const input = path.join(outDir, "sheet.png");
    fs.copyFileSync(file(names[0]), input);
    const before = hash(input);
    await expect(composeSheet([input], { ...grid, outDir })).rejects.toThrow(/already exists/);
    expect(hash(input)).toEqual(before);
    expect(fs.readdirSync(outDir)).toEqual(["sheet.png"]);
  });
});
