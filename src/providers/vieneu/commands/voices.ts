/**
 * multix vieneu voices — `list` shows the v4 voice catalogue (GET /v1/voices?engine=v4),
 * plus the account's own cloned voices when VIENEU_API_KEY is set. Not billed.
 * `--mode local` lists a self-hosted server's voices, and `voices clone` enrolls
 * one there. Ids belong to one engine: a self-hosted v3 id is not a v4 voice.
 */

import type { Command } from "commander";
import { run } from "../../../agent/run-state.js";
import { createLogger } from "../../../core/logger.js";
import { optionalVieneuClient } from "../client.js";
import { listVieneuVoices } from "../cloud-client.js";
import { VIENEU_CLONE_LINK } from "../models.js";
import { listLocalVoices, registerVieneuCloneCommand } from "./local-voices.js";
import { foldText, parseVieneuEngine, parseVieneuMode } from "./options.js";

interface VoicesListOptions {
  mode?: string;
  engine?: string;
  kind?: string;
  gender?: string;
  region?: string;
  search?: string;
  verbose?: boolean;
}

export function registerVieneuVoicesCommand(parent: Command): void {
  const voices = parent.command("voices").description("VieNeu voices");
  voices
    .command("list")
    .description(
      "List v4 voices with region, gender, kind and engine (your clones too when VIENEU_API_KEY is set), or a self-hosted server's voices with --mode local",
    )
    .option("--mode <mode>", "cloud (hosted v4) or local (your v3 Turbo server)", "cloud")
    .option("--engine <engine>", "Engine; only v4 (cloud)")
    .option("--kind <kind>", "catalog or cloned (cloud)")
    .option("--gender <gender>", "Filter by gender as VieNeu labels it")
    .option("--region <region>", "Filter by region as VieNeu labels it (cloud)")
    .option("--search <text>", "Match id, name or description (accents ignored)")
    .option("-v, --verbose", "Verbose logging")
    .action(async (opts: VoicesListOptions) => {
      const logger = createLogger({ verbose: opts.verbose ?? false, stderr: run.json });
      if (parseVieneuMode(opts.mode) === "local") return listLocalVoices(opts, logger);
      const engine = parseVieneuEngine(opts.engine);
      const client = optionalVieneuClient();
      const all = await listVieneuVoices({ ...client, engine });
      const want = (value: string | undefined, actual: string | null) =>
        value === undefined || foldText(actual) === foldText(value);
      const needle = opts.search ? foldText(opts.search) : undefined;
      const list = all.filter(
        (v) =>
          want(opts.kind, v.kind) &&
          want(opts.gender, v.gender) &&
          want(opts.region, v.region) &&
          (needle === undefined ||
            [v.id, v.name, v.description].some((f) => foldText(f).includes(needle))),
      );
      if (run.json) {
        console.log(
          JSON.stringify({
            provider: "vieneu",
            mode: "cloud",
            engine,
            authenticated: client.apiKey !== undefined,
            count: list.length,
            voices: list,
          }),
        );
        return;
      }
      for (const v of list) {
        const meta = [v.name, v.gender, v.region, v.kind, v.engine].filter(Boolean).join(" | ");
        console.log(`${v.id}  ${meta}`);
      }
      logger.info(`${list.length} of ${all.length} v4 voices`);
      if (!client.apiKey) {
        logger.info(
          `Set VIENEU_API_KEY to include your cloned voices (clones are made at ${VIENEU_CLONE_LINK})`,
        );
      }
    });
  registerVieneuCloneCommand(voices);
}
