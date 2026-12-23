/**
 * VieNeu key and base URL lookup for the CLI. The HTTP clients next to this
 * file stay runtime-neutral and take both as input. The hosted API and a
 * self-hosted server each have their own key and base URL variables, so
 * neither key can reach the other's host.
 */

import { resolveProviderBaseUrl, resolveRoutedKey } from "../../core/env-loader.js";
import { ConfigError } from "../../core/errors.js";
import { checkBaseUrl } from "../../core/url-safety.js";
import type { VieneuClientOptions } from "./cloud-client.js";
import type { VieneuLocalClientOptions } from "./local-client.js";
import { VIENEU_API_KEY_LINK, VIENEU_LOCAL_ROUTING, VIENEU_ROUTING } from "./models.js";

export const [VIENEU_API_KEY_ENV] = VIENEU_ROUTING.keyEnvs;

/** The cloud API root: VIENEU_CLOUD_BASE_URL (trusted-setting rules) or the default. */
export function vieneuBaseUrl(): string {
  return checkBaseUrl(resolveProviderBaseUrl(VIENEU_ROUTING), VIENEU_ROUTING.name);
}

/** Options for a route that needs the key; throws ConfigError before anything is sent. */
export function requireVieneuClient(): VieneuClientOptions {
  const apiKey = resolveRoutedKey(VIENEU_ROUTING);
  if (!apiKey) {
    throw new ConfigError(
      `${VIENEU_API_KEY_ENV} is not set. Create a key (Developer page of the VieNeu web app): ${VIENEU_API_KEY_LINK}`,
    );
  }
  return { apiKey, baseUrl: vieneuBaseUrl() };
}

/** Options for a route where the key is optional (voices, engines). */
export function optionalVieneuClient(): VieneuClientOptions {
  const apiKey = resolveRoutedKey(VIENEU_ROUTING);
  return { ...(apiKey ? { apiKey } : {}), baseUrl: vieneuBaseUrl() };
}

/**
 * Options for the self-hosted server: VIENEU_LOCAL_BASE_URL (plain http only
 * for loopback, https elsewhere) and the optional VIENEU_LOCAL_API_KEY.
 */
export function localVieneuClient(): VieneuLocalClientOptions & { baseUrl: string } {
  const apiKey = resolveRoutedKey(VIENEU_LOCAL_ROUTING);
  const baseUrl = checkBaseUrl(
    resolveProviderBaseUrl(VIENEU_LOCAL_ROUTING),
    VIENEU_LOCAL_ROUTING.name,
  );
  return { ...(apiKey ? { apiKey } : {}), baseUrl };
}
