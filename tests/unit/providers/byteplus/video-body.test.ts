/**
 * Tests for buildVideoTaskBody — flag-in-prompt vs structured params modes,
 * and references with roles.
 */

import { describe, expect, it } from "vitest";
import { buildVideoTaskBody } from "../../../../src/providers/byteplus/generators/video.js";
import type { ResolvedRef } from "../../../../src/providers/byteplus/types.js";

describe("buildVideoTaskBody — flags mode (default)", () => {
  it("encodes params inline as flags in content[0].text", () => {
    const body = buildVideoTaskBody({
      model: "dreamina-seedance-2-0-260128",
      prompt: "ocean waves",
      resolution: "1080p",
      duration: 8,
      aspectRatio: "16:9",
      seed: 42,
      cameraFixed: true,
      paramsMode: "flags",
    });
    expect(body.model).toBe("dreamina-seedance-2-0-260128");
    expect(body.content).toHaveLength(1);
    const text = (body.content[0] as { text: string }).text;
    expect(text).toContain("ocean waves");
    expect(text).toContain("--rs 1080p");
    expect(text).toContain("--dur 8");
    expect(text).toContain("--rt 16:9");
    expect(text).toContain("--cf true");
    expect(text).toContain("--seed 42");
    expect(Object.keys(body)).toEqual(["model", "content"]);
  });

  it("puts each reference's role beside its url, in order", () => {
    const refs: ResolvedRef[] = [
      { kind: "image", url: "https://x/a.jpg", role: "reference_image" },
      { kind: "video", url: "https://x/b.mp4", role: "reference_video" },
      { kind: "audio", url: "https://x/c.mp3", role: "reference_audio" },
      { kind: "image", url: "https://x/d.jpg" },
    ];
    const body = buildVideoTaskBody({
      model: "dreamina-seedance-2-0-260128",
      prompt: "p",
      paramsMode: "flags",
      references: refs,
    });
    expect(body.content.slice(1)).toEqual([
      { type: "image_url", image_url: { url: "https://x/a.jpg" }, role: "reference_image" },
      { type: "video_url", video_url: { url: "https://x/b.mp4" }, role: "reference_video" },
      { type: "audio_url", audio_url: { url: "https://x/c.mp3" }, role: "reference_audio" },
      { type: "image_url", image_url: { url: "https://x/d.jpg" } },
    ]);
  });
});

describe("buildVideoTaskBody — audio", () => {
  it("sends --audio as generate_audio, never as the --wm watermark text command", () => {
    for (const audio of [true, false]) {
      const body = buildVideoTaskBody({ model: "m", prompt: "p", audio, paramsMode: "flags" });
      expect(body.generate_audio).toBe(audio);
      expect((body.content[0] as { text: string }).text).toBe("p");
    }
  });

  it("omits generate_audio when audio is not set", () => {
    const body = buildVideoTaskBody({ model: "m", prompt: "p", paramsMode: "flags" });
    expect(body).not.toHaveProperty("generate_audio");
  });

  it("sends generate_audio in structured mode too", () => {
    const body = buildVideoTaskBody({
      model: "m",
      prompt: "p",
      audio: true,
      paramsMode: "structured",
    });
    expect(body.generate_audio).toBe(true);
  });
});

describe("buildVideoTaskBody — structured mode", () => {
  it("sends the settings as the request fields BytePlus documents", () => {
    expect(
      buildVideoTaskBody({
        model: "dreamina-seedance-2-0-260128",
        prompt: "ocean waves",
        resolution: "1080p",
        duration: 8,
        aspectRatio: "16:9",
        audio: false,
        seed: 42,
        cameraFixed: true,
        negativePrompt: "text",
        paramsMode: "structured",
      }),
    ).toEqual({
      model: "dreamina-seedance-2-0-260128",
      content: [{ type: "text", text: 'ocean waves negative: "text"' }],
      resolution: "1080p",
      ratio: "16:9",
      duration: 8,
      seed: 42,
      camera_fixed: true,
      generate_audio: false,
    });
  });

  it("leaves out the settings that were not given", () => {
    expect(buildVideoTaskBody({ model: "m", prompt: "p", paramsMode: "structured" })).toEqual({
      model: "m",
      content: [{ type: "text", text: "p" }],
    });
  });
});
