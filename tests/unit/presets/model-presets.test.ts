import { describe, expect, it } from "vitest";
import {
  MAX_PRESETS,
  activePreset,
  deletePreset,
  emptyBook,
  parseModelRef,
  presetApplies,
  presetChoice,
  readBook,
  runTasks,
  savePreset,
  setDefaultPreset,
} from "../../../src/presets/model-presets.js";

const NOW = new Date("2026-12-17T00:00:00Z");

function book() {
  let b = savePreset(
    emptyBook(),
    "fast",
    {
      models: {
        image: ["gemini:gemini-2.5-flash-image", "fal:fal-ai/flux/schnell"],
        speech: "openai:tts-1",
        video: ["minimax:MiniMax-Hailuo-02"],
      },
      default: true,
    },
    { now: NOW },
  ).book;
  b = savePreset(b, "quality", { models: { image: ["fal:fal-ai/flux-pro"] } }, { now: NOW }).book;
  return b;
}

describe("model presets", () => {
  it("parses provider:model refs, keeping colons in the model id", () => {
    expect(parseModelRef("replicate:owner/name:abc123")).toEqual({
      provider: "replicate",
      model: "owner/name:abc123",
    });
    for (const bad of ["flux", ":x", "fal:", "fal:has space", "Fal:x"]) {
      expect(() => parseModelRef(bad), bad).toThrow(/provider>:<model/);
    }
  });

  it("validates names, tasks and ref counts", () => {
    expect(() => savePreset(emptyBook(), "none", { models: {} })).toThrow(/Preset name/);
    expect(() => savePreset(emptyBook(), "Bad Name", { models: {} })).toThrow(/Preset name/);
    expect(() => savePreset(emptyBook(), "a", { models: { any: "fal:x" } })).toThrow(
      /Unknown task "any"/,
    );
    expect(() =>
      savePreset(emptyBook(), "a", { models: { image: Array(9).fill("fal:x") } }),
    ).toThrow(/1-8 refs/);
    expect(() => savePreset(emptyBook(), "a", { models: {}, default: "yes" })).toThrow(
      /default must be true or false/,
    );
  });

  it("caps the number of presets", () => {
    let b = emptyBook();
    for (let i = 0; i < MAX_PRESETS; i++) b = savePreset(b, `p${i}`, { models: {} }).book;
    expect(() => savePreset(b, "one-more", { models: {} })).toThrow(/At most 50/);
    // Updating an existing one still works at the cap.
    expect(savePreset(b, "p0", { description: "x" }).created).toBe(false);
  });

  it("replaces the task map on save, merges with merge, and clears tasks", () => {
    const b = book();
    const replaced = savePreset(b, "fast", { models: { music: "elevenlabs:music_v1" } }).preset;
    expect(Object.keys(replaced.models)).toEqual(["music"]);
    const merged = savePreset(
      b,
      "fast",
      { models: { music: "elevenlabs:music_v1" } },
      { merge: true, clear: ["video"] },
    ).preset;
    expect(Object.keys(merged.models)).toEqual(["image", "speech", "music"]);
    expect(merged.description).toBeUndefined();
  });

  it("sets, clears and drops the default with its preset", () => {
    const b = book();
    expect(b.default).toBe("fast");
    expect(setDefaultPreset(b, "quality").default).toBe("quality");
    expect(setDefaultPreset(b, null).default).toBeUndefined();
    expect(() => setDefaultPreset(b, "missing")).toThrow(/No preset "missing"/);
    const after = deletePreset(b, "fast");
    expect(after.default).toBeUndefined();
    expect(after.presets.map((p) => p.name)).toEqual(["quality"]);
    expect(savePreset(b, "fast", { default: false }).book.default).toBeUndefined();
  });

  it("selects the default, a named preset, or none; a missing name is an error", () => {
    const b = book();
    expect(activePreset(b)?.name).toBe("fast");
    expect(activePreset(b, "quality")?.name).toBe("quality");
    expect(activePreset(b, "none")).toBeUndefined();
    expect(() => activePreset(b, "typo")).toThrow(/No preset "typo"/);
    expect(activePreset(setDefaultPreset(b, null))).toBeUndefined();
  });

  it("reads a stored book leniently, dropping what no longer validates", () => {
    const b = readBook({
      default: "gone",
      presets: [
        { name: "ok", models: { image: ["fal:x"], bogus: ["fal:y"], video: "not a ref" } },
        { name: "BAD" },
        { name: "ok", models: {} },
      ],
    });
    expect(b.default).toBeUndefined();
    expect(b.presets).toEqual([{ name: "ok", models: { image: ["fal:x"] } }]);
    expect(readBook(null)).toEqual(emptyBook());
  });

  it("picks the first ref of the command's own provider for its tasks", () => {
    const fast = activePreset(book());
    if (!fast) throw new Error("no preset");
    expect(presetChoice(fast, { command: "gemini generate" })?.options).toEqual({
      model: "gemini-2.5-flash-image",
    });
    expect(presetChoice(fast, { command: "fal image" })?.options).toEqual({
      model: "fal-ai/flux/schnell",
    });
    // minimax generate-video serves video and image-to-video; the video ref matches.
    expect(presetChoice(fast, { command: "minimax generate-video" })).toMatchObject({
      task: "video",
      options: { model: "MiniMax-Hailuo-02" },
    });
    // No ref of the provider, or a command that takes any model: nothing.
    expect(presetChoice(fast, { command: "openai generate" })).toBeUndefined();
    expect(presetChoice(fast, { command: "fal run" })).toBeUndefined();
    expect(presetChoice(fast, { command: "media optimize-image" })).toBeUndefined();
  });

  it("routes generate and speech generate through provider:model refs", () => {
    const fast = activePreset(book());
    if (!fast) throw new Error("no preset");
    expect(presetChoice(fast, { command: "generate", task: "image" })?.options).toEqual({
      model: "gemini:gemini-2.5-flash-image",
    });
    expect(
      presetChoice(fast, { command: "generate", task: "image", provider: "fal" })?.options,
    ).toEqual({ model: "fal:fal-ai/flux/schnell" });
    expect(presetChoice(fast, { command: "generate", task: "3d" })).toBeUndefined();
    expect(presetChoice(fast, { command: "speech generate" })?.options).toEqual({
      model: "tts-1",
      provider: "openai",
    });
    expect(presetChoice(fast, { command: "speech generate", provider: "openai" })?.options).toEqual(
      { model: "tts-1" },
    );
    expect(presetChoice(fast, { command: "speech generate", provider: "gemini" })).toBeUndefined();
  });

  it("knows which commands a preset can ever apply to", () => {
    expect(presetApplies("gemini generate")).toBe(true);
    expect(presetApplies("generate")).toBe(true);
    expect(presetApplies("speech generate")).toBe(true);
    expect(presetApplies("fal run")).toBe(false);
    expect(presetApplies("presets set")).toBe(false);
  });

  it("tells the task of a multi-task run from its inputs", () => {
    const video = ["video", "image-to-video"] as const;
    expect(runTasks(video, [])).toEqual(["video"]);
    expect(runTasks(video, ["image-url"])).toEqual(["image-to-video"]);
    expect(runTasks(video, ["first-frame", "prompt"])).toEqual(["image-to-video"]);
    expect(runTasks(["image", "image-edit"], ["image"])).toEqual(["image-edit"]);
    expect(runTasks(["image-edit", "upscale"], ["image"])).toEqual(["upscale"]);
    expect(
      runTasks(["video", "image-to-video", "video-edit", "lipsync"], ["video", "audio"]),
    ).toEqual(["lipsync"]);
    // Image lip-sync: a still face plus the line it speaks.
    expect(
      runTasks(["video", "image-to-video", "video-edit", "lipsync"], ["image", "audio"]),
    ).toEqual(["lipsync"]);
    expect(runTasks(["video", "image-to-video", "video-edit"], ["ref-video"])).toEqual([
      "video-edit",
    ]);
    expect(runTasks(["speech", "music", "transcription"], ["audio"])).toEqual(["transcription"]);
    // Speech or music: cannot be told, so no preset model.
    expect(runTasks(["speech", "music", "transcription"], [])).toEqual([]);
  });

  it("never gives a text-to-video model to an image-to-video run, or the reverse", () => {
    const preset = savePreset(emptyBook(), "v", {
      models: { video: "fal:t2v-model", "image-to-video": "fal:i2v-model" },
    }).preset;
    expect(presetChoice(preset, { command: "fal video" })?.model).toBe("t2v-model");
    expect(presetChoice(preset, { command: "fal video", given: ["image-url"] })?.model).toBe(
      "i2v-model",
    );
    expect(
      presetChoice(preset, { command: "generate", task: "video", given: ["image"] })?.options,
    ).toEqual({ model: "fal:i2v-model" });
    // `toapis video --image` is a reference image; --first-frame makes it image-to-video.
    const toapis = savePreset(emptyBook(), "t", {
      models: { video: "toapis:t2v", "image-to-video": "toapis:i2v" },
    }).preset;
    expect(presetChoice(toapis, { command: "toapis video", given: ["image"] })?.model).toBe("t2v");
    expect(presetChoice(toapis, { command: "toapis video", given: ["first-frame"] })?.model).toBe(
      "i2v",
    );
    const onlyI2v = savePreset(emptyBook(), "i", {
      models: { "image-to-video": "fal:i2v-model" },
    }).preset;
    expect(presetChoice(onlyI2v, { command: "fal video" })).toBeUndefined();
    expect(presetChoice(onlyI2v, { command: "generate", task: "video" })).toBeUndefined();
  });
});
