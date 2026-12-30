---
title: REST API and account API keys
description: Use the multix MCP server's REST API from scripts and CI with an account API key to manage provider keys and output storage, read the CLI catalog, run, poll and cancel CLI jobs, receive signed webhooks when jobs end, and author and share skills.
---

The [remote MCP server](/guides/mcp-server/) also serves a JSON REST API at
`/api/v1` for scripts and CI that do not speak MCP. It works on the same
account as the dashboard and `/mcp`: the same provider keys, the same output
bucket, and the same CLI runner as `multix_run`, with the same input checks,
job caps and output scrubbing.

- Base URL of the hosted instance: `https://multix.zuey.me/api/v1` (invited
  GitHub accounts only). On your own deploy it is `<origin>/api/v1`.
- Interactive reference: [`/api/docs`](https://multix.zuey.me/api/docs),
  rendered from the public OpenAPI 3.1 document at
  [`/api/v1/openapi.json`](https://multix.zuey.me/api/v1/openapi.json). The
  OpenAPI document is the authority for request and response schemas; this
  page explains how to use them.

## Create an API key

1. Sign in at `/dashboard`.
2. In the **API keys** card, enter a name (for example `laptop` or `CI`, 1–64
   printable characters), choose its [scopes](#scopes) and choose
   **Create API key**.
3. Copy the key (`mxk_…`) right away. It is shown **once**; only its SHA-256
   hash is stored, so a lost key cannot be recovered. Revoke it and create
   another.

An account can hold at most **10** keys. The card lists each key's name, its
first characters, its scopes and when it was created; **Revoke** deletes it. A revoked key
can keep working for up to about a minute in other Cloudflare locations,
because the key store (KV) is eventually consistent.

A key with all scopes can see which provider keys are set, change provider
keys and output storage, run jobs that spend your provider credits, and revoke
API keys. Treat it like a password. Keep it in a secret store or an environment
variable and out of source code.

## Scopes

To change an existing key's scopes, sign in to `/dashboard` as the account owner.
Under **API keys**, find the key by name and prefix and choose **Edit scopes**.
Check or uncheck scopes, leave at least one selected and choose **Save scopes**.
If the dashboard reports that the scopes changed, reload the page and review
the current selection before trying again. Avoid editing the same key in two
tabs at once. Concurrent saves can overwrite each other while KV synchronizes.

Only a signed-in dashboard session can create keys or edit their scopes.
Neither REST nor MCP can do this.

The key value stays the same, so scripts and CI can keep using it. The change
applies to **everyone who has the key**. Other Cloudflare locations may still
apply the previous scopes for about a minute. To check the scopes in effect,
call `GET /me` with the same key and read `api_key_scopes`.

If the key lacks a required scope, the API returns `403` with the code
`insufficient_scope`. The `WWW-Authenticate` header names the missing scope. Each operation in the
[OpenAPI document](https://multix.zuey.me/api/v1/openapi.json) lists its
scope under `security`.

| Scope | Allows |
|---|---|
| `account` | `/provider-keys`, `/storage` and `/api-keys`. |
| `jobs` | `/catalog`, `/model-catalog`, `/model-discovery`, `/model-reviews`, `/model-notes`, `/model-presets`, `/routes`, `/jobs` and `/events` (spends provider credits). |
| `skills` | `/skills` and `/skill-shares`. |
| `workflows` | `/workflows`, `/workflow-runs`, listing and withdrawing `/workflow-authorizations`. |
| `workflows:authorize` | `POST /workflow-authorizations`: let a skill workflow spend through your provider keys. |
| `usage` | Reading `/usage` (with provider balances), `/budgets` and `/activities`, and exports. |
| `usage:import` | Only `POST /usage/import` (used by `multix history sync`). |
| `usage:manage` | Every other change under `/usage` and `/budgets`: budgets, adjustments, balance refresh and deletion. |
| `library:read` | Reading `/library`: listing files, and links to open them. With `jobs` or `workflows`: using library files in runs. |
| `library:write` | Changes under `/library`: uploading, labelling and sorting files, scanning for older ones, and [backups](/guides/library-backups/) and restores. |
| `library:share` | Making and revoking [public links](/guides/media-library/#share-files-with-a-public-link), which let anyone open files. `library:write` does not include it. |
| `library:purge` | Only `POST /library/purge`: previewing and doing the [permanent deletion](/guides/media-library/#delete-files-for-good) of files in the trash. `library:write` does not include it. |
| `library:ai` | Sending library content to your AI provider to [describe files](/guides/media-library/#let-ai-describe-your-files) or [search by meaning](/guides/media-library/#search-by-meaning), and taking that back. Changing its settings also needs `usage:manage`. No other scope includes it. |

`GET /me` needs no scope, and a key may always revoke itself with
`DELETE /api-keys/{id}`.

`workflows:authorize` is never ticked by default. Give it only to a key you use
yourself, not to a key handed to an agent or CI: with it, a key that can also
publish skills could approve a workflow it wrote. Keys created before scopes
existed keep `account`, `jobs`, `skills` and `workflows` until you edit them.

The [usage scopes](/guides/usage-and-budgets/#rest-api) are not ticked by default
either. Do not give `usage:manage` to an agent whose spending a budget limits.

The [media library](/guides/media-library/) scopes are also opt-in.

## Authenticate

Send the key as a bearer token on every request except `openapi.json`:

```bash
export MULTIX_API_KEY="mxk_your-key-here"   # better: load it from your secret store
curl -s https://multix.zuey.me/api/v1/me \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Every request checks the key, then the per-account rate limit, then the
sign-in allowlist (`MULTIX_ALLOWED_USERS`, so removing an account from it also
blocks its API keys). Request bodies are JSON
(`Content-Type: application/json`, at most 64 KiB; about 11 MiB for
`PUT /skills/{skill}/draft`).

## Endpoints

All paths are relative to `/api/v1`.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/openapi.json` | OpenAPI 3.1 document. Public, no key needed. |
| `POST` | `/bootstrap/claim` | Self-hosted servers only: claim the server's owner once with `Authorization: Bearer <MULTIX_BOOTSTRAP_TOKEN>` instead of an API key; returns the owner's `account_id` and, while the owner has no password, a one-time `set_password_url`. `404` unless enabled. See [Claim the owner from a server](/guides/self-hosted-server/#claim-the-owner-from-a-server). |
| `GET` | `/me` | The calling account (`id`, `login`, `name`) and the key's `api_key_id` and `api_key_scopes`. |
| `GET` | `/provider-keys` | Every provider key name with `set` and `updated_at`. Values are never returned. |
| `PATCH` | `/provider-keys` | Set and remove several keys at once: `{ "keys": { "NAME": "value" \| null } }`. The whole body is validated before anything is written. |
| `PUT` | `/provider-keys/{name}` | Set one key: `{ "value": "…" }`. |
| `DELETE` | `/provider-keys/{name}` | Remove one key. |
| `GET` | `/storage` | Output storage settings without credentials, or `{ "configured": false }`. |
| `PUT` | `/storage` | Check access to the bucket, then save the storage settings. |
| `DELETE` | `/storage` | Remove the storage settings. |
| `GET` | `/catalog[?group=&task=&model=]` | CLI commands the server can run; same payload and filters as `multix_catalog`. |
| `GET` | `/model-catalog[?view=&task=&provider=&family=&q=&offering=&priced=&ready=&resolution=&duration_s=&audio=&aspect_ratio=&images=&sort=]` | Offerings, prices per configuration and comparisons; same payload as `multix_model_catalog`. `view` defaults to `models`; `models` and `show` add OpenRouter's price where an offering's own price is unknown (`openrouter_fallback`, `price_fallback`; see [OpenRouter price fallback](/commands/catalog/#openrouter-price-fallback)). See [Catalogue](/commands/catalog/). `view=quotes` and `view=quote_changes` (`&kind=&feed_model=&mode=&quality=&since=&limit=&offset=`) read [third-party prices](/commands/catalog/#third-party-price-quotes), display only; `503` when the operator turned them off. Also `view=reviews` (`&use_case=&scope=&mine=&limit=&offset=`), `view=recommend` and `view=usage` (`&by=&provider=&since=`; rows need the `usage` scope), see [Remote access](/commands/catalog/#remote-access). |
| `GET` | `/model-discovery[?view=&provider=&task=&output=&category=&q=&run=&sort=&model=&kind=&since=&limit=&offset=]` | Media models fal, Atlas Cloud and WaveSpeedAI list now, and whether multix can run them; same payload as `multix_model_discovery`. `view` is `models` (default), `schema` (with `model`), `changes` or `sources`. `503` `unavailable` when no list could ever be read. See [Discover what providers list now](/commands/catalog/#discover-what-providers-list-now). |
| `POST` | `/model-discovery/validate` | `{"model": "<provider>:<model>", "input": {…}}`: check an input against the model's schema. Free, starts no job; `valid: false` lists the errors. |
| `POST` | `/model-reviews` | Save your [team or public review](/commands/catalog/#team-and-public-reviews) of an offering (one per offering and use case); same fields as `multix_model_review`. |
| `PATCH`, `DELETE` | `/model-reviews/{id}` | Change (`null` clears a field) or remove your own review; anyone else's answers `404`. |
| `POST` | `/model-notes` | Add a team or public use-case note (`201`). |
| `PATCH`, `DELETE` | `/model-notes/{id}` | Change or remove your own note. |
| `GET`, `PATCH` | `/model-presets` | Your [model presets](/guides/model-presets/) and the default; `PATCH` `{ "default": "<name>" \| null }` sets or clears the default. |
| `GET` `PUT` `DELETE` | `/model-presets/{name}` | One preset: read, create or replace (`{ "models", "description"?, "default"? }`), delete. Same store as `multix_presets`. |
| `GET` `POST` | `/prompts`, `/prompts/{id}` (`PATCH`, `DELETE`) | Your [prompt library](/guides/prompt-library/): reads need `library:read`, writes `library:write`. |
| `POST` | `/prompts/search` | [Search your prompts by meaning](/guides/prompt-library/#search-by-meaning) (`q`, `limit` 1–50, and the list filters). Sends `q` to your AI provider, or searches by words and says why. Needs `library:ai` and `library:read`. |
| `POST` | `/jobs` | Run one CLI command; same input as `multix_run`. |
| `POST` | `/decisions` | [Gemini Decisions](/commands/gemini/#typed-decisions). Use the job body without `command`. Pass `options.questions` as a JSON string and supply `options.text` or `inputs.files`. |
| `POST` | `/video/judge`, `/video/defects` | [Score a library video](/guides/video-analysis/) using a job body without `command`. Supply the library reference in `inputs.video`. Requires `jobs`, `library:read` and `library:write`. |
| `GET` | `/library/video-qa` | Select saved footage by `op` (`rank`, `salvage` or `search`). Search requires the previously evaluated `action`. |
| `GET`, `PUT` | `/library/assets/{id}/qa` | Read QA history or attach one raw `multix.qa/v1` report. Pin a source with `?version=`. |
| `GET` | `/routes` | Portable models for [provider routing](/guides/provider-routing/) and what each provider guarantees. |
| `POST` | `/routes/plan` | Compare the provider routes of one exact request; same fields as `multix_route`. Sends nothing. Your past runs are included only when the key also has the `usage` scope. |
| `POST` | `/routes/run` | Run it on an approved route; same fields as `multix_route_run`. Answers like `POST /jobs`, plus `plan`, `routing` and `trace_id`. |
| `GET` | `/jobs/{id}` | Job status, outputs, stdout and the tail of stderr. |
| `POST` | `/jobs/{id}/cancel` | Stop a running job. |
| `GET` | `/api-keys` | The account's API keys (`id`, `name`, `prefix`, `created_at`, `scopes`), never the key values. |
| `DELETE` | `/api-keys/{id}` | Revoke an API key. A key may revoke itself. |
| `GET` | `/usage/summary` | [Usage](/guides/usage-and-budgets/) of a period: totals, series and breakdowns. Filters: `from`, `to`, `tz`, `provider`, `model`, `project`, `client`, `command`, `task`, `scene`, `source`, `status`, `q`. |
| `GET` | `/usage/events`, `/usage/events/{id}` | The recorded runs, newest first, and one run with its timings and adjustments. |
| `POST` | `/usage/events/{id}/adjustments` | Record a refund, a correction or the billed amount of a run. |
| `GET` | `/usage/export` | The filtered runs as CSV or JSON (at most 10,000). |
| `GET` | `/usage/runs` | Runs in the reduced form `multix catalog usage --remote` counts, newest first (`since`, `provider`, `limit` up to 1,000, `cursor`). |
| `POST` | `/usage/import` | Import CLI history; what `multix history sync` sends. |
| `DELETE` | `/usage?confirm=delete-all-usage` | Delete all usage records. |
| `GET` `POST` | `/budgets` | Budgets with their current spend and forecast; create one. |
| `PATCH` `DELETE` | `/budgets/{id}` | Change or delete a budget. |
| `GET` | `/activities`, `/activities/verify` | The account's activity log, and a check of its hash chain. |
| `GET`, `POST` | `/usage/balances`, `/usage/balances/refresh` | Last known provider balances with unit, time read and unattributed spend; read them again from the providers. See [Provider balances](/guides/usage-and-budgets/#provider-balances). |
| `GET` | `/library` | [Media library](/guides/media-library/) status: file counts, jobs still being added, files that did not reach the bucket. |
| `GET` | `/library/assets`, `/library/assets/{id}` | Your files, newest first, and one file. [All filters](/guides/media-library/#find-and-open-files), plus `limit` and `cursor`. |
| `GET` | `/library/assets/{id}/download` | A fresh link to the file (`expires_seconds`, default 3600; `version` for an earlier version). |
| `GET` | `/library/assets/{id}/actions` | The commands that take this file, and in which input (`task` narrows them). |
| `GET` | `/library/assets/{id}/versions` | Its versions, newest first. `PATCH` the file with `version` to make one current. |
| `GET` | `/library/assets/{id}/lineage` | The runs [it was made by and used in](/guides/media-library/#how-a-file-was-made), with their files (`version`, `depth` 1 to 10). |
| `GET` | `/library/assets/{id}/uses` | The runs that read it (`version`, `limit`). |
| `GET` | `/library/compare?a=&b=` | What differs between two files or versions and how they were made. |
| `GET` | `/library/runs/{id}` | One run: prompt, settings, inputs, outputs, cost and provider ids. |
| `POST` | `/library/assets/{id}/rerun-preview` | What [making the file again](/guides/media-library/#make-a-file-again) would send and cost, and its `problems`. Starts nothing. |
| `POST` | `/library/assets/{id}/rerun` | Make it again as a new version, with `options`, `args` or `inputs` to change. Takes the limits of `POST /jobs`; needs `library:write`, `library:read` and `jobs`. |
| `GET` | `/library/resolve?ref=` | The file and version a [reference](/guides/media-library/#use-your-files-in-commands) names now, with its `pinned_ref`. |
| `PATCH` | `/library/assets/{id}` | Change one file: `name`, `description`, `favorite`, `rating`, `color`, `review`, `folder_id`, `project_id`, `alias`, `version`, `tags`, `add_tags`, `remove_tags`, `add_to_collections`, `remove_from_collections`. `null` clears a value. |
| `POST` | `/library/assets/edit` | The same `changes` for up to 100 `ids`, with one result for each file. |
| `GET` | `/library/tags` | The tags in use and how many files have each. |
| `GET` `POST` | `/library/folders` | Your folders; create one (`name`, `parent_id`). |
| `PATCH` `DELETE` | `/library/folders/{id}` | Rename a folder or move it (`parent_id`, `null` for the top level); remove it. Its files and folders move one level up. |
| `GET` `POST` | `/library/projects` | Your projects; create one (`name`). |
| `PATCH` `DELETE` | `/library/projects/{id}` | Rename a project; remove it. Its files stay. |
| `GET` `POST` | `/library/collections` | Your [collections](/guides/media-library/#collections); create one (`name`, and `filter` for a smart one). |
| `GET` `PATCH` `DELETE` | `/library/collections/{id}` | One collection with its file count and earlier filters; change `name` or `filter`; remove it. Its files stay. |
| `GET` `POST` | `/library/shares` | Your [public links](/guides/media-library/#share-files-with-a-public-link); make one (`id` or `collection_id`, `title`, `password`, `expires_in_seconds`, `pinned`). `url` is only in this answer. Making one needs `library:share`. |
| `GET` `DELETE` | `/library/shares/{id}` | One public link; revoke it (needs `library:share`). |
| `GET` `POST` | `/library/trash` | The [trash](/guides/media-library/#trash-and-cleanup), newest first (`limit`, `cursor`); move `ids` there. `dry_run: true` only answers what refers to them. |
| `POST` | `/library/trash/restore` | Bring `ids` back, each under the id it had. |
| `GET` | `/library/policies` | The [rules](/guides/media-library/#rules) of every project, and the default ones. |
| `PUT` `DELETE` | `/library/policies/{scope}` | Change `trash_days` or `draft_days` (`null` = never) of a project id or `default`; reset them. |
| `POST` | `/library/cleanup` | Which files the rules call drafts, with a `plan`; send that `plan` to move them to the trash. |
| `GET` | `/library/duplicates` | Files with the same content, the most wasted space first (`page`). |
| `GET` `POST` | `/library/check` | Files the bucket no longer has; start comparing the library with it. |
| `POST` | `/library/purge` | [Delete up to 20 `ids` of the trash for good](/guides/media-library/#delete-files-for-good). Without the `plan` of its preview it deletes nothing. `skip_wait: true` for files before `kept_until`. Needs `library:purge`. |
| `POST` | `/library/uploads` | Announce a file (`name`, `bytes`, and optionally `sha256`, `mime`, `project`). Send the file with the `PUT` link in `send`; with a `sha256` the library already has, `state` is `done` at once. |
| `GET` `POST` | `/library/uploads/{id}` | State of an upload; a new link to continue it. |
| `POST` | `/library/uploads/{id}/finish` | Check the file in the bucket and add it. Safe to repeat. |
| `GET` `POST` | `/library/backfill` | Progress of the last scan for older files; start one or continue it (`{ "dry_run"?, "directories"? }`). |
| `GET` | `/library/costs` | [What files cost](/guides/media-library/#what-your-files-cost) in a period: `by` (`project`, `asset`, `media_type`, `provider`, `model`), `from`, `to`, `project`, `limit`. Needs `library:read` and `usage`. |
| `GET` | `/library/assets/{id}/costs` | What one file cost to make, and apart from it what its sources cost (`version`). |
| `GET` | `/library/costs/unused` | Files [without a use on record](/guides/media-library/#find-files-nobody-uses) for `days` (default 30), and how many cannot be told. |
| `GET` `POST` | `/library/cost-alerts` | Your [alerts](/guides/media-library/#get-told-about-a-limit) and where they stand (also needs `usage`); create one (`name`, `metric`, `threshold`, `days`, `project_id`). |
| `PATCH` `DELETE` | `/library/cost-alerts/{id}` | Change an alert; delete it. |
| `PUT` | `/library/storage-rate` | What a GB costs per month in the connected bucket (`usd_per_gb_month`; `null` for the list price). |
| `GET` `PATCH` | `/library/ai` | [AI descriptions](/guides/media-library/#let-ai-describe-your-files): settings, the budget left this month, models and jobs; change the settings (`enabled`, `semantic_search`, `embedding_model`, `provider`, `model`, `content`, `language`, `monthly_budget_usd`, `batch_size`, `exclude_projects`; needs `library:ai` and `usage:manage`). |
| `POST` | `/library/ai/preview` | What a job would send and cost (`work`: `describe` or `embed`, `ids` or filters, `limit`, `again`), and `blocked_by`. Free, sends nothing. |
| `POST` | `/library/ai/jobs` | Start that job; `max_usd` is the most it may cost. Needs `library:ai`. |
| `GET` | `/library/ai/jobs/{id}` | A job and its files that are not done. |
| `POST` | `/library/ai/jobs/{id}/{action}` | `pause`, `resume`, `cancel` or `retry` it. Needs `library:ai`. |
| `DELETE` | `/library/ai/results` | Remove every description and tag a model wrote, and what was prepared for search by meaning. Needs `library:ai`. |
| `POST` | `/library/search` | [Search by meaning](/guides/media-library/#search-by-meaning) (`q`, `limit` 1–50, and the filters of the file list). Sends `q` to your AI provider. When that is not possible, it searches by words and `fallback.reason` says why. Needs `library:ai`. |
| `GET` | `/library/assets/{id}/similar` | Files like this one (`similar`, a guess) and files with the very same content (`copies`). Free, sends nothing. |
| `POST` | `/library/recovery-key` | Create the [key backups are encrypted with](/guides/library-backups/#create-the-recovery-key), shown once; or enter one (`recovery_key`, `replace`). |
| `GET` `POST` | `/library/backups` | Your [backups](/guides/library-backups/) and the age of the newest; make one (`project_id` for one project). |
| `DELETE` | `/library/backups/{id}` | Delete a backup. No media file is deleted. |
| `GET` | `/library/backups/{id}/download`, `/library/backups/{id}/files` | Links to its encrypted files; links to the media files it is about (`cursor`). |
| `POST` | `/library/backups/{id}/upload` | Links to send the files of a backup you kept elsewhere (`files` with `name`, `bytes`, `sha256`). |
| `GET` `POST` | `/library/restores` | The last restores; [restore a backup](/guides/library-backups/#restore) (`backup_id`, `recovery_key`, `storage_map`, `path`, `preview`). |
| `GET` | `/library/restores/{id}` | What was restored, which files are there, and how long it took. |
| `GET` | `/library/restores/{id}/missing` | Files the bucket lacks, with links to send them (`cursor`; needs `library:write`). |
| `POST` | `/library/restores/{id}/check` | Look for the missing files again. |
| `GET` | `/events` | Event catalog: each event name with its description and the JSON Schema of its `data`. |
| `GET` | `/events/subscriptions` | The account's webhook subscriptions, active and inactive. Secrets are never listed. |
| `POST` | `/events/subscriptions` | Subscribe a callback URL to job events; returns the signing secret once. |
| `GET` | `/events/subscriptions/{id}` | One subscription. |
| `DELETE` | `/events/subscriptions/{id}` | Revoke a subscription. |
| `GET` | `/events/dead-letters` | Deliveries that were given up (ids, reason, attempts; no payload). |
| `GET` | `/events/audit` | Subscription audit log: created, revoked, disabled, expired. |
| `GET` | `/skills` | Your skills (served or not), your drafts, and the shared team skills you added. |
| `GET` `PATCH` `DELETE` | `/skills/{skill}` | One skill with its served revision, draft and grants; change visibility, tags or capabilities; delete it. |
| `GET` `PUT` `DELETE` | `/skills/{skill}/draft` | The draft: read, create or update, discard (`?expected_digest=`). |
| `GET` | `/skills/{skill}/files?path=[&revision=]` | One file of the draft, or of a stored revision. |
| `POST` | `/skills/{skill}/publish` | Publish the draft as the next revision (`201`). |
| `GET` | `/skills/{skill}/revisions` | Stored revisions and the served one. |
| `GET` `DELETE` | `/skills/{skill}/revisions/{revision}` | One revision with its files; delete it (not the served one). |
| `POST` | `/skills/{skill}/current` | Serve another revision: `{ "revision": n }` (roll back or forward). |
| `POST` | `/skills/{skill}/unpublish` | Stop serving the skill; its revisions stay. |
| `GET` | `/skills/{skill}/grants` | Accounts a team skill is shared with. |
| `PUT` `DELETE` | `/skills/{skill}/grants/{account}` | Share a team skill with an account, or revoke it. |
| `GET` `POST` | `/skill-shares` | Team skills shared with you that you added; add one: `{ "uri": "skill://team/<owner>/<skill>/SKILL.md" }` (`201`). |
| `DELETE` | `/skill-shares/{owner}/{skill}` | Stop listing a shared skill. |
| `GET` | `/workflows?uri=` | A skill's [workflow](#workflows): steps, inputs, revision and digest, and whether you authorized it. |
| `GET` `POST` | `/workflow-authorizations` | Your workflow authorizations; authorize one: `{ "uri", "revision", "digest", "max_cost_usd"?, "cost_policy"? }` (`201`). |
| `DELETE` | `/workflow-authorizations/{owner}/{skill}` | Withdraw an authorization (`{owner}` is your own account id for a private skill). |
| `POST` | `/workflows/plan` | A dry run: `{ "uri", "inputs"?, "max_cost_usd"?, "cost_policy"? }` gives every step with its price, and whether a run would start. |
| `GET` `POST` | `/workflow-runs` | Your runs and authorizations; start a run: `{ "uri", "inputs"?, "idempotency_key"?, "reuse"? }` (`201`, or `200` with `replayed: true` for a repeated key). |
| `GET` | `/workflow-runs/{id}` | Read a run; reading advances it. |
| `GET` | `/workflow-runs/{id}/record` | What the run did, for keeping: digest, models, hashes, receipts and costs. |
| `POST` | `/workflow-runs/{id}/cancel` | Stop a run and its jobs. |

Provider key names are the env names the CLI reads (for example
`GEMINI_API_KEY`), plus the Cloudflare Workers AI names; `GET /provider-keys`
lists all of them. A value must be 1–1024 printable characters without spaces.

## Provider keys

Set one key, reading the value from your environment so it does not land in
shell history. The body goes on stdin (`--data @-`), so the value does not show
in the process list either:

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/provider-keys/GEMINI_API_KEY \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<JSON
{"value": "$GEMINI_API_KEY"}
JSON
```

Set and remove several in one request (`null` removes a key). The response
lists names only: `{ "saved": [...], "removed": [...] }`.

```bash
curl -s -X PATCH https://multix.zuey.me/api/v1/provider-keys \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<JSON
{"keys": {"GEMINI_API_KEY": "$GEMINI_API_KEY", "OPENAI_API_KEY": "$OPENAI_API_KEY", "FAL_KEY": null}}
JSON
```

An unknown name rejects the whole request with `400`, so nothing is half
saved.

### Sync keys from a local `.env`

This Node.js script (Node 20+, no dependencies) asks the server which names it
accepts, picks those names from a local `.env`, and sends them in one `PATCH`.
It prints only key names, never values. Save it as `sync-multix-keys.mjs`:

```js
// Usage: MULTIX_API_KEY=… node sync-multix-keys.mjs [path/to/.env]
import { readFileSync } from "node:fs";

const base = process.env.MULTIX_API_URL ?? "https://multix.zuey.me/api/v1";
const headers = {
  authorization: `Bearer ${process.env.MULTIX_API_KEY}`,
  "content-type": "application/json",
};

// Names the server accepts.
const listed = await fetch(`${base}/provider-keys`, { headers });
if (!listed.ok) throw new Error(`GET /provider-keys: HTTP ${listed.status}`);
const accepted = new Set((await listed.json()).keys.map((k) => k.name));

// KEY=value lines; comments, blank lines and unknown names are skipped.
const keys = {};
for (const line of readFileSync(process.argv[2] ?? ".env", "utf8").split(/\r?\n/)) {
  const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
  if (!m || !accepted.has(m[1])) continue;
  const raw = m[2].trim();
  // Quoted values are kept as written; unquoted ones lose a trailing " # comment".
  const value = /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw.replace(/\s+#.*$/, "");
  if (value) keys[m[1]] = value;
}
if (Object.keys(keys).length === 0) throw new Error("No provider keys found in the .env file");

const res = await fetch(`${base}/provider-keys`, {
  method: "PATCH",
  headers,
  body: JSON.stringify({ keys }),
});
const body = await res.json();
if (!res.ok) throw new Error(`PATCH /provider-keys: ${body.error?.code}: ${body.error?.message}`);
console.log(`saved: ${body.saved.join(", ")}`);
```

Run it with `node sync-multix-keys.mjs ~/.multix/.env` or any other `.env`
path. It never removes a key: names missing from the file are left as they are.

## Output storage

`PUT /storage` takes the same fields as the dashboard's **Output storage** card
(see [Output storage](/guides/mcp-server/#output-storage)). Give exactly one of
`account_id` (Cloudflare R2) or `endpoint` (any S3-compatible service). Before
saving, the server checks that an endpoint's host resolves only to public
addresses, then lists the bucket, uploads an empty probe object and deletes it
again; if any step fails, nothing is saved and the response is
`422 storage_check_failed` naming the failed step (`endpoint-not-public` for an
endpoint that resolves to a private address).

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/storage \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<JSON
{"account_id": "$R2_ACCOUNT_ID", "access_key_id": "$R2_ACCESS_KEY_ID", "secret_access_key": "$R2_SECRET_ACCESS_KEY",
 "bucket": "my-multix-outputs", "public_base_url": "https://files.example.com", "prefix": "agents/outputs"}
JSON
```

For another S3-compatible service, replace `account_id` with `endpoint`:

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/storage \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data @- <<JSON
{"endpoint": "https://s3.eu-west-1.amazonaws.com", "region": "eu-west-1", "addressing": "virtual",
 "access_key_id": "$AWS_ACCESS_KEY_ID", "secret_access_key": "$AWS_SECRET_ACCESS_KEY",
 "bucket": "my-multix-outputs", "link_expiry_seconds": 86400}
JSON
```

| Field | Notes |
|---|---|
| `account_id` | Cloudflare account ID (32 hex characters). Not with `endpoint`. |
| `endpoint` | `https://` origin of an S3-compatible service: a public host name, no path, query, credentials or port. Not with `account_id`. |
| `region` | SigV4 signing region for `endpoint` (default `us-east-1`). R2 accepts only `auto`. |
| `addressing` | `path` (default, `https://host/bucket/key`) or `virtual` (`https://bucket.host/key`). R2 accepts only `path`; bucket names with dots need `path`. |
| `access_key_id`, `secret_access_key`, `bucket` | Required. |
| `public_base_url` | Optional `https://` URL serving the bucket; outputs then get public URLs instead of presigned links. |
| `prefix` | Optional directory for job outputs (default `multix`): letters, digits, `.`, `_`, `-` and `/`, at most 256 characters, no `.` or `..` segments. |
| `link_expiry_seconds` | Optional presigned link lifetime, 60 to 604800 (default). Cut to the server's `MULTIX_OUTPUT_LINK_MAX_SECONDS`. |

`PUT` replaces the whole setting, so leaving `prefix` out resets it to `multix`
(and likewise for the other optional fields). The response, like
`GET /storage`, returns `provider` (`r2` or `s3`), `account_id`, `endpoint`,
`region`, `addressing`, `bucket`, `public_base_url`, `prefix` and
`link_expiry_seconds` (the lifetime in effect), and never includes the access
keys. multix never deletes output files; to expire them, add a bucket
lifecycle rule (see
[Link lifetime and retention](/guides/mcp-server/#link-lifetime-and-retention)).

## Run a job and poll it

`POST /jobs` takes the `multix_run` input (`command`, `options`, `args`,
`inputs`, `wait_seconds`, `max_cost_usd`, `cost_policy`, `preset`, `estimate`).
Set `estimate: true` to price a run without starting it. See
[Running CLI commands](/guides/mcp-server/#running-cli-commands). Without
`options.model`, a command that takes `--model` uses your default
[model preset](/guides/model-presets/), or the one `preset` names (`"none"`
for no preset); the response then has a `preset` field. Use
`GET /catalog?group=gemini` to see a command's options and which take files,
`GET /catalog?task=speech` to find the commands and verified models for a
task, and `GET /catalog?model=<id>` for a verified model's inputs.

An input can also be a file of your [media library](/guides/media-library/#use-your-files-in-commands),
such as `multix://media/med_…` or `@project/alias`; the response then lists the
files used in `media_inputs`.

`"reuse": true` hands out the [stored result of an equal earlier run](/guides/media-library/#reuse-a-result-instead-of-paying-again)
instead of paying again, when there is one. To repeat a request safely after a lost
connection, send an `Idempotency-Key` header (or `idempotency_key`, up to 200 visible
ASCII characters): a repeat answers with the job the first request started and has
`replayed: true`. A key is kept for at least 7 days.

```bash
curl -s -X POST https://multix.zuey.me/api/v1/jobs \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "command": "gemini analyze",
    "options": { "prompt": "Summarise this clip in three bullet points" },
    "inputs": { "files": "https://cdn.example.com/clip.mp4" },
    "wait_seconds": 40
  }'
```

The body has the same shape as a `multix_run` result (`job_id`, `status`,
`outputs`, `stdout`, `stderr_tail`, `exit_code`, and `note` when output storage is not
configured). The HTTP status tells you whether to poll:

- `200`: the job ended (`succeeded`, `failed`, `timed_out` or `canceled`).
- `202`: the job is still `starting` or `running`; `next.path` is the URL to poll, for
  example `/api/v1/jobs/<job_id>`.

Poll every 10–30 seconds until the status is no longer `202`:

```bash
JOB_ID="<job_id from the response>"
while [ "$(curl -s -o job.json -w '%{http_code}' \
  https://multix.zuey.me/api/v1/jobs/$JOB_ID \
  -H "Authorization: Bearer $MULTIX_API_KEY")" = "202" ]; do
  sleep 15
done
cat job.json   # outputs[].url holds the files in your bucket
```

Stop a running job with `POST /jobs/{id}/cancel`. Only the account that
started a job can read or cancel it; anyone else gets `404`.

## Job event webhooks

Instead of polling, subscribe an https endpoint to job events. When a job
ends, the server POSTs a signed JSON event to every matching subscription of
the account that started it. Polling `GET /jobs/{id}` (or `multix_job_status`
over MCP) keeps working and is the fallback when a delivery is late or lost.

### Events

| Event | When |
|---|---|
| `multix.job.completed` | A job finished and the CLI exited successfully. |
| `multix.job.failed` | A job ended with an error (CLI failure, container lost, start failure). |
| `multix.job.canceled` | A job was canceled by its owner. |
| `multix.job.timed_out` | A job did not finish within the server's time limit. |
| `multix.asset.ready` | An output file of a successful job was stored in the account's output bucket (one event per stored file, at most 20 per job). |

`GET /events` returns the same list with the JSON Schema of each event's
`data`; it and `worker/src/events/event-catalog.ts` are the authority for the
payload fields.

Every event has the same envelope:

```json
{
  "id": "evt_<job_id>_succeeded",
  "name": "multix.job.completed",
  "schema_version": 1,
  "occurred_at": "2026-01-01T12:00:00.000Z",
  "resource": { "type": "job", "id": "<job_id>" },
  "data": {
    "job_id": "<job_id>",
    "status": "succeeded",
    "command": "gemini generate",
    "provider": "gemini",
    "created_at": "2026-01-01T11:59:20.000Z",
    "finished_at": "2026-01-01T12:00:00.000Z",
    "exit_code": 0,
    "outputs": [{ "name": "image-1.png", "bytes": 482113, "stored": true }]
  }
}
```

`multix.asset.ready` carries `job_id`, `command`, `provider`, the file's
`index` in `outputs`, its `name` and `bytes`. Payloads hold identifiers and
final state only: never prompts, CLI output, error text, keys or URLs (output
URLs are often presigned). Read those with `GET /jobs/{id}` or
`multix_job_status` when the event arrives.

### Subscribe

`POST /events/subscriptions` takes:

- `callback_url` (required): a public `https://` URL by host name, on the
  default port, not pointing at the multix server itself. Every address the
  name resolves to (checked over DNS over HTTPS) must be public: a name that
  resolves to a private, loopback, link-local, CGNAT or other reserved address,
  or to nothing, returns `400`. If the name cannot be checked right now, the
  answer is `503 unavailable` with `Retry-After`.
- `events` (optional): the event names to receive; all of them by default.
- `ttl_seconds` (optional): how long the subscription lives, from 3600 (1 hour)
  to 7776000 (90 days); default 2592000 (30 days). It cannot be extended:
  create a new subscription before the old one expires.
- `description` (optional): up to 200 characters.

```bash
curl -s -X POST https://multix.zuey.me/api/v1/events/subscriptions \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "callback_url": "https://hooks.example.com/multix",
    "events": ["multix.job.completed", "multix.job.failed"],
    "description": "CI notifier"
  }'
```

The `201` response holds `subscription` (its `id`, `status`, `expires_at` and
delivery counters), `secret` (`whsec_…`) and `signing`, a summary of the scheme
below. The secret is shown **once**: store it in your secret store right away.
If it is lost, revoke the subscription with
`DELETE /events/subscriptions/{id}` and create another. An account can have at
most **10** active subscriptions; one more returns `409 limit_reached`.
Subscriptions an MCP client made over
[MCP Events](/guides/mcp-server/) count toward the same limit and are listed
too, with `"source": "mcp"` and, when narrowed to one job, its `job_id` (only
that job's events are delivered to them).

### Verify signatures

Deliveries follow [Standard Webhooks](https://www.standardwebhooks.com). Each
request carries:

- `webhook-id`: the event `id`;
- `webhook-timestamp`: Unix seconds when this attempt was sent;
- `webhook-signature`: `v1,<base64 HMAC-SHA256 of "<webhook-id>.<webhook-timestamp>.<raw body>">`.

The HMAC key is the base64-decoded part of the secret after `whsec_`. Reject a
delivery whose signature does not match or whose timestamp is more than
5 minutes from your clock, and compute the HMAC over the raw body exactly as
received, before parsing it. Any Standard Webhooks library works; in plain
Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SECONDS = 5 * 60;

// headers: the request's headers (lower-case names); rawBody: the body as received, before JSON.parse.
export function verifyMultixWebhook(secret, headers, rawBody) {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  if (!id || !/^\d+$/.test(timestamp ?? "")) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const mac = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
  const expected = Buffer.from(`v1,${mac}`);
  return (headers["webhook-signature"] ?? "").split(" ").some((candidate) => {
    const given = Buffer.from(candidate);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

### Delivery

- **At least once.** The same event can arrive more than once, for example
  when your answer was lost and the delivery is retried. Dedupe on
  `webhook-id`: it is the event `id`, the same on every attempt.
- **Success** is any `2xx` answer within 10 seconds. Answer quickly and do the
  work afterwards.
- **Retries.** A timeout, a network error, `408`, `429` or a `5xx` is retried
  with growing delays of 30 s, 2 min, 10 min, 30 min, 1 h, 3 h, 6 h and 12 h
  (about a day in all; the schedule is `RETRY_DELAYS_SECONDS` in
  `worker/src/events/event-hub.ts`). A `Retry-After` header in seconds can
  lengthen a wait, up to 1 hour. After the last retry the event is
  dead-lettered.
- **Address re-check.** Right before every attempt the callback host is
  resolved again. If it now resolves to a non-public address (for example
  after DNS rebinding) or cannot be resolved, nothing is sent and the attempt
  is retried like a network error, with the reason
  `endpoint address not public` or `endpoint host could not be resolved`. If
  the server's own DNS lookup fails, the attempt is retried later without
  counting toward the retry limit (`callback address check unavailable`).
- **No retry** for any other answer: a redirect (`3xx`, never followed) or
  another `4xx` dead-letters the event at once.
- **Disabling.** A `410 Gone` answer disables the subscription, and so do
  5 dead letters in a row. A disabled or expired subscription stays listed
  with its `status` and `status_reason`, but receives nothing; create a new
  one.

`GET /events/dead-letters` lists the events that were given up, and
`GET /events/audit` shows when subscriptions were created, revoked, disabled
or expired. To catch up after an outage, read the jobs named there with
`GET /jobs/{id}`.

## Skills

The `/skills` and `/skill-shares` routes are the REST form of
`multix_skills_manage`, with the same checks, conflicts and limits; the
[MCP guide](/guides/mcp-server/#author-your-own-skills) explains drafts,
revisions, `expected_digest` / `expected_revision` and team sharing. Every
write goes to the calling account's own skills, and no route runs a skill.
Over REST, "no draft" and "no served revision" are `null`.

`PUT /skills/{skill}/draft` takes up to 8 MiB of decoded files per request, so
use it instead of MCP (64 KiB per request) for large files:

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/skills/brand-voice/draft \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"files":[{"path":"SKILL.md","text":"---\nname: brand-voice\ndescription: Write in our brand voice\n---\n\nUse short sentences."}]}'
curl -s -X POST https://multix.zuey.me/api/v1/skills/brand-voice/publish \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

### Workflows

The `/workflows`, `/workflow-authorizations` and `/workflow-runs` routes run a
skill's `multix.workflow.json` with the same code as `multix_workflow`; the
[MCP guide](/guides/mcp-server/#skill-workflows) explains the manifest and the
rules, and the [Workflows guide](/guides/workflows/) explains graphs. Authorizing is REST only and needs a key with the
[`workflows:authorize` scope](#scopes): review the workflow, then authorize exactly
the `revision` and `digest` that `GET /workflows` returns (another one is
`409`). A new revision needs a new authorization.

```bash
URI="skill://private/studio/SKILL.md"
curl -s -G https://multix.zuey.me/api/v1/workflows --data-urlencode "uri=$URI" \
  -H "Authorization: Bearer $MULTIX_API_KEY"
curl -s -X POST https://multix.zuey.me/api/v1/workflow-authorizations \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"uri":"'"$URI"'","revision":1,"digest":"sha256:…","max_cost_usd":2}'
curl -s -X POST https://multix.zuey.me/api/v1/workflow-runs \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: bicycle-1" \
  -d '{"uri":"'"$URI"'","inputs":{"subject":"a red bicycle"}}'
```

`POST /workflows/plan` with the same `uri` and `inputs` shows the price first and
starts nothing. Send an `idempotency_key` in the body, or an `Idempotency-Key`
header, with every start: repeating it returns the same run instead of a second
paid one.

Poll `GET /workflow-runs/{id}` until `status` is `succeeded`, `failed` or
`canceled`: each read collects finished steps' outputs and starts the steps
that waited for them. Every step runs as a normal job under the same caps and checks as
`POST /jobs`.

## Errors

Errors are JSON with a stable `code` and a message that never contains
submitted values:

```json
{ "error": { "code": "bad_request", "message": "keys is empty" } }
```

| Status | `code` | When |
|---|---|---|
| `400` | `bad_request` | Invalid JSON, field or value, unknown provider key name, or a command, option or input `multix_run` would reject. A budget refusal adds `error.reason`: `BUDGET_REQUIRED`, `BUDGET_UNPROVEN` or `BUDGET_EXCEEDED` ([meaning](/guides/mcp-server/)). |
| `401` | `unauthorized` | Missing, malformed, unknown or revoked API key. |
| `402` | `budget_exceeded` | `POST /jobs` was refused before anything started: a blocking [budget](/guides/usage-and-budgets/#budgets) would be exceeded, or cannot price the job. |
| `403` | `forbidden` | The account is no longer in the sign-in allowlist, or a workflow run has no matching authorization. |
| `403` | `insufficient_scope` | The API key lacks the [scope](#scopes) the route needs (named in `WWW-Authenticate`). |
| `404` | `not_found` | Unknown path, job, API key, event subscription, skill, draft, revision, file, workflow, workflow run or library file, or one of another account. |
| `405` | `method_not_allowed` | Wrong method; the `Allow` header lists the accepted ones. |
| `413` | `payload_too_large` | Body over 64 KiB (about 11 MiB for `PUT /skills/{skill}/draft`). |
| `415` | `unsupported_media_type` | Body not sent as `application/json`. |
| `409` | `limit_reached` | The account already has 10 active event subscriptions. |
| `409` | `conflict` | A skill's draft digest or served revision is not the `expected_digest` or `expected_revision` sent, a workflow authorization names a revision or digest the skill does not serve, or an idempotency key was used for another workflow run. |
| `409` | `storage_not_configured` | The [media library](/guides/media-library/) needs output storage and none is set up. |
| `404` | `folder_not_found`, `project_not_found`, `collection_not_found`, `alert_not_found` | Unknown media library folder, project, collection or cost alert, or one of another account. |
| `409` | `name_taken` | Another media library folder in the same place, project or collection has this name. |
| `409` | `folder_cycle` | A folder cannot be moved into itself or a folder inside it. |
| `409` | `wrong_collection_kind` | Files cannot be added to a smart collection by hand, and only a smart collection has a filter. |
| `409` | `limit_reached`, `too_many_tags` | The media library has 500 folders, projects or collections or 50 cost alerts, or the file would have more than 30 tags. |
| `409` | `storage_disconnected` | The library file is in a bucket that is no longer the connected one. |
| `409` | `rerun_blocked` | A [problem of the preview](/guides/media-library/#make-a-file-again) is not settled. Nothing was started. |
| `409` | `ai_off`, `ai_search_off`, `ai_key_missing`, `ai_price_unknown`, `ai_over_limit`, `ai_nothing_to_do`, `ai_job_finished` | [AI descriptions](/guides/media-library/#let-ai-describe-your-files) or [search by meaning](/guides/media-library/#search-by-meaning) are off or allow less than the job needs, no key is saved, nobody knows the price, it may cost more than allowed, there is no file to send, or the job has ended. Nothing was sent. |
| `404` | `ai_job_not_found` | Unknown AI job of the library, or one of another account. |
| `409` | `idempotency_conflict` | The idempotency key was used for another request. Use a new key. |
| `409` | `lineage_conflict`, `lineage_cycle` | An upload names a run that is already recorded differently, or that would have used its own result. |
| `404` | `version_not_found` | The file has no such version. |
| `410` | `file_missing` | The bucket no longer has the library file. |
| `409` | `plan_changed` | The `plan` of a cleanup or purge is over an hour old, or something it was based on changed. Nothing was done: preview again. |
| `404` | `backup_not_found`, `restore_not_found` | No such backup in the connected bucket, or no such restore. |
| `409` | `recovery_key_needed`, `recovery_key_exists` | There is no recovery key yet; or there is one, and `replace` was not sent. |
| `422` | `wrong_recovery_key` | The backup was made with another key. |
| `409` | `backup_incomplete` | A file of the backup is not there. Nothing was restored. |
| `422` | `backup_corrupt`, `backup_unsupported` | The backup is damaged, or of a version this server does not read. Nothing was restored. |
| `409` | `storage_map_needed` | The files of the backup are in another bucket: [say where they are now](/guides/library-backups/#say-where-the-files-are-now). |
| `409` | `purge_blocked` | The bucket has other content in the place of a file. Nothing was deleted. |
| `502` | `storage_error` | The bucket did not answer. Nothing was done; try again. |
| `409` | `upload_incomplete` | The file has not (fully) reached the bucket; send it, then finish again. |
| `410` | `upload_expired` | The upload was given up a day after its link expired; announce the file again. |
| `413` | `upload_too_large` | The file is over 500 MB. Nothing was stored. |
| `422` | `content_mismatch` | The file in the bucket is not the announced one (size or checksum); it was not added. |
| `422` | `storage_check_failed` | The storage access check failed (or the endpoint is not public); nothing was saved. |
| `429` | `rate_limited` | Too many requests; retry after the `Retry-After` seconds. |
| `429` | `busy` | Job caps reached: the account's running-job limit or the server's total, or 5 active workflow runs; or 100 unfinished library uploads. Wait for a job or run to end (or cancel one) instead of retrying at once. |
| `502` | `storage_error` | The bucket did not answer or refused the request of the media library; try again, then check the storage settings. |
| `503` | `unavailable` | The media library is turned off; or the server has no job container, so jobs cannot run, or no events binding, so event routes are off, or no skills store, so skill and workflow routes are off; or a new subscription's `callback_url` host could not be resolved (retry after `Retry-After`). |
| `500` | `internal` | Unexpected server error. |

The set of codes is defined in `worker/src/api/api-http.ts`.

## Limits

- **Rate limit:** about 60 requests per minute per account, shared with
  `/mcp` (`MCP_RATE_LIMITER`). Requests with a missing or invalid key are
  limited per client IP (`AUTH_RATE_LIMITER`, about 30 per minute). Both are
  approximate; see [Configuration](/guides/mcp-server/#configuration).
- **Jobs:** the same caps as `multix_run`: `MULTIX_MAX_JOBS_PER_ACCOUNT`
  running jobs per account (default 2), `MULTIX_MAX_JOBS_TOTAL` on the server
  (default 10), `wait_seconds` 0–40 (default 25), one 30-minute limit per job,
  and the server's output, video length and resolution caps.
- **API keys:** at most 10 per account; created only in the dashboard.
- **Event subscriptions:** at most 10 active per account; lifetime 1 hour to
  90 days (default 30 days).
- **Skills:** see the [MCP guide](/guides/mcp-server/#author-your-own-skills).
- **Workflow runs:** at most 5 active and 50 stored per account; a running
  run not updated for 24 hours (it did not advance to a new step or job)
  expires and frees its slot; see
  [Skill workflows](/guides/mcp-server/#skill-workflows).
- **Bodies:** JSON objects up to 64 KiB (about 11 MiB, with at most 8 MiB of
  decoded files, for `PUT /skills/{skill}/draft`).
