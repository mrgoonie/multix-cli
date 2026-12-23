/**
 * Registers the `vieneu` command group (hosted VieNeu Cloud API v4, and a self-hosted
 * VieNeu-TTS v3 Turbo server with --mode local).
 */

import type { Command } from "commander";
import { registerVieneuJobCommand } from "./job.js";
import { registerVieneuStatusCommand } from "./status.js";
import { registerVieneuTtsCommand } from "./tts.js";
import { registerVieneuVoicesCommand } from "./voices.js";

export function registerVieneuCommands(program: Command): void {
  const vieneu = program
    .command("vieneu")
    .description(
      "Vietnamese text-to-speech and voices: VieNeu Cloud API v4 (sync, pcm/ulaw streaming, async jobs), or your own VieNeu-TTS v3 Turbo server with --mode local",
    );
  registerVieneuTtsCommand(vieneu);
  registerVieneuJobCommand(vieneu);
  registerVieneuVoicesCommand(vieneu);
  registerVieneuStatusCommand(vieneu);
}
