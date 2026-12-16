/**
 * Who may remove any team or public review or note: MULTIX_REVIEW_MODERATORS
 * is a comma-separated list of provider-qualified logins (`github:<login>`,
 * `local:<username>`) and/or account ids (`gh-<digits>`, `local-…`, the `id`
 * of GET /api/v1/me). A bare login is ignored: a GitHub login and a local
 * username can be the same text for two different people. Matching is
 * case-insensitive for logins; account ids match exactly.
 */

import { isLocalAccountId } from "../accounts/local-auth.js";
import { csv } from "../config.js";

export interface ModeratorSubject {
  id: string;
  login: string;
}

export function isReviewModerator(list: string | undefined, account: ModeratorSubject): boolean {
  const provider = isLocalAccountId(account.id)
    ? "local"
    : account.id.startsWith("gh-")
      ? "github"
      : undefined;
  const login = account.login.trim().toLowerCase();
  return csv(list).some((entry) => {
    if (entry === account.id) return true;
    const colon = entry.indexOf(":");
    if (colon <= 0 || !provider || !login) return false;
    return (
      entry.slice(0, colon).toLowerCase() === provider &&
      entry
        .slice(colon + 1)
        .trim()
        .toLowerCase() === login
    );
  });
}
