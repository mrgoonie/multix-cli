/**
 * multix vieneu status — what the VieNeu Cloud API offers now (GET /v1/engines,
 * no key) and, with VIENEU_API_KEY, what the key can spend (GET /v1/balance).
 * Neither call is billed. Token figures are VieNeu's own; multix converts
 * nothing to money. `--mode local` checks a self-hosted server instead.
 */

import type { Command } from "commander";
import { run } from "../../../agent/run-state.js";
import { createLogger } from "../../../core/logger.js";
import { optionalVieneuClient } from "../client.js";
import { getVieneuBalance, getVieneuEngines } from "../cloud-client.js";
import { runVieneuLocalStatus } from "./local-status.js";
import { parseVieneuMode } from "./options.js";

interface StatusOptions {
  mode?: string;
  verbose?: boolean;
}

function pick(balance: Record<string, unknown>) {
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const plan = (balance.plan ?? null) as Record<string, unknown> | null;
  return {
    remaining_tokens: num(balance.remaining),
    spendable_tokens: num(balance.spendableTokens),
    total_remaining_tokens: num(balance.totalRemainingTokens),
    plan: plan
      ? {
          status: typeof plan.status === "string" ? plan.status : null,
          is_trial: plan.isTrial === true,
          remaining_tokens: num(plan.remainingTokens),
          daily_remaining: num(plan.dailyRemaining),
          weekly_remaining: num(plan.weeklyRemaining),
          expires_at: typeof plan.expiresAt === "string" ? plan.expiresAt : null,
        }
      : null,
  };
}

export function registerVieneuStatusCommand(parent: Command): void {
  parent
    .command("status")
    .description(
      "VieNeu Cloud engines and the key's token balance (not billed), or with --mode local whether your own server is ready",
    )
    .option("--mode <mode>", "cloud (hosted v4) or local (your v3 Turbo server)", "cloud")
    .option("-v, --verbose", "Verbose logging")
    .action(async (opts: StatusOptions) => {
      if (parseVieneuMode(opts.mode) === "local") return runVieneuLocalStatus();
      const logger = createLogger({ verbose: opts.verbose ?? false, stderr: run.json });
      const client = optionalVieneuClient();
      const engines = await getVieneuEngines(client);
      const balance = client.apiKey ? pick(await getVieneuBalance(client)) : null;
      const payload = {
        provider: "vieneu",
        mode: "cloud",
        base_url_host: new URL(client.baseUrl ?? "https://api.vieneu.io").host,
        key_configured: client.apiKey !== undefined,
        global_multiplier: engines.globalMultiplier,
        engines: engines.engines,
        balance,
      };
      if (run.json) {
        console.log(JSON.stringify(payload));
        return;
      }
      console.log(`VieNeu Cloud (${payload.base_url_host})`);
      for (const e of engines.engines) {
        console.log(
          `  engine ${e.key}${e.isDefault ? " (default)" : ""}: ${e.features.join(", ")}; ${e.sampleRate ?? "?"} Hz; x${e.billingMultiplier ?? "?"} tokens per character`,
        );
      }
      if (engines.globalMultiplier !== null) {
        console.log(`  global multiplier x${engines.globalMultiplier}`);
      }
      if (balance) {
        console.log(
          `  balance: ${balance.remaining_tokens ?? "?"} tokens for one call, ${balance.spendable_tokens ?? "?"} spendable`,
        );
      } else {
        logger.info("Set VIENEU_API_KEY to see the token balance");
      }
    });
}
