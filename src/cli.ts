#!/usr/bin/env node
import { createRequire } from "node:module";
import { Command } from "commander";
import { exitWithError, installAgentRuntime, writeOut } from "./agent/agent-runtime.js";
import { settleTelemetry } from "./agent/fetch-telemetry.js";
import { run } from "./agent/run-state.js";
import { AGENT_INTRO } from "./commands/agent/agent-intro.js";
import { resolveRemoteUrl } from "./commands/agent/history-sync.js";
import { registerCommands } from "./commands/index.js";
import { loadEnv } from "./core/index.js";
import { syncAfterRun } from "./media-library/output-sync.js";
import { isProjectEnvName } from "./project-env-names.js";
import { analyzeAfterRun } from "./video-analysis/analyze-after-run.js";

// Load .env files before parsing flags so env-dependent defaults work
loadEnv({ isProjectEnvName });

const require = createRequire(import.meta.url);
// biome-ignore lint/suspicious/noExplicitAny: JSON import
const pkg = require("../package.json") as any;

const program = new Command()
  .name("multix")
  .description(
    "AI multimodal CLI — image/video/audio/3D generation, editing, transcription, and media processing via OpenAI, Gemini, MiniMax, OpenRouter, Leonardo, BytePlus, ElevenLabs, fal.ai, WaveSpeedAI, Atlas Cloud, Replicate, Runway, HeyGen, Sume, TopView, ffmpeg, and ImageMagick",
  )
  // Root options (e.g. --version) are only parsed before the subcommand, so
  // subcommands can define their own --version (multix replicate run --version <id>).
  .enablePositionalOptions();

// `multix -V` prints the bare version on line 1, then where an agent should start.
// This listener must be added before .version() so it runs first and ends the process.
// Under --json / MULTIX_OUTPUT=json the listener stays out of the way so commander's own
// version output is captured into the single result envelope (stdout stays one line).
program.on("option:version", () => {
  const json =
    process.argv.includes("--json") || process.env.MULTIX_OUTPUT?.toLowerCase() === "json";
  if (json) return;
  writeOut(`${pkg.version}\n${AGENT_INTRO}`);
  process.exit(0);
});
program.version(pkg.version as string);
program.addHelpText("after", AGENT_INTRO);

registerCommands(program);
// --json, --dry-run, classified errors and the run history for every command.
// Files go to the media library afterwards only if `multix library sync` was turned on.
// Videos are analyzed afterwards only with MULTIX_ANALYZE_VIDEOS=1.
installAgentRuntime(program, pkg.version as string, async (warn) => {
  await syncAfterRun(resolveRemoteUrl, warn);
  const note = (message: string) => void process.stderr.write(`${message}\n`);
  await analyzeAfterRun(run.recordedId, warn, note);
});

program.parseAsync(process.argv).catch(async (err: unknown) => {
  // A failure right after a response still reports the usage, model and job it carried.
  // Shorter than the success path's 2 s: a JSON body that already arrived parses in
  // milliseconds, and only a stalled one (which the command gave up on) reaches the bound,
  // so the wait must not hold an error exit long.
  await settleTelemetry(1_000);
  exitWithError(err);
});
