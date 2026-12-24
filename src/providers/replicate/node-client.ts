/**
 * Node-only wiring for the Replicate client: env resolution and defaults.
 * Token: REPLICATE_API_TOKEN (official name), falling back to REPLICATE_API_KEY.
 * REPLICATE_BASE_URL overrides the API root (mock servers, proxies, tests).
 */

import { resolveFirstKey, resolveKey, resolveProviderBaseUrl } from "../../core/env-loader.js";
import { requireKey } from "../../core/required-key.js";
import { ReplicateClient } from "./client.js";
import {
  DEFAULT_REPLICATE_IMAGE_MODEL,
  DEFAULT_REPLICATE_VIDEO_MODEL,
  REPLICATE_ROUTING,
} from "./models.js";

export const [REPLICATE_TOKEN_ENV, REPLICATE_TOKEN_FALLBACK_ENV] = REPLICATE_ROUTING.keyEnvs;

/** The configured token and which env var supplied it, or undefined. */
export function resolveReplicateToken(): { token: string; envUsed: string } | undefined {
  const found = resolveFirstKey(...REPLICATE_ROUTING.keyEnvs);
  return found ? { token: found.value, envUsed: found.envUsed } : undefined;
}

export function requireReplicateToken(): string {
  return requireKey(
    REPLICATE_TOKEN_ENV,
    resolveReplicateToken()?.token,
    `${REPLICATE_TOKEN_ENV} is not set (${REPLICATE_TOKEN_FALLBACK_ENV} is also accepted). Get one at https://replicate.com/account/api-tokens`,
  );
}

export function replicateBaseUrl(): string {
  return resolveProviderBaseUrl(REPLICATE_ROUTING);
}

export function replicateImageModel(): string {
  return resolveKey("REPLICATE_IMAGE_MODEL")?.trim() || DEFAULT_REPLICATE_IMAGE_MODEL;
}

export function replicateVideoModel(): string {
  return resolveKey("REPLICATE_VIDEO_MODEL")?.trim() || DEFAULT_REPLICATE_VIDEO_MODEL;
}

/** Build a client from env. Throws ConfigError when no token is configured. */
export function createReplicateClient(): ReplicateClient {
  return new ReplicateClient({ apiKey: requireReplicateToken(), baseUrl: replicateBaseUrl() });
}
