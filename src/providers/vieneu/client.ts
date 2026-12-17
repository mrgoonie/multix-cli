/**
 * VieNeu key and base URL lookup for the CLI. The HTTP client next to this
 * file stays runtime-neutral and takes both as input.
 */

import { resolveProviderBaseUrl, resolveRoutedKey } from "../../core/env-loader.js";
import { ConfigError } from "../../core/errors.js";
import { checkBaseUrl } from "../../core/url-safety.js";
import type { VieneuClientOptions } from "./cloud-client.js";
import { VIENEU_API_KEY_LINK, VIENEU_ROUTING } from "./models.js";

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
