/**
 * The SQL API of a SQLite-backed Durable Object (`ctx.storage.sql`,
 * `transactionSync`) on node:sqlite, as far as the Worker's classes use it.
 * Each object has its own database file, `<dir>/<binding>/<sha256(name)>.sqlite`,
 * so a query can never reach another account's rows; the file is created on
 * first use. Without a directory the database lives in memory.
 */

import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

type Bind = string | number | null | Uint8Array;

export class ObjectSql {
  private db: DatabaseSync | undefined;
  private readonly statements = new Map<string, StatementSync>();
  private readonly file: string | undefined;
  private depth = 0;

  constructor(dir: string | undefined, binding: string, name: string) {
    this.file =
      dir === undefined
        ? undefined
        : join(dir, binding, `${createHash("sha256").update(name).digest("hex")}.sqlite`);
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    if (this.file) mkdirSync(join(this.file, ".."), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.file ?? ":memory:");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA busy_timeout = 5000");
    this.db = db;
    return db;
  }

  /** Run one statement at once; the rows are read by `toArray()`. */
  exec(query: string, ...params: Bind[]): { toArray(): Record<string, unknown>[] } {
    const db = this.open();
    let statement = this.statements.get(query);
    if (!statement) {
      statement = db.prepare(query);
      // Queries are built from a fixed set of shapes; the bound only guards against surprises.
      if (this.statements.size >= 200) this.statements.clear();
      this.statements.set(query, statement);
    }
    const rows = statement.all(...params) as Record<string, unknown>[];
    // node:sqlite rows have no prototype; callers get plain objects, as on Cloudflare.
    return { toArray: () => rows.map((row) => ({ ...row })) };
  }

  /** Commit every write of `fn`, or none; nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    this.depth++;
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      this.depth--;
    }
  }

  /** Delete the database (`storage.deleteAll()`). */
  drop(): void {
    this.close();
    if (this.file)
      for (const s of ["", "-wal", "-shm"]) rmSync(`${this.file}${s}`, { force: true });
  }

  close(): void {
    this.statements.clear();
    if (this.db?.isOpen) this.db.close();
    this.db = undefined;
  }
}
