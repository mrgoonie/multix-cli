import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bootstrapTokenValid } from "../../src/accounts/local-auth.js";
import { CatalogReviews } from "../../src/reviews/catalog-reviews.js";
import { type ReviewBookStub, reviewBookRefusal } from "../../src/reviews/review-book.js";
import { AccountUsage, type AccountUsageStub } from "../../src/usage/account-usage.js";
import { DurableObjectHost, releaseTurnDuring } from "../durable-object-host.js";
import { type MultixDatabase, SCHEMA_VERSION, openDatabase } from "../sqlite-database.js";
import { SqliteKvNamespace, sweepExpired } from "../sqlite-kv-namespace.js";
import { ObjectSql } from "../sqlite-object-sql.js";
import { prepareBootstrap } from "../standalone-bootstrap.js";

const dirs: string[] = [];
const dbs: MultixDatabase[] = [];

function tempDb(): { path: string; db: MultixDatabase } {
  const dir = mkdtempSync(join(tmpdir(), "multix-server-test-"));
  dirs.push(dir);
  const path = join(dir, "data", "multix.sqlite");
  const db = openDatabase(path);
  dbs.push(db);
  return { path, db };
}

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("SqliteKvNamespace", () => {
  it("stores text, json and bytes, and survives reopening the file", async () => {
    const { path, db } = tempDb();
    const kv = new SqliteKvNamespace(db, "ACCOUNTS_KV");
    await kv.put("account:1", JSON.stringify({ id: "1" }));
    await kv.put("bytes", new Uint8Array([1, 2, 3]));
    expect(await kv.get("account:1", { type: "json" })).toEqual({ id: "1" });
    expect(await kv.get("account:1", "text")).toBe('{"id":"1"}');
    expect(new Uint8Array((await kv.get("bytes", "arrayBuffer")) as ArrayBuffer)).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    db.close();
    const reopened = openDatabase(path);
    dbs.push(reopened);
    expect(await new SqliteKvNamespace(reopened, "ACCOUNTS_KV").get("account:1", "json")).toEqual({
      id: "1",
    });
  });

  it("keeps namespaces apart", async () => {
    const { db } = tempDb();
    await new SqliteKvNamespace(db, "OAUTH_KV").put("k", "oauth");
    expect(await new SqliteKvNamespace(db, "ACCOUNTS_KV").get("k")).toBeNull();
  });

  it("expires entries by TTL and sweeps them", async () => {
    const { db } = tempDb();
    let now = 1_000_000;
    const kv = new SqliteKvNamespace(db, "OAUTH_KV", () => now);
    await kv.put("t", "v", { expirationTtl: 60, metadata: { a: 1 } });
    expect((await kv.getWithMetadata("t")).metadata).toEqual({ a: 1 });
    now += 60_000;
    expect(await kv.get("t")).toBeNull();
    expect((await kv.list()).keys).toEqual([]);
    expect(sweepExpired(db, now)).toBe(1);
  });

  it("rejects TTLs below the Workers KV minimum", async () => {
    const { db } = tempDb();
    await expect(
      new SqliteKvNamespace(db, "OAUTH_KV").put("t", "v", { expirationTtl: 30 }),
    ).rejects.toThrow(RangeError);
  });

  it("lists by prefix in key order with cursors", async () => {
    const { db } = tempDb();
    const kv = new SqliteKvNamespace(db, "OAUTH_KV");
    for (const k of ["grant:b", "grant:a", "grant:c", "token:a", "grant%x", "grant_y"])
      await kv.put(k, "1");
    const first = await kv.list({ prefix: "grant:", limit: 2 });
    expect(first.keys.map((k) => k.name)).toEqual(["grant:a", "grant:b"]);
    expect(first.list_complete).toBe(false);
    const second = await kv.list({ prefix: "grant:", limit: 2, cursor: first.cursor });
    expect(second.keys.map((k) => k.name)).toEqual(["grant:c"]);
    expect(second.list_complete).toBe(true);
    // LIKE wildcards in a prefix are literal.
    expect((await kv.list({ prefix: "grant%" })).keys.map((k) => k.name)).toEqual(["grant%x"]);
  });

  it("refuses a database written by a newer schema", () => {
    const { path, db } = tempDb();
    db.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    expect(() => openDatabase(path)).toThrow(/newer/);
  });
});

class Counter {
  constructor(
    readonly ctx: DurableObjectState,
    readonly env: unknown,
  ) {}
  async add(by: number): Promise<number> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const current = ((await this.ctx.storage.get<number>("n")) ?? 0) + by;
      await new Promise((r) => setTimeout(r, 1));
      await this.ctx.storage.put({ n: current });
      return current;
    });
  }
  async read(): Promise<{
    n: number | undefined;
    name: string | undefined;
    map: Map<string, unknown>;
  }> {
    return {
      n: await this.ctx.storage.get<number>("n"),
      name: this.ctx.id.name,
      map: await this.ctx.storage.list({ prefix: "" }),
    };
  }
  async schedule(at: number): Promise<void> {
    await this.ctx.storage.setAlarm(at);
  }
  async alarm(): Promise<void> {
    await this.ctx.storage.put({ fired: ((await this.ctx.storage.get<number>("fired")) ?? 0) + 1 });
  }
  /** Read-then-write with no blockConcurrencyWhile: atomic per turn, as with input gates. */
  async incr(): Promise<number> {
    const n = ((await this.ctx.storage.get<number>("plain")) ?? 0) + 1;
    await new Promise((r) => setTimeout(r, 1));
    await this.ctx.storage.put({ plain: n });
    return n;
  }
  /** A simulated outgoing request; the lock is given up while it is out. */
  async slowFetch(): Promise<number> {
    slow.started = true;
    await releaseTurnDuring(() => slow.response);
    return this.incr();
  }
  /** Parallel simulated requests in one turn take the lock back without deadlock. */
  async parallelFetches(): Promise<number> {
    await Promise.all(
      [3, 1, 2].map((ms) => releaseTurnDuring(() => new Promise((r) => setTimeout(r, ms)))),
    );
    return this.incr();
  }
  async fired(): Promise<number> {
    return (await this.ctx.storage.get<number>("fired")) ?? 0;
  }
}

const log = () => {};
const slow: { started: boolean; response: Promise<void> } = {
  started: false,
  response: Promise.resolve(),
};

describe("DurableObjectHost", () => {
  it("serializes blockConcurrencyWhile writes and persists across restarts", async () => {
    const { path, db } = tempDb();
    const host = new DurableObjectHost(db, () => ({}), log);
    const ns = host.namespace("COUNTER", Counter as never);
    const stub = ns.getByName("acct-1") as unknown as Counter;
    await Promise.all(Array.from({ length: 20 }, () => stub.add(1)));
    expect((await stub.read()).n).toBe(20);
    expect((await stub.read()).name).toBe("acct-1");
    await expect((ns.getByName("acct-2") as unknown as Counter).read()).resolves.toMatchObject({
      n: undefined,
    });
    await host.stop(100);
    db.close();
    const reopened = openDatabase(path);
    dbs.push(reopened);
    const again = new DurableObjectHost(reopened, () => ({}), log)
      .namespace("COUNTER", Counter as never)
      .getByName("acct-1") as unknown as Counter;
    expect((await again.read()).n).toBe(20);
  });

  it("keeps each account's usage ledger in its own database file across restarts", async () => {
    const { path, db } = tempDb();
    const sqlDir = join(path, "..", "accounts");
    const ledger = (database: MultixDatabase) => {
      const host = new DurableObjectHost(database, () => ({}), log, Date.now, sqlDir);
      const ns = host.namespace("MULTIX_USAGE", AccountUsage as never);
      return { host, of: (id: string) => ns.getByName(id) as unknown as AccountUsageStub };
    };
    const job = (jobId: string) => ({
      jobId,
      source: "rest" as const,
      command: "gemini image",
      provider: "gemini",
      price: { free: false, expectedUsd: 0.6, holdUsd: 0.6, upperBound: "estimated" as const },
      startedAt: Date.now(),
    });
    const first = ledger(db);
    const created = await first
      .of("alice")
      .createBudget(
        { name: "cap", scope: "account", period: "day", limitUsd: 1, mode: "block" },
        "test",
      );
    expect(created.ok).toBe(true);
    // Two jobs of $0.60 against a $1 cap at the same time: exactly one may start.
    const results = await Promise.all([
      first.of("alice").begin(job("job-1")),
      first.of("alice").begin(job("job-2")),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await first.of("bob").budgets()).toEqual([]);
    await first.host.stop(100);
    db.close();
    const files = readdirSync(join(sqlDir, "MULTIX_USAGE")).filter((f) => f.endsWith(".sqlite"));
    expect(files).toHaveLength(2);
    expect(files.join(" ")).not.toMatch(/alice|bob/);

    const reopened = openDatabase(path);
    dbs.push(reopened);
    const second = ledger(reopened);
    const range = { from: 0, to: Date.now() + 1 };
    expect((await second.of("alice").summary(range)).kpis).toMatchObject({ jobs: 2, rejected: 1 });
    expect((await second.of("alice").begin(job("job-3"))).ok).toBe(false);
    expect((await second.of("bob").summary(range)).kpis.jobs).toBe(0);
    await second.host.stop(100);
  });

  it("fails the calls of an object that cannot start, not getByName", async () => {
    class Broken {
      constructor() {
        throw new Error("database is corrupt");
      }
    }
    const { db } = tempDb();
    const stub = new DurableObjectHost(db, () => ({}), log)
      .namespace("BROKEN", Broken as never)
      .getByName("acct-1") as unknown as { read(): Promise<unknown> };
    await expect(stub.read()).rejects.toThrow("database is corrupt");
  });

  it("starts, and serves every other account, when one account's file is damaged", async () => {
    const { path, db } = tempDb();
    const sqlDir = join(path, "..", "accounts");
    const open = (database: MultixDatabase) => {
      const host = new DurableObjectHost(database, () => ({}), log, Date.now, sqlDir);
      const ns = host.namespace("MULTIX_USAGE", AccountUsage as never);
      return { host, of: (id: string) => ns.getByName(id) as unknown as AccountUsageStub };
    };
    const range = { from: 0, to: Date.now() + 1 };
    const first = open(db);
    await first.of("alice").importCli([], undefined, "test"); // stores the daily alarm
    await first.host.stop(100);
    const dir = join(sqlDir, "MULTIX_USAGE");
    for (const f of readdirSync(dir)) writeFileSync(join(dir, f), "not a database".repeat(100));

    const second = open(db);
    expect(second.host.resumeAlarms()).toBe(0);
    await expect(second.of("alice").summary(range)).rejects.toThrow(/not a database/);
    expect((await second.of("bob").summary(range)).kpis.jobs).toBe(0);
    await second.host.stop(100);
  });

  it("undoes every write of a failed SQL transaction, nested ones included", () => {
    const sql = new ObjectSql(undefined, "X", "a");
    sql.exec("CREATE TABLE t (n INTEGER)");
    expect(() =>
      sql.transaction(() => {
        sql.exec("INSERT INTO t VALUES (1)");
        sql.transaction(() => sql.exec("INSERT INTO t VALUES (2)"));
        throw new Error("stop");
      }),
    ).toThrow("stop");
    expect(sql.exec("SELECT count(*) AS n FROM t").toArray()).toEqual([{ n: 0 }]);
    sql.close();
  });

  it("keeps team and public reviews in MULTIX_REVIEWS across restarts", async () => {
    const { path, db } = tempDb();
    const host = new DurableObjectHost(db, () => ({}), log);
    const book = host
      .namespace("MULTIX_REVIEWS", CatalogReviews as never)
      .getByName("catalog:shared") as unknown as ReviewBookStub;
    const fields = { offering: "fal:a/b", scope: "team" as const, score: 4, job_id: "j1" };
    const saved = await book.saveReview("local-a", fields);
    const refused = await book
      .saveReview("local-a", { ...fields, use_case: "ads" })
      .catch((e: unknown) => e);
    expect(reviewBookRefusal(refused)).toBe("conflict");
    expect(await book.deleteReview("local-b", saved.id, false)).toBe(false);
    await host.stop(100);
    db.close();
    const reopened = openDatabase(path);
    dbs.push(reopened);
    const again = new DurableObjectHost(reopened, () => ({}), log)
      .namespace("MULTIX_REVIEWS", CatalogReviews as never)
      .getByName("catalog:shared") as unknown as ReviewBookStub;
    expect((await again.reviews()).map((r) => r.id)).toEqual([saved.id]);
  });

  it("runs each call as one turn, so read-then-write is not lost", async () => {
    const { db } = tempDb();
    const host = new DurableObjectHost(db, () => ({}), log);
    const stub = host.namespace("COUNTER", Counter as never).getByName("a") as unknown as Counter;
    const results = await Promise.all(Array.from({ length: 10 }, () => stub.incr()));
    expect(results.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await host.stop(100);
  });

  it("lets other calls run while a turn awaits an outgoing request", async () => {
    const { db } = tempDb();
    const host = new DurableObjectHost(db, () => ({}), log);
    const stub = host.namespace("COUNTER", Counter as never).getByName("a") as unknown as Counter;
    let respond!: () => void;
    slow.started = false;
    slow.response = new Promise<void>((r) => {
      respond = r;
    });
    const pending = stub.slowFetch();
    await expect.poll(() => slow.started).toBe(true);
    await expect(stub.incr()).resolves.toBe(1);
    respond();
    await expect(pending).resolves.toBe(2);
    await expect(stub.incr()).resolves.toBe(3);
    const parallel = await Promise.all([
      stub.parallelFetches(),
      stub.incr(),
      stub.parallelFetches(),
    ]);
    expect(parallel.sort((a, b) => a - b)).toEqual([4, 5, 6]);
    await host.stop(100);
  });

  it("does not expose alarm, private or missing members through the stub", () => {
    const { db } = tempDb();
    const stub = new DurableObjectHost(db, () => ({}), log)
      .namespace("COUNTER", Counter as never)
      .getByName("a") as unknown as Record<string, unknown>;
    expect(stub.alarm).toBeUndefined();
    expect(stub.nope).toBeUndefined();
    expect(stub.then).toBeUndefined();
  });

  it("fires an alarm that came due while the process was down", async () => {
    const { db } = tempDb();
    const host = new DurableObjectHost(db, () => ({}), log);
    const stub = host.namespace("COUNTER", Counter as never).getByName("a") as unknown as Counter;
    await stub.schedule(Date.now() + 60_000);
    await host.stop(10);
    db.db.prepare("UPDATE do_alarm SET scheduled_at = ?").run(Date.now() - 1);
    const host2 = new DurableObjectHost(db, () => ({}), log);
    const ns2 = host2.namespace("COUNTER", Counter as never);
    expect(host2.resumeAlarms()).toBe(1);
    const stub2 = ns2.getByName("a") as unknown as Counter;
    await expect.poll(() => stub2.fired(), { timeout: 2000 }).toBe(1);
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM do_alarm").get()).toEqual({ n: 0 });
    await host2.stop(100);
  });
});

describe("prepareBootstrap", () => {
  it("revokes a generated token once MULTIX_BOOTSTRAP_TOKEN is set", async () => {
    const { db } = tempDb();
    const kv = new SqliteKvNamespace(db, "ACCOUNTS_KV") as unknown as KVNamespace;
    const lines: string[] = [];
    const base = {
      ACCOUNTS_KV: kv,
      MULTIX_LOCAL_AUTH: "true",
      MULTIX_PUBLIC_URL: "https://m.example",
    };
    expect(await prepareBootstrap(base as never, (l) => lines.push(l))).toBe("generated");
    const generated = /token[^:]*: (\S+)$/.exec(lines.find((l) => l.includes("token")) ?? "")?.[1];
    expect(generated).toBeTruthy();
    expect(await bootstrapTokenValid({}, kv, generated as string)).toBe(true);
    const configured = "c".repeat(40);
    const withEnv = { ...base, MULTIX_BOOTSTRAP_TOKEN: configured };
    expect(await prepareBootstrap(withEnv as never, () => {})).toBe("env_token");
    expect(await bootstrapTokenValid(withEnv, kv, generated as string)).toBe(false);
    expect(await bootstrapTokenValid(withEnv, kv, configured)).toBe(true);
  });
});
