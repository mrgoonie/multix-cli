/**
 * The shared RIFF/WAVE walker: one placeholder rule and one truncation rule,
 * and every caller (fish output check, gemini PCM extraction, media inspect)
 * agrees on the same bytes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readWavDataLength } from "../../../src/commands/media/media-wav.js";
import {
  isWavPlaceholderSize,
  readWavLayout,
  wavBytesSource,
  wavContainer,
} from "../../../src/core/wav-chunks.js";
import { checkFishAudio } from "../../../src/providers/fish/audio-check.js";
import { extractWavData } from "../../../src/providers/gemini/generators/speech.js";

/** 16-bit mono PCM at 8 kHz: a 44-byte header, then `present` sample bytes. */
function wav(opts: { present: number; dataSize: number; riffSize?: number }): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(opts.riffSize ?? 36 + opts.present, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8_000, 24);
  head.writeUInt32LE(16_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(opts.dataSize, 40);
  return Buffer.concat([head, Buffer.alloc(opts.present, 3)]);
}

const dataOf = (buf: Buffer, size?: number) => readWavLayout(wavBytesSource(buf, size))?.data;

describe("readWavLayout", () => {
  it("reads fmt and a complete data chunk", () => {
    const layout = readWavLayout(wavBytesSource(wav({ present: 1600, dataSize: 1600 })));
    expect(layout).toMatchObject({
      container: "RIFF",
      format: { format_tag: 1, channels: 1, sample_rate: 8_000, byte_rate: 16_000 },
      data: {
        offset: 44,
        declared_bytes: 1600,
        placeholder: false,
        present_bytes: 1600,
        truncated: false,
      },
    });
  });

  it("treats each streaming placeholder as unknown length and counts the bytes present", () => {
    for (const size of [0, 0xffffffff, 0x7ffff000, 0x7fff0000, 0x80000000, 0x7fffff00]) {
      expect(isWavPlaceholderSize(size)).toBe(true);
      expect(dataOf(wav({ present: 100, dataSize: size, riffSize: size }))).toMatchObject({
        declared_bytes: null,
        placeholder: true,
        present_bytes: 100,
        truncated: false,
      });
    }
  });

  it("keeps a size between 2 and 4 GiB that is not a placeholder as a real length", () => {
    expect(isWavPlaceholderSize(0xc0000000)).toBe(false);
    expect(dataOf(wav({ present: 10, dataSize: 0xc0000000, riffSize: 0xc0000024 }))).toMatchObject({
      declared_bytes: 0xc0000000,
      placeholder: false,
      present_bytes: 10,
      truncated: true,
    });
  });

  it("flags a body cut short of both the data and RIFF sizes as truncated", () => {
    expect(dataOf(wav({ present: 100, dataSize: 1600, riffSize: 36 + 1600 }))).toMatchObject({
      declared_bytes: 1600,
      present_bytes: 100,
      truncated: true,
    });
  });

  it("does not flag a body whose data size alone is miscounted", () => {
    expect(dataOf(wav({ present: 100, dataSize: 1600 }))).toMatchObject({ truncated: false });
  });

  it("measures against the full size when only the head is in memory", () => {
    const full = wav({ present: 4000, dataSize: 4000 });
    expect(dataOf(full.subarray(0, 64), full.length)).toMatchObject({
      present_bytes: 4000,
      truncated: false,
    });
  });

  it("returns no data chunk when the header ends before it", () => {
    expect(readWavLayout(wavBytesSource(wav({ present: 0, dataSize: 0 }).subarray(0, 40)))).toEqual(
      expect.objectContaining({ data: null }),
    );
  });

  it("rejects bytes that are not a WAVE", () => {
    const avi = Buffer.from("RIFF\0\0\0\0AVI LIST", "latin1");
    expect(wavContainer(avi)).toBeNull();
    expect(readWavLayout(wavBytesSource(avi))).toBeNull();
  });
});

describe("callers agree on the same bytes", () => {
  it("a truncated WAV is truncated for the fish check and media inspect alike", async () => {
    const cut = wav({ present: 800, dataSize: 1600, riffSize: 36 + 1600 });
    expect(checkFishAudio(cut, "wav", 8_000).problems.join()).toMatch(/truncated/);
    expect(extractWavData(cut)).toHaveLength(800);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-wav-chunks-"));
    try {
      const file = path.join(dir, "cut.wav");
      fs.writeFileSync(file, cut);
      expect(await readWavDataLength(file)).toMatchObject({ truncated: true, present_bytes: 800 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a streamed placeholder WAV passes the fish check and yields all its samples", async () => {
    const streamed = wav({ present: 1600, dataSize: 0xffffffff, riffSize: 0xffffffff });
    const check = checkFishAudio(streamed, "wav", 8_000);
    expect(check.problems).toEqual([]);
    expect(check.duration_s).toBe(0.1);
    expect(extractWavData(streamed)).toHaveLength(1600);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-wav-chunks-"));
    try {
      const file = path.join(dir, "streamed.wav");
      fs.writeFileSync(file, streamed);
      // No declared length: media inspect has nothing to compare.
      expect(await readWavDataLength(file)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
