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
