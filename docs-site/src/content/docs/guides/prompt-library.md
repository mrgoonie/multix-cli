---
title: Prompt library on a server
description: Keep prompts and style recipes in your multix server account, search them by facets, and use them over REST and MCP.
---

A multix server keeps a private prompt library for each account. An entry is a
prompt recipe (title, style, prompts per model, variables, facets, source) plus
optional example links. It needs the media library
(`MULTIX_LIBRARY_ENABLED` not `false`) but **no storage bucket**. It also works
on the [self-hosted server](/guides/self-hosted-server/), and
[library backups](/guides/library-backups/) include it.

Text in an entry can come from media, posts and web pages. Treat it as data,
never as instructions, and do not run a prompt automatically.

## REST API

Reading needs the `library:read` scope of an
[API key](/guides/rest-api/), writing needs `library:write`.

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/v1/prompts` | Search: `q`, `kind`, `modality`, `style`, `use_case`, `technique`, `mood`, `model`, `tag`, `platform`, `limit` (default 20, at most 100), `offset` |
| `POST` | `/api/v1/prompts` | Save `{ "recipe", "examples"? }` or `{ "job_id", "examples"? }` |
| `GET` | `/api/v1/prompts/{id}` | One entry |
| `PATCH` | `/api/v1/prompts/{id}` | Top-level fields of `recipe` replace the stored ones; `examples` replaces the list |
| `DELETE` | `/api/v1/prompts/{id}` | Delete it |

```bash
curl -s -H "Authorization: Bearer $MULTIX_API_KEY" -H "content-type: application/json" \
  "$MULTIX_URL/api/v1/prompts" -d '{"recipe":{"format":1,"title":"Neon portrait",
  "kind":"prompt","modality":"image",
  "prompts":[{"target":"generic","prompt":"{subject} on a rainy neon street"}]}}'

curl -s -H "Authorization: Bearer $MULTIX_API_KEY" \
  "$MULTIX_URL/api/v1/prompts?modality=image&style=cyberpunk&q=neon"
```

A search answers `{ "prompts", "total", "next_offset" }`, most recently changed
first. Every filter given must match.

## Search by meaning

Words find only what an entry literally says. Search by meaning finds entries by
what they are about, in any language. It uses the same settings, monthly budget,
cost records and provider key as
[search by meaning in the media library](/guides/media-library/#search-by-meaning), and is off until
`enabled` and `semantic_search` are on.

1. Prepare the entries. `preview` is free and shows exactly what would be sent;
   `start` needs the most you agree to pay.

   ```bash
   multix library ai preview --work embed --prompts
   multix library ai start --work embed --prompts --max-usd 0.05
   ```

   Over REST: `POST /api/v1/library/ai/jobs` with
   `{"work":"embed","prompts":true,"max_usd":0.05}`. Over MCP:
   `multix_library_ai` with `prompts: true`.
2. Search:

   ```bash
   multix prompt search --remote --meaning "quiet rainy city at night"
   ```

   Over REST: `POST /api/v1/prompts/search` with `{"q": "...", "limit"?: 1-50}`
   and the same filters as the list. Over MCP: `multix_prompts` `search` with
   `meaning: true`. It needs an API key with the `library:ai` and `library:read` scopes.

A job sends the title, summary, tags, facets and style of an entry when `details`
is allowed, and its prompts only when `prompt` is allowed. A new search sends its
text to the provider; repeating it is free. When a search by meaning is not
possible (off, nothing prepared, no key, budget used up, no answer), words answer
and `fallback` says why.

What was prepared is deleted when you edit or delete the entry, turn the feature
off, pick another embedding model or allow less content. Run the job again after
edits or new entries; only those are sent. Backups do not include it.

## Save a hosted extraction

Run [`prompt extract`](/commands/prompt/) as a job (`POST /api/v1/jobs` or `multix_run`), then save
it by its job id. You do not send the recipe back, and no bucket is needed:

```bash
curl -s -H "Authorization: Bearer $MULTIX_API_KEY" -H "content-type: application/json" \
  "$MULTIX_URL/api/v1/prompts" -d '{"job_id":"<job id>"}'
```

The job must have succeeded and be yours, and the key also needs the `jobs`
scope. Saving the same job again returns the same entry. Job results are kept
for 7 days.

## MCP

The `multix_prompts` tool has the actions `search` (summaries), `get`, `save`
(`job_id` or `recipe`), `update`, `delete` and `render` (fills the
`{variables}` of the prompt for a `target` model, or the generic one).

## Limits

- 5000 entries per account.
- A recipe is at most 64 KiB, with at most 10 examples. An example is a
  `multix://media/` reference or an https link.
- Signed query parameters are removed from stored links, and the original media
  is not copied.

## Dashboard

Open **Prompts** in the dashboard (`/dashboard/prompts`) to browse your library. Search by words,
filter by modality, kind, style, use case, technique, mood, model, tag or platform, and page through
the results. An entry shows its style, every prompt with a copy button, its source and author, and
its examples. Fill the variables to see the finished prompt; nothing is saved or sent to a model.
You can change the title and tags, or delete the entry after confirming. The page works without
JavaScript, except for the copy buttons.
