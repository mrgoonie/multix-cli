/**
 * multix vieneu status --mode local — whether a self-hosted VieNeu-TTS v3
 * Turbo server is ready: GET /health, then the model and voice lists, which
 * also prove the key. Any of them failing fails the command.
 */

import { run } from "../../../agent/run-state.js";
import { HttpError } from "../../../core/errors.js";
import { localVieneuClient } from "../client.js";
import {
  type VieneuLocalHealth,
  getVieneuLocalHealth,
  listVieneuLocalModels,
  listVieneuLocalVoices,
} from "../local-client.js";
import { VIENEU_LOCAL_MODEL } from "../models.js";

export async function runVieneuLocalStatus(): Promise<void> {
  const client = localVieneuClient();
  const warnings: string[] = [];
  let health: VieneuLocalHealth | null = null;
  try {
    health = await getVieneuLocalHealth(client);
  } catch (error) {
    // A reverse proxy may publish only /v1; the lists below still prove the server.
    if (!(error instanceof HttpError) || error.status !== 404) throw error;
    warnings.push("GET /health is not published at this address, so its load is unknown");
  }
  const models = await listVieneuLocalModels(client);
  const voices = await listVieneuLocalVoices(client);
  const model = models[0] ?? null;
  if (model?.id !== VIENEU_LOCAL_MODEL) {
    warnings.push(
      `this server reports ${model ? `"${model.id}"` : "no model"}; multix supports ${VIENEU_LOCAL_MODEL}`,
    );
  }
  const payload = {
    provider: "vieneu",
    mode: "local",
    base_url_host: new URL(client.baseUrl).host,
    key_configured: client.apiKey !== undefined,
    ready: model?.id === VIENEU_LOCAL_MODEL && (health === null || health.status === "ok"),
    health,
    model,
    voices: voices.length,
    warnings,
  };
  if (run.json) {
    console.log(JSON.stringify(payload));
    return;
  }
  console.log(
    `VieNeu local server (${payload.base_url_host}): ${payload.ready ? "ready" : "not ready"}`,
  );
  if (model) {
    console.log(
      `  model ${model.id}: ${model.response_formats.join(", ")}; ${model.sample_rates.join("/")} Hz`,
    );
  }
  if (health) {
    console.log(
      `  backend ${health.backend ?? "?"}: ${health.active ?? "?"} of ${health.max_streams ?? "?"} streams active, ${health.waiting ?? "?"} waiting`,
    );
  }
  console.log(`  ${voices.length} voices (multix vieneu voices list --mode local)`);
  for (const warning of warnings) console.log(`  warning: ${warning}`);
}
