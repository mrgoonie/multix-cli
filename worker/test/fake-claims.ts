/** The idempotency claims of a JobQuota stand-in, held in memory with the real rules. */

import type { JobQuota, RequestClaim } from "../src/jobs/account-job-quota.js";

export function memoryClaims(): Pick<JobQuota, "claimed" | "claim"> {
  const claims = new Map<string, RequestClaim>();
  return {
    claimed: async (userId, key) => claims.get(`${userId}:${key}`) ?? null,
    claim: async (userId, key, digest, jobId, replaces) => {
      const known = claims.get(`${userId}:${key}`);
      if (known && (replaces === undefined || known.jobId !== replaces)) return known;
      const claim = { digest, jobId, claimedAt: 0 };
      claims.set(`${userId}:${key}`, claim);
      return claim;
    },
  };
}
