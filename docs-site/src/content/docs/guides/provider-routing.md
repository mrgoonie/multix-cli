---
title: Provider routing
description: Compare the providers that can serve one exact media request, let an opt-in policy pick among the ones you approve, and allow a second provider only after a refusal that proves nothing was bought. CLI, MCP, REST API and dashboard.
---

Several providers serve the same model. Routing answers two questions for one
exact request: which of them can serve it, and which one your own rules would
pick. By default it only gives advice: comparing routes sends nothing and costs
nothing.

A route is always the same model version at the same tier. multix never swaps
the model, shortens the video, lowers the resolution, drops the sound or uses a
provider you did not approve.

## Portable models

| `--model` | Tasks | Providers | Settings |
|---|---|---|---|
| `seedance-2.5` | video, image-to-video | fal, Atlas Cloud | 4 to 30 s, 480p to 4k, sound on or off |
| `kling-v4.5-preview` | video, image-to-video | fal, Atlas Cloud | 3 to 45 s, 480p or 1080p; no provider has a sound switch |
| `kling-v3-pro`, `kling-v3-standard`, `kling-v3-4k` | video, image-to-video | fal, Atlas Cloud | 3 to 15 s, sound on or off |
| `tripo-h3.1` | 3d (from a prompt or one image) | fal, Atlas Cloud, WaveSpeedAI | standard texture and geometry |

Each route was checked against the provider's own input schema; `verified`
gives the page and the date. multix sends every setting explicitly, so two
providers never apply different defaults to one request. A setting that a model
does not offer is refused instead of dropped.

For `kling-v4.5-preview`, repeat `--reference-image <url>` for 1–9 ordered
public HTTPS URLs in `catalog route video` or `generate video --route`.
Over MCP or REST, use `task: "image-to-video"` and the `image_urls` array.
Only fal takes [these references](/commands/fal/#kling-45-preview). Do not
mix them with first or last frames. If fal is unavailable the route stops
to preserve the references. Route defaults remain 5 seconds, 1080p and 16:9.

## Compare routes

```bash
multix catalog route                                   # portable models and provider guarantees
multix catalog route video --model kling-v3-pro --duration 5 --generate-audio
multix catalog route 3d --model tripo-h3.1 --image https://example.com/chair.png \
  --route-providers fal,wavespeed,atlas --budget 0.50 --json
```

The result (`multix.route/v1`) lists:

- `candidates`: the price of this exact request with its source and date,
  whether that price is proven or an estimate, and what your own runs of that
  route showed: success rate, p50 and p95 time, cost per success, the sample
  size and the last run.
- `excluded`: every other route and the reason, such as a missing key, a local
  file where the provider needs a URL, a server limit, a region the provider
  does not state, or another tier.
- `order` and `selected`: what a routed run would use under your policy and
  your approved providers. Without an approved provider both are empty.

Evidence comes from your runs only: the CLI reads its local history, and a
server reads your account's ledger for the last 90 days. A route with fewer than
5 finished runs shows its numbers but is not ranked by them. Unknown stays
`null`. Nothing here rates output quality.

Over MCP and REST, `reviews: true` adds the team and public review average of a
route when at least 5 accounts rated it. It is shown and never used to rank.
[Third-party price quotes](/commands/catalog/#third-party-price-quotes) are not
used at all.

## Let a policy pick

Add `--route <policy>` to `multix generate` and name the providers you accept:

```bash
multix generate video "waves at dusk" --model kling-v3-pro --duration 5 \
  --route price --route-providers fal,atlas --max-cost 1 --dry-run --json
```

| Policy | Order |
|---|---|
| `priority` | The order of `--route-providers`. |
| `price` | The lowest price for this request. A price that is only an estimate is not ranked unless you pass `--cost-policy estimate`. |
| `latency` | The lowest p95 time of your own runs. |
| `reliability` | The highest success rate of your own runs. |

A route that the policy cannot rank is never picked, and the plan says why. If
no approved route qualifies, the command stops before any request.

- `MULTIX_ROUTE_PROVIDERS` sets the default provider list. It is read from your
  shell or `~/.multix/.env`, never from a project `.env`.
- `--dry-run` and `--estimate` show the plan in `routing` and send nothing.
- `--provider`, a `<provider>:<model>` or a [preset](/guides/model-presets/)
  always wins: the command then runs as without `--route`, and `routing` gives
  the reason.
- With `--max-cost`, a route needs a proven price. Atlas Cloud states its final
  price when the job is submitted, so its routes need `--cost-policy estimate`.

## Fallback

Fallback is off. It needs three opt-ins on each run: `--route-fallback`, a
`--max-cost`, and `MULTIX_ROUTE_FALLBACK=true` in your shell or `~/.multix/.env`.

```bash
MULTIX_ROUTE_FALLBACK=true multix generate 3d "a wooden chest" --model tripo-h3.1 \
  --route priority --route-providers wavespeed,fal --route-fallback --max-cost 0.60
```

The next route is tried only when the last attempt provably bought nothing:

| What happened | Next route |
|---|---|
| Nothing was submitted (a missing or invalid key, or only free reads such as a model list that did not answer) | yes |
| The provider refused the submit with a documented refusal status (quota, rate limit, model not found, rejected input) | yes |
| The prompt was refused for safety | no |
| Timeout, dropped connection, or HTTP 5xx on the submit | no: the job may exist |
| The job was accepted, then failed, or polling failed | no |
| The run was charged, or its charge is unknown | no |
| You cancelled, or a budget refused the run | no |

- `--max-cost` covers all attempts together. Whatever an attempt cost is
  subtracted before the next one may start.
- At most 2 attempts by default; `--route-attempts` allows up to 3. Each route
  is tried once.
- Every attempt has its own cost receipt and history entry. `routing.outcome`
  lists each attempt, its verdict, the committed cost and why the run stopped.
- When a run stops without a clear answer, check the provider's job page before
  you run it again.

`--route-fallback` cannot be combined with `--async`: only a finished attempt
proves what it cost.

## What the providers guarantee

The fallback rules rest on what each provider documents (checked 2026-12-23).
`multix catalog route --json` returns the same table with its sources.

| | fal | Atlas Cloud | WaveSpeedAI |
|---|---|---|---|
| Key that makes a repeated submit safe | none documented | none documented | none documented |
| Status | by request id | by prediction id | by prediction id; recent ones can be listed |
| Cancellation | queued requests are removed; one in progress may still complete | none documented | possible; the charge after it is not documented |
| Charge for failed work | HTTP 5xx is never charged; an HTTP 422 on the result may be | not charged, the reserved amount is released | refunded automatically |
| Submit statuses that mean nothing was accepted | 400, 401, 403, 404, 422, 429 | 400, 401, 402, 403, 404, 429, 451 | 400, 401, 403, 404, 429 |
| No clear answer to a submit | may be queued; fal retries queued requests itself | may have been accepted; a blind retry can bill twice | may have created and billed a task |

No provider documents an idempotency key, so multix never repeats a submit whose
outcome is unknown.

## On a server

| Where | Compare | Run |
|---|---|---|
| MCP | `multix_route` | `multix_route_run` |
| [REST](/guides/rest-api/) | `GET /api/v1/routes`, `POST /api/v1/routes/plan` | `POST /api/v1/routes/run` |
| Dashboard | **Provider routes** in `/dashboard` | |

```json
{
  "task": "video",
  "model": "kling-v3-pro",
  "prompt": "waves at dusk",
  "duration_s": 5,
  "audio": true,
  "policy": "price",
  "providers": ["fal", "atlas"],
  "max_cost_usd": 1
}
```

- Your saved keys and the operator's limits (video length, resolutions, allowed
  video models) decide which routes qualify. They apply to the exact model that
  would run.
- A routed run is an ordinary job: the same budgets, reservation, job limits,
  output storage and [usage record](/guides/usage-and-budgets/) as `multix_run`.
  All attempts share a `trace_id`; search for it in **Traces** to see them
  together.
- `MULTIX_MCP_UNCAPPED_SPEND` applies. With `budget` (the default) a run needs
  `max_cost_usd` and a proven price, so Atlas Cloud routes are shown but not
  started. With `deny` no route qualifies.
- An API key needs the `jobs` scope. The evidence of your past runs is included
  only when the key also has the `usage` scope.
- Fallback happens only while the call waits (`wait_seconds`). If the job is
  still running when the call returns, nothing starts another attempt later.
- A step of a [version 2 workflow](/guides/workflows/#let-a-step-choose-a-provider)
  may name a route. It picks only among the providers in the workflow you
  authorized, within its cost cap. Every other step runs exactly its command.

### Enable fallback on a server

Operators keep `MULTIX_ROUTE_FALLBACK` at `false` until they have tried it:

1. Compare routes and run a few requests without `fallback`. Check in **Usage &
   budgets** that the cost of each provider's runs is what its invoice shows.
2. Set `MULTIX_ROUTE_FALLBACK=true` on a staging or canary server that has the
   usage ledger, which fallback requires. Use an account with a small blocking
   budget.
3. Send a request with `fallback: true`, a low `max_cost_usd` and an invalid key
   for the first provider. `routing.attempts` must show one refused attempt with
   a $0 receipt and one on the second provider.
4. Compare the success rate, p95 time and cost per success of the routes, with
   their sample sizes, in the plan or in **Usage & budgets**, and check the
   provider invoices against the ledger. Then enable it in production.

To roll back, set the variable to `false` and restart or redeploy. Requests with
`fallback: true` are then refused before anything runs; every other request works
as before, and no stored data changes.
