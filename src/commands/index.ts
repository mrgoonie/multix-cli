/**
 * Command registry — all top-level subcommand groups are registered here.
 * Each provider/command phase appends its registrar; cli.ts calls registerCommands once.
 */

import type { Command } from "commander";
import { checkImageFormatBeforeAction } from "../core/image-webp-finalize.js";
import { applyPresetBeforeAction } from "../presets/preset-hook.js";
import { registerAtlasCloudCommands } from "../providers/atlascloud/commands/index.js";
import { registerBytePlusCommands } from "../providers/byteplus/commands/index.js";
import { registerCloudflareCommands } from "../providers/cloudflare/commands/index.js";
import { registerElevenLabsCommands } from "../providers/elevenlabs/commands/index.js";
import { registerFalCommands } from "../providers/fal/commands/index.js";
import { registerFishCommands } from "../providers/fish/commands/index.js";
import { registerGeminiCommands } from "../providers/gemini/commands/index.js";
import { registerHeygenCommands } from "../providers/heygen/commands/index.js";
import { registerIteraComputeCommands } from "../providers/iteracompute/commands/index.js";
import { registerLeonardoCommands } from "../providers/leonardo/commands/index.js";
import { registerMetaCommands } from "../providers/meta/commands/index.js";
import { registerMinimaxCommands } from "../providers/minimax/commands/index.js";
import { registerOpenAICommands } from "../providers/openai/commands/index.js";
import { registerOpenRouterCommands } from "../providers/openrouter/commands/index.js";
import { registerReplicateCommands } from "../providers/replicate/commands/index.js";
import { registerRunwayCommands } from "../providers/runway/commands/index.js";
import { registerSumeCommands } from "../providers/sume/commands/index.js";
import { registerToapisCommands } from "../providers/toapis/commands/index.js";
import { registerTopviewCommands } from "../providers/topview/commands/index.js";
import { registerVieneuCommands } from "../providers/vieneu/commands/index.js";
import { registerWaveSpeedCommands } from "../providers/wavespeed/commands/index.js";
import { registerCatalogCommands } from "./agent/catalog-command.js";
import { registerGuideCommand } from "./agent/guide-command.js";
import { registerHistoryCommands } from "./agent/history-command.js";
import { registerModelsCommand } from "./agent/models-command.js";
import { registerPresetsCommand } from "./agent/presets-command.js";
import { registerSkillsCommand } from "./agent/skills-command.js";
import { registerCheckCommand } from "./check.js";
import { registerDocCommands } from "./doc/index.js";
import { registerGenerateCommand } from "./generate/index.js";
import { registerLibraryCommands } from "./library/index.js";
import { registerMediaCommands } from "./media/index.js";
import { registerPromptCommands } from "./prompt/index.js";
import { registerSceneCommands } from "./scene/index.js";
import { registerSpeechCommands } from "./speech/index.js";
import { registerUpdateCommand } from "./update.js";
import { registerVideoCommands } from "./video/index.js";
import { registerWorkflowCommands } from "./workflow/index.js";

export function registerCommands(program: Command): void {
  // First: the agent runtime's pre-action (cost pre-flight, history) must see the preset's model.
  applyPresetBeforeAction(program);
  checkImageFormatBeforeAction(program);
  registerCheckCommand(program);
  registerUpdateCommand(program);
  registerGeminiCommands(program);
  registerMinimaxCommands(program);
  registerOpenAICommands(program);
  registerOpenRouterCommands(program);
  registerLeonardoCommands(program);
  registerBytePlusCommands(program);
  registerCloudflareCommands(program);
  registerElevenLabsCommands(program);
  registerFalCommands(program);
  registerWaveSpeedCommands(program);
  registerFishCommands(program);
  registerAtlasCloudCommands(program);
  registerReplicateCommands(program);
  registerRunwayCommands(program);
  registerHeygenCommands(program);
  registerSumeCommands(program);
  registerTopviewCommands(program);
  registerToapisCommands(program);
  registerIteraComputeCommands(program);
  registerMetaCommands(program);
  registerVieneuCommands(program);
  registerSpeechCommands(program);
  registerGenerateCommand(program);
  registerMediaCommands(program);
  registerVideoCommands(program);
  registerSceneCommands(program);
  registerDocCommands(program);
  registerPromptCommands(program);
  registerModelsCommand(program);
  registerPresetsCommand(program);
  registerGuideCommand(program);
  registerSkillsCommand(program);
  registerLibraryCommands(program);
  registerWorkflowCommands(program);
  registerHistoryCommands(program);
  registerCatalogCommands(program);
}
