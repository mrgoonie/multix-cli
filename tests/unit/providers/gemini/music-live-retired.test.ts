/**
 * Google shut down Lyria RealTime (`lyria-realtime-exp`) on 2026-12-15.
 * `gemini music-live` stays as a name so old scripts get a clear answer: it
 * refuses with a CONFIG_ERROR (exit 3, not retryable) before it reads a key,
 * sends a request or opens a WebSocket, whatever flags the old script passes.
 * Discovery and the verified registry no longer offer the model as runnable.
 */

import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findModelCapability,
  verifiedModels,
} from "../../../../src/capabilities/model-registry.js";
import { classifyError } from "../../../../src/core/error-classify.js";
import { ConfigError } from "../../../../src/core/errors.js";
import { registerGeminiCommands } from "../../../../src/providers/gemini/commands/index.js";
import { MUSIC_LIVE_RETIRED_MESSAGE } from "../../../../src/providers/gemini/commands/music-live.js";
import { geminiCommandFor } from "../../../../src/providers/gemini/media-models.js";

function program(): Command {
  const root = new Command().name("multix").exitOverride().enablePositionalOptions();
  registerGeminiCommands(root);
  return root;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("gemini music-live (retired)", () => {
  it("refuses an old invocation before any key, request or socket", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key-not-real");
    const fetchSpy = vi.fn();
    const socketSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("WebSocket", socketSpy);

    const run = program().parseAsync(
      [
        "gemini",
        "music-live",
        "--prompt",
        "minimal techno",
        "--weight",
        "1",
        "--bpm",
        "124",
        "--duration",
        "60",
        "--output",
        "live.wav",
      ],
      { from: "user" },
    );
    await expect(run).rejects.toBeInstanceOf(ConfigError);
    await expect(run).rejects.toThrow(MUSIC_LIVE_RETIRED_MESSAGE);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(socketSpy).not.toHaveBeenCalled();
  });

  it("names the shutdown date and the replacements, and classifies as fix-the-setup", () => {
    expect(MUSIC_LIVE_RETIRED_MESSAGE).toContain("2026-12-15");
    for (const model of ["lyria-4", "lyria-3.5", "lyria-3-clip-preview"]) {
      expect(MUSIC_LIVE_RETIRED_MESSAGE).toContain(`--model ${model}`);
    }
    expect(MUSIC_LIVE_RETIRED_MESSAGE).toContain("multix gemini generate-music");
    const info = classifyError(new ConfigError(MUSIC_LIVE_RETIRED_MESSAGE));
    expect(info).toMatchObject({ code: "CONFIG_ERROR", exit_code: 3, retryable: false });
  });

  it("is never offered as a runnable model", () => {
    expect(findModelCapability("lyria-realtime-exp")).toBeUndefined();
    expect(verifiedModels({ task: "music" }).map((m) => m.command)).not.toContain(
      "gemini music-live",
    );
    expect(geminiCommandFor("lyria-realtime-exp", "music")).toBeUndefined();
    expect(geminiCommandFor("lyria-4", "music")).toBe("gemini generate-music");
  });
});
