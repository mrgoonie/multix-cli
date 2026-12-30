/**
 * Scopes of REST API keys. Each `/api/v1` route needs one scope (GET /me
 * needs none). Only the signed-in owner can choose or edit scopes in the dashboard.
 *
 * `workflows:authorize` lets a key authorize a skill workflow for the account,
 * so that runs of it may spend money through the account's provider keys. A
 * key handed to an agent or CI must not be able to approve a workflow it may
 * have published itself, so no key gets this scope unless the user ticks it.
 *
 * The usage scopes are opt-in too: `usage` reads costs, budgets, activities
 * and balances, `usage:import` only adds CLI history (all `multix history
 * sync` needs), and `usage:manage` changes budgets and records: an agent's
 * key must not be able to lift the budget that limits it.
 *
 * `library:read` lists the account's files and opens them, `library:write`
 * adds to the library (both cover the prompt library too); both are opt-in, so no earlier key gains access.
 * `library:share` makes and revokes public links, which let people without an
 * account open files, so `library:write` does not include it. `library:purge`
 * deletes files of the trash from the bucket, which nothing can undo; no other
 * scope includes it. `library:ai` sends library content to the AI provider the
 * owner turned on and spends money there, also for a search by meaning, so no
 * other scope includes it either. Keys created before scopes existed hold
 * LEGACY_API_KEY_SCOPES and gain none of these.
 */

export const API_KEY_SCOPES = [
  "account",
  "jobs",
  "skills",
  "workflows",
  "workflows:authorize",
  "usage",
  "usage:import",
  "usage:manage",
  "library:read",
  "library:write",
  "library:share",
  "library:purge",
  "library:ai",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** Scopes of a key stored before keys had scopes: no workflow authorization, no usage or library access. */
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

/**
 * The scope required for a path that has no entry in RESOURCE_SCOPES. It is
 * not in API_KEY_SCOPES, so no key can hold it: a route added to the router
 * without a scope here is refused to every key instead of open to all of them.
 */
export const UNMAPPED_RESOURCE_SCOPE = "unmapped-resource" as const;

export type RequiredScope = ApiKeyScope | typeof UNMAPPED_RESOURCE_SCOPE;

/** The scope each top-level `/api/v1` resource needs. */
export const RESOURCE_SCOPES: Readonly<Record<string, ApiKeyScope>> = {
  "provider-keys": "account",
  storage: "account",
  "api-keys": "account",
  catalog: "jobs",
  "model-catalog": "jobs",
  "model-discovery": "jobs",
  "model-reviews": "jobs",
  "model-notes": "jobs",
  jobs: "jobs",
  decisions: "jobs",
  video: "jobs",
  routes: "jobs",
  "model-presets": "jobs",
  events: "jobs",
  skills: "skills",
  "skill-shares": "skills",
  workflows: "workflows",
  "workflow-runs": "workflows",
  "workflow-authorizations": "workflows",
  usage: "usage",
  budgets: "usage",
  activities: "usage",
  library: "library:read",
  prompts: "library:read",
};

/**
 * A second scope a request needs, or null. The settings of AI descriptions
 * hold a budget, which a key may only change with `usage:manage`.
 */
export function alsoRequiredScope(parts: readonly string[], method: string): ApiKeyScope | null {
  const [resource, id, what] = parts;
  // A prompt search answers with whole entries, so it also needs to read them.
  if (resource === "prompts" && id === "search" && method === "POST") return "library:read";
  return resource === "library" && id === "ai" && !what && method === "PATCH"
    ? "usage:manage"
    : null;
}

/** Resources of the usage ledger: reads need `usage`, every change `usage:manage`. */
export const USAGE_RESOURCES: ReadonlySet<string> = new Set(["usage", "budgets", "activities"]);

/**
 * The scope a request needs, from the path segments after `/api/v1` and the
 * method. Null means any valid key may call it: only /me and a key revoking
 * itself. Any other resource missing from RESOURCE_SCOPES (including the bare
 * prefix) needs UNMAPPED_RESOURCE_SCOPE, which no key holds (fail closed).
 */
export function requiredScope(
  parts: readonly string[],
  method: string,
  callerKeyId?: string,
): RequiredScope | null {
  const [resource, id] = parts;
  if (resource === "me") return null;
  if (resource === "api-keys" && method === "DELETE" && id !== undefined && id === callerKeyId) {
    return null;
  }
  if (resource === "workflow-authorizations" && !id && method === "POST") {
    return "workflows:authorize";
  }
  if (resource === "usage" && id === "import") return "usage:import";
  if (resource && USAGE_RESOURCES.has(resource) && method !== "GET" && method !== "HEAD") {
    return "usage:manage";
  }
  // It takes a body, but only reads. A rerun itself also needs `jobs` and `library:read`.
  if (resource === "library" && parts[3] === "rerun-preview") return "library:read";
  if (resource === "library" && id === "ai" && parts[2] === "preview") return "library:read";
  if (resource === "library" && method !== "GET" && method !== "HEAD") {
    if (id === "purge") return "library:purge";
    if (id === "ai" || id === "search") return "library:ai";
    return id === "shares" ? "library:share" : "library:write";
  }
  if (resource === "prompts" && method !== "GET" && method !== "HEAD") {
    // A search by meaning is sent to the AI provider, as of the media library.
    return id === "search" ? "library:ai" : "library:write";
  }
  const scope =
    resource && Object.hasOwn(RESOURCE_SCOPES, resource) ? RESOURCE_SCOPES[resource] : undefined;
  return scope ?? UNMAPPED_RESOURCE_SCOPE;
}
