/**
 * The job context of one authenticated request, shared by /mcp and the REST
 * API: the caller's keys, ownership records, the per-job container backend,
 * the job slot caps and the caller's R2 settings. Undefined when the Worker
 * has no job Durable Object bindings (then only the catalog is offered).
 */

import type { ApiKeyScope } from "../accounts/api-key-scopes.js";
import { linkExpirySeconds } from "../accounts/r2-settings.js";
import type { AppContext, AppDeps } from "../app-context.js";
import { libraryIndexFor, usageLedgerFor } from "../app-context.js";
import { type WorkerEnv, jobCapsFrom, outputLinkMaxSecondsFrom } from "../config.js";
import { accountStorage } from "../library/library-service.js";
import { MediaResolver } from "../library/media-resolver.js";
import type { ProviderKeys } from "../provider-secret-names.js";
import { MAX_PRESIGN_SECONDS } from "../storage/r2-client.js";
import type { UsageSource } from "../usage/usage-types.js";
import { durableJobQuota } from "./account-job-quota.js";
import type { JobToolsContext } from "./job-runner.js";
import { JobStore, durableJobBackend } from "./job-store.js";
import { serverDiscovery } from "./server-discovery.js";

/** Who is starting jobs, as the usage ledger records it. */
export interface JobCaller {
  source: UsageSource;
  /** `mcp:<OAuth client id>` or `api_key:<key id>`. */
  clientId?: string;
  /** What the API key may do; undefined for callers that are not limited by scopes. */
  scopes?: readonly ApiKeyScope[];
}

export function jobsContextFor(
  env: WorkerEnv,
  app: AppContext,
  userId: string,
  keys: ProviderKeys,
  deps: AppDeps,
  caller?: JobCaller,
): JobToolsContext | undefined {
  // The CLI runner needs both Durable Objects: the per-job container and the job slots.
  if (!env.MULTIX_JOBS || !env.MULTIX_JOB_QUOTA) return undefined;
  const caps = jobCapsFrom(env);
  const library = libraryIndexFor(env, deps, userId);
  return {
    userId,
    keys,
    store: new JobStore(env.ACCOUNTS_KV),
    backend: deps.jobBackend ?? durableJobBackend(env.MULTIX_JOBS),
    quota: durableJobQuota(env.MULTIX_JOB_QUOTA, caps),
    caps,
    // The job spec carries the effective link lifetime: the account's choice under the operator cap.
    r2Settings: async () => {
      const settings = await app.accounts.r2Settings(userId);
      if (!settings) return null;
      const seconds = linkExpirySeconds(settings, outputLinkMaxSecondsFrom(env));
      const { linkExpirySeconds: _chosen, ...rest } = settings;
      return seconds < MAX_PRESIGN_SECONDS ? { ...rest, linkExpirySeconds: seconds } : rest;
    },
    usage: usageLedgerFor(env, deps, userId),
    mayWriteQa: caller?.scopes?.includes("library:write") ?? true,
    library,
    media: new MediaResolver({
      index: library,
      storage: () => accountStorage(app, userId),
      mayRead: caller?.scopes?.includes("library:read") ?? true,
    }),
    discovery: serverDiscovery(env, app.fetch as typeof fetch),
    source: caller?.source,
    clientId: caller?.clientId,
  };
}
