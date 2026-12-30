/** D1 holds the hosted copies. Every request starts with an account-local selection. */

import type { LibraryIndex } from "./library-index.js";

export type QaKey = { asset_id: string; version: number; run_key: string };
type Pending = QaKey & { ticket: number; created_at: number | null; run_json: string | null };

const BATCH = 16;
const RETRY_MS = 60_000;
const MATCH = `q.asset_id = f.value ->> 'asset_id' AND q.version = f.value ->> 'version'
  AND q.run_key = f.value ->> 'run_key'`;

export class QaDelivery {
  private writer = Promise.resolve();

  constructor(
    private readonly index: LibraryIndex,
    private readonly db: D1Database,
    private readonly account: string,
  ) {}

  nextDue(): number | null {
    return (
      this.index.sql.exec<{ due: number | null }>("SELECT min(due_at) AS due FROM qa_pending")[0]
        ?.due ?? null
    );
  }

  /** Serialise per account. Re-select inside the queue so a purge supersedes a pending save. */
  private send(select: string, param: string | number): Promise<void> {
    const task = this.writer.then(async () => {
      const { sql, now } = this.index;
      const rows = sql.exec<Pending>(
        `SELECT p.*, r.created_at, r.run_json FROM qa_pending p
         LEFT JOIN asset_qa_runs r USING (asset_id, version, run_key) ${select}`,
        param,
      );
      if (!rows.length) return;
      const tickets = JSON.stringify(rows.map((row) => row.ticket));
      try {
        const statements = rows.map((row) => {
          const key = [this.account, row.asset_id, row.version, row.run_key];
          if (row.run_json === null) {
            return this.db
              .prepare(
                "DELETE FROM video_qa_runs WHERE account_id = ? AND asset_id = ? AND version = ? AND run_key = ?",
              )
              .bind(...key);
          }
          return this.db
            .prepare(
              `INSERT OR REPLACE INTO video_qa_runs
             (account_id, asset_id, version, run_key, created_at, run_json) VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .bind(...key, row.created_at, row.run_json);
        });
        await this.db.batch(statements);
        // A change during the await got a different ticket, so it will still be delivered.
        sql.exec(
          "DELETE FROM qa_pending WHERE ticket IN (SELECT value FROM json_each(?))",
          tickets,
        );
      } catch {
        sql.exec(
          "UPDATE qa_pending SET due_at = ? WHERE ticket IN (SELECT value FROM json_each(?))",
          now() + RETRY_MS,
          tickets,
        );
        throw new Error("Could not store video QA");
      }
    });
    this.writer = task.catch(() => {});
    return task;
  }

  async drain(): Promise<void> {
    try {
      await this.send(
        `WHERE p.due_at <= ? ORDER BY p.due_at, p.ticket LIMIT ${BATCH}`,
        this.index.now(),
      );
    } catch {
      // A new retry is due later. Let the account's other alarms run.
    }
  }

  async finishPurge(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.send(
      `WHERE p.asset_id IN (SELECT value FROM json_each(?))
       AND NOT EXISTS (SELECT 1 FROM assets WHERE id = p.asset_id)`,
      JSON.stringify(ids),
    );
  }

  deliver(keys: QaKey[]): Promise<void> {
    return this.send(
      `WHERE (p.asset_id, p.version, p.run_key) IN
       (SELECT value ->> 'asset_id', value ->> 'version', value ->> 'run_key' FROM json_each(?))`,
      JSON.stringify(keys),
    );
  }

  async read(keys: QaKey[]): Promise<Map<number, string>> {
    await this.deliver(keys);
    const { results } = await this.db
      .prepare(
        `SELECT f.key AS position, q.run_json FROM json_each(?) f CROSS JOIN video_qa_runs q
       WHERE q.account_id = ? AND ${MATCH}`,
      )
      .bind(JSON.stringify(keys), this.account)
      .all<{ position: number; run_json: string }>();
    return new Map(results.map((r) => [r.position, r.run_json]));
  }
}
