/**
 * multix gemini music-live — retired.
 *
 * Google shut down Lyria RealTime and the Live Music API
 * (`lyria-realtime-exp`) on 2026-12-15, with no automatic rerouting. The
 * command name stays so an old script gets a clear answer instead of
 * "unknown command": it accepts any flags and refuses with a CONFIG_ERROR
 * (exit 3 under --json; retrying never helps) before it reads a key or
 * opens a connection.
 *
 * Reference: https://aistudio.google.com/docs/realtime-music-generation
 */

import type { Command } from "commander";
import { ConfigError } from "../../../core/errors.js";

export const LYRIA_REALTIME_SHUTDOWN = "2026-12-15";

export const MUSIC_LIVE_RETIRED_MESSAGE = [
  `gemini music-live is retired: Google shut down Lyria RealTime and the Live Music API (lyria-realtime-exp) on ${LYRIA_REALTIME_SHUTDOWN}.`,
  "Generate music with `multix gemini generate-music --model lyria-4` (full song, paid tier),",
  "`--model lyria-3.5` (full song) or `--model lyria-3-clip-preview` (30 s clip).",
  "See https://aistudio.google.com/docs/music-generation",
].join(" ");

export function registerGeminiMusicLiveCommand(parent: Command): void {
  parent
    .command("music-live")
    .description(
      `Retired: Lyria RealTime was shut down by Google on ${LYRIA_REALTIME_SHUTDOWN}; use gemini generate-music`,
    )
    .allowUnknownOption()
    .allowExcessArguments()
    .action(() => {
      throw new ConfigError(MUSIC_LIVE_RETIRED_MESSAGE);
    });
}
