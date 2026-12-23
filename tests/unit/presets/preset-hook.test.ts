import { describe, expect, it } from "vitest";
import { recordInArgv } from "../../../src/presets/preset-hook.js";

describe("preset argv recording", () => {
  it("adds the preset's flags before a -- separator so positionals stay positionals", () => {
    const argv = ["fal", "image", "--json", "--", "-a prompt that starts with a dash"];
    recordInArgv(argv, { model: "fal-ai/flux/dev" });
    expect(argv).toEqual([
      "fal",
      "image",
      "--json",
      "--model",
      "fal-ai/flux/dev",
      "--",
      "-a prompt that starts with a dash",
    ]);
    const plain = ["speech", "generate", "--text", "hi"];
    recordInArgv(plain, { model: "tts-1", provider: "openai" });
    expect(plain.slice(-4)).toEqual(["--model", "tts-1", "--provider", "openai"]);
  });
});
