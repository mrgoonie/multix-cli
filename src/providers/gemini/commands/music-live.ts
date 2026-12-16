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
import {
  LYRIA_REALTIME_SHUTDOWN,
  MUSIC_LIVE_REPLACEMENT_HINT,
  MUSIC_LIVE_RETIRED_MESSAGE,
} from "../music-live-retired.js";

export { LYRIA_REALTIME_SHUTDOWN, MUSIC_LIVE_RETIRED_MESSAGE } from "../music-live-retired.js";

/**
 * Print the replacement command on stderr (the agent runtime lifts it into
 * `next[]`), then refuse. Used by the command and by the CLI cost preflight,
 * which runs before the action for `--estimate` / `--max-cost`.
 */
export function refuseMusicLive(): never {
  process.stderr.write(`${MUSIC_LIVE_REPLACEMENT_HINT}\n`);
  throw new ConfigError(MUSIC_LIVE_RETIRED_MESSAGE);
}

export function registerGeminiMusicLiveCommand(parent: Command): void {
  parent
    .command("music-live")
    .description(
      `Retired: Lyria RealTime was shut down by Google on ${LYRIA_REALTIME_SHUTDOWN}; use gemini generate-music`,
    )
    .allowUnknownOption()
    .allowExcessArguments()
    .action(() => refuseMusicLive());
}
