/** The self-hosted VieNeu server's line in `multix check`. */

import { resolveKey } from "../../core/env-loader.js";
import { localVieneuClient } from "./client.js";
import { getVieneuLocalHealth } from "./local-client.js";
import { VIENEU_LOCAL_ROUTING } from "./models.js";

/**
 * Whether the configured server answers GET /health (free, 5 s). Undefined when
 * neither local variable is set: nobody said there is a server to look for.
 */
export async function vieneuLocalReport(): Promise<
  { ready: boolean; message: string } | undefined
> {
  const names = [VIENEU_LOCAL_ROUTING.name, ...VIENEU_LOCAL_ROUTING.keyEnvs];
  if (!names.some((name) => resolveKey(name)?.trim())) return undefined;
  try {
    const client = localVieneuClient();
    const health = await getVieneuLocalHealth({ ...client, timeoutMs: 5000 });
    return {
      ready: health.status === "ok",
      message: `VieNeu-TTS server at ${new URL(client.baseUrl).host} is ${health.status ?? "in an unknown state"} (${health.backend ?? "unknown"} backend, ${health.max_streams ?? "?"} streams)`,
    };
  } catch (error) {
    return {
      ready: false,
      message: `VieNeu-TTS server not usable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
