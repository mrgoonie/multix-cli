/**
 * Scopes of REST API keys. Each `/api/v1` route needs one scope (GET /me
 * needs none); a key carries the scopes chosen when it was created in the
 * dashboard, and they never change afterwards.
 *
 * `workflows:authorize` lets a key authorize a skill workflow for the account,
 * so that runs of it may spend money through the account's provider keys. A
 * key handed to an agent or CI must not be able to approve a workflow it may
 * have published itself, so no key gets this scope unless the user ticks it,
 * and keys created before scopes existed get every other scope
 * (LEGACY_API_KEY_SCOPES).
 */

export const API_KEY_SCOPES = [
  "account",
  "jobs",
  "skills",
  "workflows",
  "workflows:authorize",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** Scopes of a key stored before keys had scopes: everything but workflow authorization. */
export const LEGACY_API_KEY_SCOPES: readonly ApiKeyScope[] = [
  "account",
  "jobs",
  "skills",
  "workflows",
];

/** Scopes the dashboard ticks by default for a new key (the same as a legacy key). */
export const DEFAULT_API_KEY_SCOPES: readonly ApiKeyScope[] = LEGACY_API_KEY_SCOPES;

const SCOPE_SET: ReadonlySet<string> = new Set(API_KEY_SCOPES);

export function isApiKeyScope(value: unknown): value is ApiKeyScope {
  return typeof value === "string" && SCOPE_SET.has(value);
}

/**
 * Validate a chosen scope list: at least one, all known. Returns them in
 * API_KEY_SCOPES order without duplicates, or null when the list is invalid.
 */
export function parseApiKeyScopes(values: readonly unknown[]): ApiKeyScope[] | null {
  if (values.length === 0 || !values.every(isApiKeyScope)) return null;
  const chosen = new Set(values);
  return API_KEY_SCOPES.filter((scope) => chosen.has(scope));
}

/**
 * The scopes a stored key holds. Missing means a key created before scopes
 * existed; an unreadable list grants nothing (fail closed).
 */
export function effectiveScopes(stored: unknown): ApiKeyScope[] {
  if (stored === undefined) return [...LEGACY_API_KEY_SCOPES];
  if (!Array.isArray(stored)) return [];
  return API_KEY_SCOPES.filter((scope) => stored.includes(scope));
}

const RESOURCE_SCOPES: Record<string, ApiKeyScope> = {
  "provider-keys": "account",
  storage: "account",
  "api-keys": "account",
  catalog: "jobs",
  "model-catalog": "jobs",
  jobs: "jobs",
  events: "jobs",
  skills: "skills",
  "skill-shares": "skills",
  workflows: "workflows",
  "workflow-runs": "workflows",
  "workflow-authorizations": "workflows",
};

/**
 * The scope a request needs, from the path segments after `/api/v1` and the
 * method. Null means any valid key may call it: GET /me, a key revoking
 * itself, and unknown paths (which answer 404).
 */
export function requiredScope(
  parts: readonly string[],
  method: string,
  callerKeyId?: string,
): ApiKeyScope | null {
  const [resource, id] = parts;
  if (!resource || resource === "me") return null;
  if (resource === "api-keys" && method === "DELETE" && id !== undefined && id === callerKeyId) {
    return null;
  }
  if (resource === "workflow-authorizations" && !id && method === "POST") {
    return "workflows:authorize";
  }
  return RESOURCE_SCOPES[resource] ?? null;
}
