import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountStore } from "../src/accounts/account-store.js";
import { importEncryptionKey } from "../src/accounts/provider-secret-crypto.js";
import { AccountUsage } from "../src/usage/account-usage.js";
import { MIGRATIONS, migrate } from "../src/usage/usage-schema.js";
import { UsageService } from "../src/usage/usage-service.js";
import type { BalanceReading, CliImportEntry } from "../src/usage/usage-types.js";
import { jsonResponse } from "./helpers.js";
import { oauthEnv } from "./oauth-harness.js";
import { memorySql, testClock } from "./usage-sql.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 9, 26, 12);

function reading(at: number, over: Partial<BalanceReading> = {}): BalanceReading {
  return {
    provider: "fal",
    status: "ok",
    checkedAt: at,
    kind: "cash",
    unit: "USD",
    remaining: 10,
    used: null,
    limit: null,
    detail: null,
    observedAt: at,
    source: "api.fal.ai/v1/account/billing",
    keySavedAt: 1,
    ...over,
  };
}

const failure = (at: number, over: Partial<BalanceReading> = {}) =>
  reading(at, {
    status: "error",
    kind: null,
    unit: null,
    remaining: null,
    detail: "The provider could not be reached",
    observedAt: null,
    source: null,
    ...over,
  });

let seq = 0;
function run(at: number, over: Partial<CliImportEntry> = {}): CliImportEntry {
  seq++;
  return {
    id: `h_balance${seq}_${"x".repeat(12)}`,
    ts: new Date(at).toISOString(),
    duration_ms: 1000,
    command: "fal image",
    provider: "fal",
    model: "fal-ai/flux",
    ok: true,
    exit_code: 0,
    outputs: [{ ext: "png", bytes: 10 }],
    usage: { cost_usd: 0.5 },
    ...over,
  };
}

function setup() {
  const clock = testClock(T0);
  const sql = memorySql();
  const usage = new UsageService(sql, clock.now);
  /** Read a balance `hours` after the start. */
  const at = (hours: number, over: Partial<BalanceReading> = {}) => {
    clock.set(T0 + hours * HOUR);
    usage.saveBalances([reading(T0 + hours * HOUR, over)], "t");
  };
  return { clock, sql, usage, at, one: () => usage.balances()[0] };
}

describe("balance snapshots", () => {
  it("keeps a history and shows the newest reading", () => {
    const { sql, at, one } = setup();
    at(0, { remaining: 10 });
    at(1, { remaining: 9 });
    expect(one()).toMatchObject({ remaining: 9, observedAt: T0 + HOUR, status: "ok" });
    expect(sql.exec("SELECT unit, value, observed_at, source FROM balance_snapshots")).toEqual([
      { unit: "USD", value: 10, observed_at: T0, source: "api.fal.ai/v1/account/billing" },
      { unit: "USD", value: 9, observed_at: T0 + HOUR, source: "api.fal.ai/v1/account/billing" },
    ]);
    expect(sql.exec("SELECT * FROM usage_events")).toEqual([]);
  });

  it("keeps the last amounts and their time when a check fails", () => {
    const { usage, at, one } = setup();
    at(0, { remaining: 10 });
    usage.saveBalances([failure(T0 + HOUR)], "t");
    expect(one()).toMatchObject({
      status: "error",
      checkedAt: T0 + HOUR,
      remaining: 10,
      unit: "USD",
      observedAt: T0,
      detail: "The provider could not be reached",
    });
  });

  it("shows no amount for a provider that never answered", () => {
    const { usage, one } = setup();
    usage.saveBalances([failure(T0)], "t");
    expect(one()).toMatchObject({ remaining: null, unit: null, observedAt: null });
    expect(one()?.reconciliation).toBeNull();
  });

  it("drops a provider without a key and ignores an older check that finishes late", () => {
    const { usage } = setup();
    usage.saveBalances([reading(T0), reading(T0, { provider: "fish" })], "t");
    usage.saveBalances([reading(T0 + HOUR, { remaining: 5 })], "t");
    usage.saveBalances([reading(T0, { remaining: 99 })], "t");
    expect(usage.balances().map((b) => [b.provider, b.remaining])).toEqual([["fal", 5]]);
  });

  it("lets an older check that finishes last neither drop nor bring back a provider", () => {
    const { usage } = setup();
    const listed = () => usage.balances().map((b) => b.provider);
    usage.saveBalances([reading(T0 + 5), reading(T0 + 5, { provider: "fish" })], "t");
    usage.saveBalances([reading(T0)], "t", T0);
    expect(listed()).toEqual(["fal", "fish"]);
    // Every key removed: the empty check drops both, and a late one does not restore them.
    usage.saveBalances([], "t", T0 + HOUR);
    expect(listed()).toEqual([]);
    usage.saveBalances([reading(T0 + 10)], "t");
    expect(listed()).toEqual([]);
    usage.saveBalances([reading(T0 + 2 * HOUR)], "t");
    expect(listed()).toEqual(["fal"]);
  });

  it("keeps the last readings when the ledger is upgraded", () => {
    const sql = memorySql();
    for (const statement of MIGRATIONS[0] ?? []) sql.exec(statement);
    sql.exec("CREATE TABLE ledger_schema (id INTEGER PRIMARY KEY, version INTEGER)");
    sql.exec("INSERT INTO ledger_schema VALUES (1, 1)");
    sql.exec(
      "INSERT INTO balances VALUES ('fal', 'ok', ?, 'cash', 'USD', 4, NULL, NULL, NULL), ('fish', 'error', ?, NULL, NULL, NULL, NULL, NULL, 'x')",
      T0,
      T0,
    );
    migrate(sql);
    const balances = new UsageService(sql, () => T0).balances();
    expect(balances.map((b) => [b.provider, b.remaining, b.observedAt])).toEqual([
      ["fal", 4, T0],
      ["fish", null, null],
    ]);
  });

  it("leaves with the usage records and ages out with them", () => {
    const { usage, sql, at, clock } = setup();
    const snapshots = () => sql.exec("SELECT * FROM balance_snapshots").length;
    at(0);
    clock.advance(500 * DAY);
    usage.prune();
    expect(snapshots()).toBe(0);
    at(1);
    usage.deleteUsage("t");
    expect(snapshots()).toBe(0);
    expect(usage.balances()).toEqual([]);
  });
});

describe("balance reconciliation", () => {
  it("shows what the balance lost beyond the recorded spend, without touching the runs", () => {
    const { clock, usage, sql, at, one } = setup();
    at(0, { remaining: 10 });
    clock.set(T0 + 2 * HOUR);
    usage.importCli([run(T0 + 0.5 * HOUR), run(T0 + 1.5 * HOUR)], undefined, "t");
    const before = sql.exec("SELECT * FROM usage_events ORDER BY id");
    at(1, { remaining: 9 });
    at(2, { remaining: 7.75 });
    expect(one()?.reconciliation).toEqual({
      from: T0,
      to: T0 + 2 * HOUR,
      unit: "USD",
      spent: 2.25,
      recorded: 1,
      unattributed: 1.25,
      unknownRuns: 0,
      topUps: 0,
    });
    expect(sql.exec("SELECT * FROM usage_events ORDER BY id")).toEqual(before);
  });

  it("counts only this provider's runs, and names runs with an unknown cost", () => {
    const { usage, at, one } = setup();
    at(0, { remaining: 10 });
    usage.importCli(
      [
        run(T0 - HOUR),
        run(T0 + 0.5 * HOUR, { provider: "gemini", command: "gemini image" }),
        run(T0 + 0.5 * HOUR, { usage: undefined }),
      ],
      undefined,
      "t",
    );
    at(1, { remaining: 9 });
    expect(one()?.reconciliation).toMatchObject({
      spent: 1,
      recorded: 0,
      unattributed: 1,
      unknownRuns: 1,
    });
  });

  it("leaves out the time of a top-up together with its runs", () => {
    const { usage, at, one } = setup();
    at(0, { remaining: 10 });
    at(1, { remaining: 9 });
    usage.importCli([run(T0 + 1.5 * HOUR)], undefined, "t");
    at(2, { remaining: 50 });
    at(3, { remaining: 49 });
    expect(one()?.reconciliation).toMatchObject({ spent: 2, recorded: 0, topUps: 1 });
  });

  it("uses the running total when the provider reports one, so a top-up hides nothing", () => {
    const { at, one } = setup();
    at(0, { remaining: 10, used: 5, limit: 15 });
    at(1, { remaining: 58, used: 7, limit: 65 });
    expect(one()?.reconciliation).toMatchObject({ spent: 2, topUps: 0 });
  });

  it("never compares readings of two different keys", () => {
    const { at, one } = setup();
    at(0, { remaining: 500 });
    at(1, { remaining: 3, keySavedAt: 2 });
    expect(one()?.reconciliation).toBeNull();
    at(2, { remaining: 2, keySavedAt: 2 });
    expect(one()?.reconciliation).toMatchObject({ spent: 1, from: T0 + HOUR });
  });

  it("does not guess when the ledger records no such unit", () => {
    const { at, one } = setup();
    const tokens = { kind: "subscription_quota", unit: "tokens" } as const;
    at(0, { ...tokens, remaining: 100 });
    at(1, { ...tokens, remaining: 60 });
    expect(one()?.reconciliation).toMatchObject({ spent: 40, recorded: null, unattributed: null });
  });
});

describe("balance refresh by the ledger alarm", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function account(allowed = "octocat") {
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    const env = oauthEnv({ MULTIX_ALLOWED_USERS: allowed });
    const accounts = new AccountStore(
      env.ACCOUNTS_KV,
      importEncryptionKey(env.SECRETS_ENCRYPTION_KEY),
    );
    await accounts.upsertFromGithub({ githubId: 1, login: "octocat", emails: [] } as never);
    await accounts.updateSecrets("gh-1", { FAL_KEY: "fal-secret-value-0123456789" });
    const fetch = vi.fn(async () =>
      jsonResponse({ credits: { current_balance: 10, currency: "USD" } }),
    );
    vi.stubGlobal("fetch", fetch);
    const sql = memorySql();
    let alarm: number | null = null;
    const storage = {
      sql: { exec: (q: string, ...p: never[]) => ({ toArray: () => sql.exec(q, ...p) }) },
      transactionSync: <T>(fn: () => T) => sql.transaction(fn),
      getAlarm: async () => alarm,
      setAlarm: async (at: number) => {
        alarm = at;
      },
    };
    const ctx = {
      id: { name: "gh-1" },
      storage,
      blockConcurrencyWhile: <T>(fn: () => Promise<T>) => fn(),
    };
    const ledger = new AccountUsage(ctx as never, env as never);
    return { ledger, fetch, alarm: () => alarm, id: ctx.id as { name?: string } };
  }

  it("reads each provider at most once an hour while the account has runs, then daily", async () => {
    const { ledger, fetch, alarm } = await account();
    await ledger.importCli([run(T0 - 1000)], undefined, "t");
    expect(alarm()).toBe(T0 + HOUR);
    await ledger.alarm();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await ledger.balances()).toMatchObject([{ provider: "fal", remaining: 10 }]);
    expect(alarm()).toBe(T0 + HOUR);

    vi.setSystemTime(T0 + HOUR / 2);
    await ledger.alarm();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await ledger.balances()).toHaveLength(1);

    vi.setSystemTime(T0 + 2 * DAY);
    await ledger.alarm();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(alarm()).toBe(T0 + 3 * DAY);
  });

  it("still knows the account when the alarm runs without its name", async () => {
    const { ledger, fetch, id } = await account();
    await ledger.importCli([run(T0 - 1000)], undefined, "t");
    id.name = undefined;
    await ledger.alarm();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not fill the activity log and never stops the alarm when a provider fails", async () => {
    const { ledger, fetch, alarm } = await account();
    await ledger.alarm();
    fetch.mockRejectedValue(new TypeError("offline"));
    vi.setSystemTime(T0 + DAY);
    await ledger.alarm();
    expect(await ledger.balances()).toMatchObject([
      { status: "error", remaining: 10, observedAt: T0, checkedAt: T0 + DAY },
    ]);
    expect((await ledger.activities({ limit: 10 })).items).toEqual([]);
    expect(alarm()).toBe(T0 + 2 * DAY);
  });

  it("does not use the keys of an account that may no longer use the server", async () => {
    const { ledger, fetch } = await account("someone-else");
    await ledger.alarm();
    expect(fetch).not.toHaveBeenCalled();
  });
});
