---
title: Usage, costs and budgets
description: See what your multix server account runs and spends, set budgets that warn or block new jobs, inspect one run, sync CLI history and export or delete the records, from the dashboard, the REST API or MCP.
---

A multix server ([hosted](/guides/mcp-server/) or
[self-hosted](/guides/self-hosted-server/)) records every job that `multix_run`
and `POST /api/v1/jobs` start for your account. The record holds the command,
provider, model, time, result, tokens, credits and cost. It never holds
prompts, command arguments, output content, keys or output links.

Open it from **Usage & budgets** in `/dashboard`. The pages, the
[REST API](#rest-api) and the [`multix_usage`](#mcp) tool read the same ledger,
so their figures match.

| Tab | Shows |
|---|---|
| Overview | The last 30 days: known cost, unknown and uncertain runs, success rate, duration, top models and providers, budgets, provider balances and whether results are arriving. |
| Usage & costs | The same figures for any period and time zone, filtered by provider, model, task, scene, command, source, status, client or project, with breakdowns, the list of runs and CSV or JSON export. |
| Budgets | Spending limits, and the switch for debug logs. |
| Traces | One run in detail: queue, input, command and upload times, when it submitted to, polled and downloaded from the provider, the quote before the run, the cost and where it came from. |
| Activities | Jobs that started and finished, files they stored, sign-ins, connected clients, key, storage and budget changes, imports, exports and deletions. |

## How costs are counted

- **Reported or billed** cost comes from the provider, or is an amount you
  entered from an invoice. **Estimated** cost comes from the list prices
  multix keeps, with their source and date.
- **Unknown is not zero.** A run that may have cost money but has no price is
  listed as a run of unknown cost. It is `null` in the API and left out of the
  totals, so the known cost is a lower bound while that number is above zero.
- A run is **uncertain** when it reached the provider and then failed or
  stopped, so nobody knows yet whether it was charged.
- One provider operation counts once. Submitting a job, polling its status and
  downloading its result are separate runs of one operation, and only one of
  them carries the cost.
- Provider credits are shown per provider and never added across providers.
- The breakdowns show the cost per output of each task and scene. A scene is
  known only for a `multix scene render` run that worked on one scene
  (`--scene <id>`). Other commands do not say which scene they work for: use a
  [project](#projects-and-clients) per scene to follow their cost.

To record a refund, a correction or the amount on an invoice, open the run in
**Traces** and use **Adjustments**. The original record stays. A billed amount
on a status poll or a download is the amount of the whole operation, so it
replaces the cost of its other runs.

The provider steps in a timeline come from the command itself. They are missing
for runs of an older multix version and for a job that was stopped before it
could write its record. A command that streams its result has no separate
download step.

## Budgets

A budget covers the whole account, or one project, provider, model, client or
task, over a day, a week, a month (UTC) or dates you choose. An account can
hold 50.

- **Alert only** records in Activities when the budget passes 50, 80 and 100
  percent, or the percentages you set.
- **Block** also refuses a new job that would take the budget over its limit.
  The refusal is `402` `budget_exceeded` over REST and an error result over
  MCP, and nothing is started.

Before a job starts, multix holds the high end of its price estimate. The check
and the hold are one step, so two jobs started together cannot both take the
last of a budget. When the job ends, the hold is replaced by its cost. A job
that never started gives its hold back. When it is unclear whether a job was
charged, the hold stays until you enter the billed amount.

What a blocking budget cannot do:

- It cannot stop spending outside this server, such as CLI runs on your
  machine or direct use of a provider. Synced CLI runs count, but only after
  the sync.
- An estimate is not always a ceiling. When a provider charges more than the
  estimate, the limit can be passed by the difference. The trace of a run says
  whether its quote was a proven ceiling.
- A job without a known price is refused by default, also when you turn an
  alert budget into a blocking one. Set an amount to hold per unpriced job, or
  choose to allow such jobs.
- A model budget only covers jobs that name the model.

While the ledger cannot be reached, an account with a blocking budget gets `503`
for new jobs, because the budget cannot be checked. Without a blocking budget,
jobs still run and are recorded when they end, without their project and client.

The forecast assumes that spending continues at the same rate to the end of the
period. It is not a bill.

A budget stops or warns about new jobs. To be told when spending, storage or runs of
unknown cost pass a number without stopping anything, set a
[library alert](/guides/media-library/#get-told-about-a-limit). The library also shows
[what each file cost](/guides/media-library/#what-your-files-cost).

[AI descriptions](/guides/media-library/#let-ai-describe-your-files) of library files are
recorded as runs of `library-ai describe`, and
[search by meaning](/guides/media-library/#search-by-meaning) as `library-ai embed` (preparing files) and
`library-ai search`. They count towards your budgets and share a monthly limit of their own.

## Projects and clients

Pass `project` to `multix_run` or `POST /jobs` (1 to 64 letters, digits, `.`,
`_` or `-`) to group runs, for example per customer or website. The client is
the connected MCP client or the API key that started the job.

## Add runs from the CLI

Runs on your own machine are not sent anywhere unless you ask:

```bash
export MULTIX_API_KEY=mxk_…              # a key with the usage:import scope
multix history sync --dry-run            # counts and one sample entry; sends nothing
multix history sync --since 7d --project website
```

The command sends time, duration, command, provider, model, status, scene id,
output sizes, provider job ids, usage and cost from the local
[run ledger](/reference/for-ai-agents/). It does not send arguments, prompts,
paths or error text. Each run is keyed by its history id, so you can repeat the
command safely. A run that starts or ends more than an hour in the future, or
claims more than $10,000 or a billion credits, is rejected. A synced run can raise the cost of a job this server ran, but never
lowers it or frees the amount a budget holds for it. For your own server, pass `--url <origin>` or set
`MULTIX_REMOTE_URL`. Both variables are read from the shell or
`~/.multix/.env`, never from a project `.env`.

To compare offerings across your machine and the server without sending
any run, use [`multix catalog usage --remote`](/commands/catalog/#runs-on-a-server).

## Provider balances

The Overview shows what is left at each provider that lets multix read it with
your saved key:

| Provider | Unit |
| --- | --- |
| fal, Fish Audio, OpenRouter, WaveSpeed | USD |
| HeyGen | USD or credits, by plan |
| Runway, Sume, TopView (Legacy key) | credits |
| ElevenLabs | characters left in the billing period |
| VieNeu | tokens the key can still spend |

A fal key needs the `billing:usage:read` permission, and an OpenRouter key of an
organization must be a management key or belong to an admin. A refused key is
shown as refused. Other providers are shown as not offered.

multix reads each balance at most once an hour while your account has runs, once
a day otherwise, and at once when you press **Refresh balances**. These requests
only read and cost nothing. When a check fails, the last amount stays with the
time it was read ("As of"); a balance multix never read is empty, not 0.

**Unattributed** compares two numbers over the last 30 days: how far the balance
went down, and the spend multix recorded for that provider in the same time. A
difference usually means the same key was used somewhere else, runs with an
unknown cost, or an estimate that differs from the real charge. ElevenLabs can
count more or fewer characters than the text has, by model. Hours in which a
balance went up (a top-up or a new period) are left out, and readings made with
different keys are never compared. The comparison never changes a run.

## Debug logs

To look into failed remote jobs, turn on debug logs under **Budgets**. multix
then keeps the end of each remote job's error output, with keys and URLs
removed. Each log is deleted after 7 days, the switch turns itself off after 7
days, and each view of a log is recorded in Activities. Turning it off deletes
the logs.

## Keep, export and delete

- Runs and activities are kept for 400 days.
- **Export CSV** and **Export JSON** write up to 10,000 runs of the current
  filter.
- **Delete usage records** on the Usage & costs tab removes all runs, adjustments,
  holds, debug logs and balance history. Budgets and the activity log stay. A budget
  then starts from zero.
- Each activity carries a hash of the one before it. **Verify chain** reports a
  changed or removed entry. It does not protect against someone who can rewrite
  the whole database.

Every account has its own database. No request can read another account's runs.

## REST API

These routes need a usage scope. You can [add the required scope](/guides/rest-api/#scopes)
to your existing API key in the Dashboard.

| Scope | Allows |
|---|---|
| `usage` | Read usage, budgets, activities and balances, and export. |
| `usage:import` | Only `POST /usage/import`, which `multix history sync` uses. It adds runs and cannot lower the cost of a job this server recorded. |
| `usage:manage` | Change budgets, add adjustments, refresh balances and delete usage data. |

Do not give `usage:manage` to an agent whose spending a budget limits: with it,
the key can raise the limit.

```bash
curl -s -H "Authorization: Bearer $MULTIX_API_KEY" \
  "https://multix.zuey.me/api/v1/usage/summary?from=2026-12-01&provider=gemini"

curl -s -X POST -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Monthly cap","scope":"account","period":"month","limitUsd":50,"mode":"block","unknownPrice":"block"}' \
  "https://multix.zuey.me/api/v1/budgets"
```

The routes are in the [REST API table](/guides/rest-api/#endpoints), and their
schemas in [`/api/docs`](https://multix.zuey.me/api/docs).

## MCP

`multix_usage` returns run counts, success rate, known cost, runs of unknown
cost, durations, top models and providers, and each budget with its forecast.
It takes `from`, `to`, `provider` and `project`, and only reads.
