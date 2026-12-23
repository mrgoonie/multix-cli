/**
 * One balance check for one account with its saved keys, shared by the
 * dashboard, the REST API and the ledger alarm.
 */

import type { AccountStore } from "../accounts/account-store.js";
import type { ProviderSecretName } from "../provider-secret-names.js";
import { type FetchLike, fetchProviderBalances } from "./provider-balances.js";
import type { BalanceReading } from "./usage-types.js";

export async function readAccountBalances(
  accounts: AccountStore,
  fetch: FetchLike,
  userId: string,
  now: number,
  skip: readonly string[] = [],
): Promise<BalanceReading[]> {
  const [keys, records] = await Promise.all([
    accounts.providerKeys(userId),
    accounts.secrets(userId),
  ]);
  const savedAt: Partial<Record<ProviderSecretName, number>> = {};
  for (const [name, record] of Object.entries(records)) {
    if (record) savedAt[name as ProviderSecretName] = record.updatedAt;
  }
  return fetchProviderBalances(keys, fetch, now, { savedAt, skip });
}
