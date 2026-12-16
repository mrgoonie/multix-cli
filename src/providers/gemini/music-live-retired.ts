/**
 * The refusal for the retired `gemini music-live` command, runtime-neutral
 * (no node:* imports) so the cost preflight shared with the MCP Worker can
 * refuse the same way the command does.
 *
 * Google shut down Lyria RealTime and the Live Music API
 * (`lyria-realtime-exp`) on 2026-12-15, with no automatic rerouting.
 */

export const LYRIA_REALTIME_SHUTDOWN = "2026-12-15";

export const MUSIC_LIVE_COMMAND = "gemini music-live";

export const MUSIC_LIVE_RETIRED_MESSAGE = [
  `gemini music-live is retired: Google shut down Lyria RealTime and the Live Music API (lyria-realtime-exp) on ${LYRIA_REALTIME_SHUTDOWN}.`,
  "Generate music with `multix gemini generate-music --model lyria-4` (full song, paid tier),",
  "`--model lyria-3.5` (full song) or `--model lyria-3-clip-preview` (30 s clip).",
  "See https://aistudio.google.com/docs/music-generation",
].join(" ");

/** The follow-up an agent runtime lifts into `next[]` (a stderr line it can parse). */
export const MUSIC_LIVE_REPLACEMENT_HINT =
  "Use: multix gemini generate-music --model lyria-4 --prompt <text>";
