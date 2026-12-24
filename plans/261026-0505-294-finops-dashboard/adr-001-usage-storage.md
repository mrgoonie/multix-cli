# ADR 001: Usage ledger in a per-account SQLite Durable Object

Status: accepted (2026-10-26)

## Context
The FinOps dashboard needs filtered, paginated, aggregated reads over usage
events, budgets and activities, plus atomic budget reservations across
concurrent jobs. ACCOUNTS_KV cannot list or aggregate reliably (eventually
consistent, no secondary indexes). The candidates were D1 and a SQLite-backed
Durable Object (DO).

## Decision
One `AccountUsage` DO per account (`MULTIX_USAGE.getByName(userId)`), SQLite
storage, same pattern as `AccountEvents` and `AccountJobQuota`.

## Reasons
- Isolation by construction: an account's data lives in its own database;
  no query can read another account's rows, so a missing `WHERE account_id`
  cannot leak.
- Atomic reservations: a DO runs one request at a time and synchronous SQL
  between awaits cannot interleave, so check-and-reserve is race free without
  distributed locks. D1 would need conditional writes per budget.
- Scale fits: write rate per account is bounded by the job caps (2 concurrent
  jobs by default). A heavy account produces well under 100k events a year;
  indexed GROUP BY over that is milliseconds (perf test in
  `usage-ledger.test.ts`), so rollups are computed on read from indexed
  `started_at` instead of a second, drift-prone rollup table.
- No new binding type or migration tool: declarative DO `exports` already
  used by this Worker.

## Consequences
- Cross-account reporting (operator view) would need fan-out; not a goal.
- Schema migrations run inside the DO on first use, forward-only and additive.
  The version is kept in a `ledger_schema` table, because Durable Object SQLite
  does not allow `PRAGMA user_version`. A rolled-back Worker ignores newer
  columns.
- Retention: events and activities older than 400 days are pruned by a daily
  alarm; export (CSV/JSON) and full deletion are available to the account.

## Update (2026-12-23)
- **Self-hosted server.** The same class runs on Node with one SQLite file per
  account under `<data>/accounts/`. A shared file would need an account filter
  on every query and would lose the isolation this ADR relies on.
- **Prices come from `src/budget`.** The first draft had its own rate card in
  the ledger. It is gone: the pre-flight estimate that already enforces
  `max_cost_usd` gives the expected and high price, whether the high price is
  proven, and its source and date. One price source means the hold, the quote
  and `multix catalog` cannot disagree.
- **One operation, one cost.** Runs carry the operation id of the CLI cost
  receipt (`multix.cost/v1`). When several runs share an id (submit, poll,
  download, webhook replay, an imported copy), one of them counts and the
  others are marked `counted_elsewhere`.
- **Holds follow certainty.** A job that never started releases its hold. A run
  that may have been charged keeps it until a cost arrives or someone enters
  the billed amount, so a hard limit errs towards refusing.
- **Job completions are a generic outbox.** Finished jobs reach the ledger
  through `COMPLETION_CONSUMERS` (`worker/src/jobs/job-completion.ts`), at least
  once. Each consumer has its own record and retry schedule, so a second one
  cannot delay the ledger.
- **What a blocking budget guarantees.** Concurrent jobs cannot reserve more
  than the limit. Actual spend stays under it only when every quote is proven;
  the dashboard and docs say so instead of promising a hard cap.
- **Rejected: hosted D1 rollups.** Reads over the indexed events are fast
  enough.
- **Catalogue usage counts stored runs with the CLI's code.** Each event keeps
  the run in the reduced form `src/catalog/usage-run.ts` defines, and both
  `multix catalog usage` and the server's usage view feed it to
  `aggregateUsage`. Rebuilding rows in SQL would have been a second set of
  counting rules. Amounts entered by hand stay out of it, because the CLI
  cannot know them.
- **Generation does not depend on the ledger unless a budget needs it.** The
  account's job-slot object, which every job already uses, keeps one flag:
  whether a blocking budget exists. The ledger raises it before such a budget
  is created and lowers it only after the last one is gone. When the ledger
  cannot answer, a job is refused if the flag is set or unreadable, and runs
  otherwise.
- **Provider balances.** `balance_snapshots` holds every successful reading and
  `balances` the state of the latest check, so a failure never replaces an
  amount. Neither is joined to `usage_events`: a balance is not spend. The
  comparison with recorded spend is computed on read. The housekeeping alarm
  reads balances with the account's saved keys, hourly while the account has
  runs and daily otherwise, and only for an account that may still sign in.
- **Imported runs are the caller's word.** A `usage:import` key may only add. A
  figure from an uploaded status read can raise the cost of an operation this
  server submitted, but it never lowers it, frees its hold or moves the cost to
  an uploaded run. The provider's answer to a job of this server, or an amount
  the owner enters, settles it.
