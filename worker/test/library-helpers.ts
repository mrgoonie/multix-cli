/** One account's library in memory over a mock S3 bucket, with a clock tests can move. */

import { type R2Settings, R2SettingsUnreadableError } from "../src/accounts/r2-settings.js";
import type {
  AccountLibraryNamespace,
  AccountLibraryStub,
} from "../src/library/account-library.js";
import { jobPrefixOf } from "../src/library/account-library.js";
import type { AiHost } from "../src/library/ai-runner.js";
import { type LibraryCore, createLibraryCore } from "../src/library/library-core.js";
import type { ConnectedStorage } from "../src/library/library-reconciler.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { R2Client } from "../src/storage/r2-client.js";
import type { SqlPort } from "../src/usage/sql-port.js";
import { mockS3 } from "./mock-s3.js";
import { memorySql, testClock } from "./usage-sql.js";

export const S3_KEYS = {
  accessKeyId: "LIBRARYACCESSKEY0001",
  secretAccessKey: "library-secret-access-key-0123456789",
};
export const SETTINGS: R2Settings = {
  accountId: "0123456789abcdef0123456789abcdef",
  bucket: "media",
  ...S3_KEYS,
};
export const OTHER_BUCKET: R2Settings = { ...SETTINGS, bucket: "second" };
export const DAY = 86_400_000;

export type Storage = ReturnType<typeof mockS3>;
export type Clock = ReturnType<typeof testClock>;

export async function connect(
  settings: R2Settings | null,
  fetch: Storage["fetch"],
): Promise<ConnectedStorage | null> {
  if (!settings) return null;
  return {
    settings,
    binding: await storageBindingOf(settings),
    client: new R2Client({ ...settings, fetch: fetch as never }),
  };
}

export function world(
  options: { pageSize?: number; ai?: (user: string) => AiHost; analysisDb?: D1Database } = {},
) {
  const clock = testClock();
  const s3 = mockS3({ ...S3_KEYS, now: clock.now, pageSize: options.pageSize });
  /** What each account has saved as its storage; SETTINGS unless changed. */
  const settings = new Map<string, R2Settings | null>();
  /** Accounts whose saved settings cannot be read at the moment. */
  const unreadable = new Set<string>();
  const settingsOf = (name: string) =>
    settings.has(name) ? (settings.get(name) as R2Settings | null) : SETTINGS;
  const cores = new Map<string, LibraryCore>();
  const databases: SqlPort[] = [];
  const open = (name: string, sql: SqlPort = memorySql()) => {
    const core = createLibraryCore({
      sql,
      name,
      now: clock.now,
      storage: async (user) => {
        if (unreadable.has(user)) throw new R2SettingsUnreadableError();
        return connect(settingsOf(user), s3.fetch);
      },
      jobPrefix: (user, current, jobId) => jobPrefixOf(user)(current, jobId),
      ai: options.ai,
      analysisDb: options.analysisDb,
    });
    cores.set(name, core);
    databases.push(sql);
    return core;
  };
  const core = (name: string) => cores.get(name) ?? open(name);
  /** Run everything that is due now, as the alarm would. */
  const settle = async (name: string) => {
    for (let i = 0; i < 100; i++) {
      const due = core(name).nextDue();
      if (due === null || due > clock.now()) return;
      await core(name).reconcile();
    }
    throw new Error("the library never settled");
  };
  /** MULTIX_LIBRARY stand-in: calls are async and cloned, as over RPC. */
  const namespace: AccountLibraryNamespace = {
    getByName: (name) =>
      new Proxy({} as AccountLibraryStub, {
        get: (_t, method: string) =>
          method === "then"
            ? undefined
            : async (...args: unknown[]) => {
                const api = core(name).api as unknown as Record<
                  string,
                  (...a: unknown[]) => unknown
                >;
                return structuredClone(await api[method]?.(...structuredClone(args)));
              },
      }),
  };
  /** Every row of a table, as it is stored. */
  const dump = (table: string) => databases.flatMap((sql) => sql.exec(`SELECT * FROM ${table}`));
  return { clock, s3, settings, unreadable, open, core, settle, namespace, dump, databases };
}
