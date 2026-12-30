import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspectVideo } from "../../../src/video-qa/frames.js";
import { applyTechnical, inspectTechnical } from "../../../src/video-qa/technical.js";
import type { QaDefect, QaRange } from "../../../src/video-qa/types.js";

function event(type: string, start_s: number, end_s: number): QaDefect {
  return { type, start_s, end_s, severity: type === "black" ? "major" : "minor", probability: 1 };
}

it("clips evidence to half-open ranges, preserves model vetoes and avoids duplicates", () => {
  const ranges: QaRange[] = (["keep", "trim", "keep", "reject", "review", "keep"] as const).map(
    (decision, i) => ({
      start_s: i,
      end_s: i + 1,
      score: 9,
      scores: {},
      decision,
      defects: [],
    }),
  );
  const events = [event("freeze", 1, 2.5), event("black", 2.5, 3), event("silence", 3, 5)];
  applyTechnical(ranges, events);
  applyTechnical(ranges, events);
  expect(ranges.map((r) => r.decision)).toEqual([
    "keep",
    "review",
    "reject",
    "reject",
    "review",
    "keep",
  ]);
  expect(ranges.map((r) => r.defects)).toEqual([
    [],
    [event("freeze", 1, 2)],
    [event("freeze", 2, 2.5), event("black", 2.5, 3)],
    [event("silence", 3, 4)],
    [event("silence", 4, 5)],
    [],
  ]);
  expect(ranges.every((r) => r.score === 9)).toBe(true);
});

const available = ["ffprobe", "ffmpeg"].every((name) => spawnSync(name, ["-version"]).status === 0);
describe.skipIf(!available)("technical evidence from FFmpeg", { timeout: 30_000 }, () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-technical-test-"));
  });
  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  function fixture(name: string, video: string, audio?: string) {
    const file = path.join(dir, `${name}.mkv`);
    execFileSync("ffmpeg", [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=s=96x64:r=12:d=${video},scale=out_range=full`,
      ...(audio ? ["-f", "lavfi", "-i", audio, "-map", "1:a", "-c:a", "pcm_s16le"] : []),
      "-map",
      "0:v",
      "-color_range",
      "pc",
      "-c:v",
      "ffv1",
      "-threads",
      "1",
      file,
    ]);
    return inspectVideo(file);
  }
  const hold = (color: string, when: string) => `drawbox=c=${color}:t=fill:enable='${when}'`;

  it("locates full-range black and frozen frames, including terminal black, without counting either twice", async () => {
    const source = await fixture(
      "faults",
      ["8", hold("black", "between(n,12,35)+gte(n,90)"), hold("blue", "between(n,48,71)")].join(
        ",",
      ),
    );
    expect(await inspectTechnical(source)).toEqual({
      audio: "absent",
      events: [event("black", 1, 3), event("freeze", 4, 6), event("black", 7.5, 8)],
    });
  });

  it("ignores a short animation hold and closes a sustained hold and silence at the video end", async () => {
    const source = await fixture(
      "hold",
      `4,${hold("blue", "lt(n,6)+gte(n,36)")}`,
      "sine=d=1:r=16000,apad=pad_dur=5",
    );
    expect(await inspectTechnical(source)).toEqual({
      audio: "present",
      events: [event("silence", 1, 4), event("freeze", 3, 4)],
    });
  });

  it("identifies an entirely silent short track and preserves a final nonblack frame", async () => {
    const source = await fixture(
      "silent",
      `1.5,${hold("black", "lt(n,17)")}`,
      "anullsrc=r=16000:cl=mono:d=1.5",
    );
    const result = await inspectTechnical(source);
    expect(result.audio).toBe("silent");
    expect(result.events).toEqual([event("black", 0, 1.417), event("silence", 0, 1.5)]);
  });

  it("distinguishes a short audio cue at the end from a completely silent track", async () => {
    const source = await fixture("cue", "1.5", "sine=d=0.01:r=16000,adelay=1490");
    expect(await inspectTechnical(source)).toEqual({ audio: "present", events: [] });
  });

  it("requires repeated frames even when one frame lasts a second", async () => {
    const source = await fixture("slow", `6,fps=1,${hold("blue", "between(n,2,3)")}`);
    expect(await inspectTechnical(source)).toEqual({
      audio: "absent",
      events: [event("freeze", 2, 4)],
    });
  });

  it("fails explicitly if FFmpeg cannot decode a previously probed file", async () => {
    const source = await fixture("missing", "1");
    fs.unlinkSync(source.resolved);
    await expect(inspectTechnical(source)).rejects.toMatchObject({ provider: "ffmpeg" });
  });
});
