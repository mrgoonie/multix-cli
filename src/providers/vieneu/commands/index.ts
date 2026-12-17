/**
 * Registers the `vieneu` command group (hosted VieNeu Cloud API v4).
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
      "VieNeu Cloud API v4: Vietnamese text-to-speech (sync, pcm/ulaw streaming, async jobs) and voices",
    );
  registerVieneuTtsCommand(vieneu);
  registerVieneuJobCommand(vieneu);
  registerVieneuVoicesCommand(vieneu);
  registerVieneuStatusCommand(vieneu);
}
