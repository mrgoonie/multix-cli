/** Compose ordered local stills. Only normalized, metadata-free frames reach the shared tile filter. */
import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "../../core/errors.js";
import { sniffImageKind } from "../../core/image-header.js";
import { assertFfmpeg, runFfmpeg } from "./ffmpeg-runner.js";
import { MAX_FRAMES, tileFrames } from "./media-frames.js";
import { assertLocalPath, hashFile, resolveMediaSource } from "./media-source.js";

export interface SheetOptions {
  outDir: string;
  columns: number;
  rows: number;
  tileWidth?: number;
  tileHeight?: number;
  padding?: number;
  numbered?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface Tile {
  index: number;
  source: string;
  sha256: string;
  row: number;
  column: number;
  bounds: { x: number; y: number; width: number; height: number };
}

function layout(count: number, opts: SheetOptions) {
  const { columns, rows, tileWidth = 640, tileHeight = 360, padding = 0 } = opts;
  if (![columns, rows, tileWidth, tileHeight].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new ValidationError("Grid and tile dimensions must be positive integers");
  if (!Number.isInteger(padding) || padding < 0 || padding > 1024)
    throw new ValidationError("--padding must be an integer from 0 to 1024");
  if (columns * rows > MAX_FRAMES)
    throw new ValidationError(`A sheet can have at most ${MAX_FRAMES} cells`);
  if (!count || count > columns * rows)
    throw new ValidationError(`Expected 1–${columns * rows} images for a ${columns}x${rows} grid`);
  if (opts.numbered && (tileWidth < 32 || tileHeight < 24))
    throw new ValidationError("Numbered cells need at least 32x24 pixels");
  const width = columns * tileWidth + (columns - 1) * padding;
  const height = rows * tileHeight + (rows - 1) * padding;
  if (width * height > 64_000_000)
    throw new ValidationError("Sheet size exceeds 64 million pixels");
  return { columns, rows, tile_width: tileWidth, tile_height: tileHeight, padding, width, height };
}

/** Exclusive creation also protects a source, symlink or another writer racing the initial check. */
function publish(stage: string, outDir: string, files: string[]) {
  const written: string[] = [];
  try {
    for (const file of files) {
      const dest = path.join(outDir, file);
      fs.copyFileSync(path.join(stage, file), dest, fs.constants.COPYFILE_EXCL);
      written.push(dest);
    }
  } catch (error) {
    for (const file of written) fs.unlinkSync(file);
    throw error;
  }
}

export async function composeSheet(images: readonly string[], opts: SheetOptions) {
  const grid = layout(images.length, opts);
  const { columns, rows, tile_width: w, tile_height: h, padding } = grid;
  assertLocalPath(opts.outDir);
  fs.mkdirSync(opts.outDir, { recursive: true });
  const outDir = fs.realpathSync.native(opts.outDir);
  const files = ["sheet.png", ...(opts.numbered ? ["review.png"] : []), "sheet.json"];
  for (const file of files) {
    if (fs.lstatSync(path.join(outDir, file), { throwIfNoEntry: false }))
      throw new ValidationError(`${file} already exists. Choose another --output-dir`);
  }

  await assertFfmpeg();
  const stage = fs.mkdtempSync(path.join(outDir, ".sheet-"));
  const ff = { cwd: stage, timeoutMs: opts.timeoutMs, signal: opts.signal };
  const flags = [
    "-nostdin",
    "-loglevel",
    "error",
    "-xerror",
    "-abort_on",
    "empty_output",
    "-filter_threads",
    "1",
  ];
  const png = ["-map_metadata", "-1", "-frames:v", "1", "-threads", "1", "-update", "1"];
  try {
    const tiles: Tile[] = [];
    for (const [i, image] of images.entries()) {
      const src = await resolveMediaSource(image, opts.signal);
      const kind = sniffImageKind(src.head);
      const animatedWebp =
        kind === "webp" && src.head.toString("ascii", 12, 16) === "VP8X" && (src.head[20] ?? 0) & 2;
      if (!kind || animatedWebp)
        throw new ValidationError(`Expected a PNG, JPEG or WebP still: ${image}`);
      const source = path.relative(outDir, src.resolved);
      if (path.isAbsolute(source))
        throw new ValidationError("Use files on the same drive as --output-dir");
      const row = Math.floor(i / columns);
      const column = i % columns;
      // Pin the exact bytes FFmpeg will read. An extensionless, literal name lets it
      // detect animated PNGs without treating a user's %03d as a sequence.
      const snapshot = path.join(stage, "input");
      fs.copyFileSync(src.resolved, snapshot, fs.constants.COPYFILE_FICLONE);
      if ((await hashFile(snapshot, opts.signal)).sha256 !== src.sha256)
        throw new ValidationError(`Source changed during composition: ${image}`);
      // Composite onto opaque black in RGB. Premultiplying then dropping alpha
      // gives different opacity and rounding across FFmpeg 7 and 8.
      const filter = [
        `scale=${w}:${h}:force_original_aspect_ratio=decrease,format=rgba,setsar=1[fg]`,
        `color=black:s=${w}x${h},format=rgb24[bg]`,
        "[bg][fg]overlay=x=(W-w)/2:y=(H-h)/2:format=rgb:shortest=1,sidedata=mode=delete",
      ].join(";");
      await runFfmpeg(
        [
          ...flags,
          "-err_detect",
          "explode+crccheck",
          "-max_pixels",
          "64000000",
          "-format_whitelist",
          "png_pipe,jpeg_pipe,webp_pipe",
          "-protocol_whitelist",
          "file",
          "-i",
          "input",
          "-vf",
          filter,
          ...png,
          `frame-${String(i + 1).padStart(3, "0")}.png`,
        ],
        ff,
      );
      fs.unlinkSync(snapshot);
      tiles.push({
        index: i + 1,
        source: source.split(path.sep).join("/"),
        sha256: src.sha256,
        row: row + 1,
        column: column + 1,
        bounds: { x: column * (w + padding), y: row * (h + padding), width: w, height: h },
      });
    }
    await tileFrames(stage, columns, rows, {
      padding,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    if (opts.numbered) {
      const size = Math.min(36, Math.max(8, Math.floor(Math.min(w, h) / 10)));
      const labels = tiles.map(
        ({ index, bounds }) =>
          `drawtext=text=${index}:fontsize=${size}:fontcolor=white:box=1:boxcolor=black:boxborderw=2:x=${bounds.x + 4}:y=${bounds.y + 4}`,
      );
      await runFfmpeg(
        [
          ...flags,
          "-protocol_whitelist",
          "file",
          "-i",
          "sheet.png",
          "-vf",
          labels.join(","),
          ...png,
          "review.png",
        ],
        ff,
      );
    }
    const output = async (file: string) => ({
      file,
      sha256: (await hashFile(path.join(stage, file), opts.signal)).sha256,
    });
    const manifest = {
      schema: "multix.media-sheet/v1",
      grid,
      tiles,
      sheet: await output("sheet.png"),
      review: opts.numbered ? await output("review.png") : null,
    };
    fs.writeFileSync(path.join(stage, "sheet.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    publish(stage, outDir, files);
    return manifest;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
