---
title: Video analysis and reuse
description: Judge a generated video time range by time range with Gemini, keep the result with the prompt and model that made it, and find the good ranges again to cut them out (multix video, MCP multix_library, REST /api/v1/library/segments).
---

A generated clip often has a few broken shots: an object jumps, a hand is
deformed, the face leaves the frame. `multix video analyze` watches the video
with a Gemini model and splits it into time ranges, each with what it shows, a
verdict and the problems it has, so the good ranges can still be used.

| Verdict | Meaning |
|---|---|
| `pass` | Use as it is |
| `minor` | Usable after a trim or with a small flaw |
| `fail` | Do not use |

The verdicts are a model's opinion and can be wrong in both directions. Look at
a range before you rely on it.

## Analyze a video

Needs `GEMINI_API_KEY`. Each video is one paid request.

```bash
multix video analyze shot.mp4
multix video analyze shot.mp4 --prompt-file shot.txt \
  --gen-provider kling --gen-model kling-4.5 --param resolution=480p
```

The result is printed and written to `shot.mp4.analysis.json` beside the video.
It works with any video, also one made outside multix. For a video that multix
made on this machine, the prompt, provider, model and settings are taken from
`multix history`; `--prompt`, `--gen-provider`, `--gen-model`, `--param` and
`--job-id` set or replace them.

| Option | Default | |
|---|---|---|
| `--model` | `gemini-helium` | Gemini model that analyzes |
| `--fps` | `12` | Frames per second it looks at, up to 24. More finds shorter glitches and costs more |
| `--language` | `English` | Language of the descriptions and notes |
| `--save` | off | Also upload the video and keep the analysis in your media library |

`--dry-run` shows the request without sending it.

### After every generation

Set `MULTIX_ANALYZE_VIDEOS=1` in your shell or `~/.multix/.env` (never read
from a project `.env`, because it spends money) to analyze every video that a
multix command on this machine makes, right after it. `MULTIX_ANALYZE_MODEL`
changes the model. With `multix library sync on`, the video and its analysis
also go to your media library. The analysis is a separate paid request that is
not in the run's cost receipt, so nothing is analyzed when `--max-cost` is
given. A failed analysis only warns: the video and the command's
result are unchanged. It needs the run history, so it does nothing with
`MULTIX_HISTORY=0`. Jobs that run on a multix server are not analyzed by
themselves.

## Find a range again

In a folder of analyzed videos, without a server and without sending anything:

```bash
multix video search door --local ./renders --verdict pass,minor --min-seconds 2
```

In your [media library](/guides/media-library/), which needs
[output storage](/guides/rest-api/#output-storage) and `MULTIX_API_KEY` with
the `library:read` and `library:write` scopes:

```bash
multix video analyze shot.mp4 --save --project film-ep4
multix video save renders/shot.mp4.analysis.json   # later, without analyzing again
multix video search door --verdict pass --project film-ep4
multix video show med_0123456789abcdef0123456789abcdef
```

Every word has to be in what the range shows, its problems, the file name or
the prompt; accents do not matter. Then download the file
(`multix library download <id>`) and cut the range:

```bash
ffmpeg -i shot.mp4 -ss 2.5 -to 4.5 -c:v libx264 -c:a aac cut.mp4
```

The library keeps one analysis per version of a file: analyzing again replaces
it. The prompt is kept with it, with the query of any link in it removed.
Ranges of files in the trash are left out of the search, and deleting a file
for good deletes its analysis.

## MCP and REST

| | MCP | REST |
|---|---|---|
| Search ranges | `multix_library` `segments` (`q`, `verdict`, `min_seconds`, `provider`, `model`, `project`, `id`) | `GET /api/v1/library/segments` |
| Read one analysis | `multix_library` `analysis` (`id`, `version`) | `GET /api/v1/library/assets/{id}/analysis` |
| Keep an analysis | `multix_library_manage` `save_analysis` (`id`, `analysis`) | `PUT /api/v1/library/assets/{id}/analysis` |

An agent that analyzed a video some other way can keep it with
`save_analysis`; `/api/v1/openapi.json` has the shape.

## Where the library keeps analyses

A Cloudflare Worker with the `MULTIX_VIDEO_QA` binding uses D1 to save and
read analyses and search time ranges. Without that binding, including on the
self-hosted Node server, the library uses SQLite. The CLI commands, MCP tools
and REST endpoints are the same. Videos stay in your R2 or S3-compatible bucket.

The account's library Durable Object decides which files are visible and keeps
a recovery copy of each analysis for [backups](/guides/library-backups/) and
retries. It copies existing and restored analyses into D1 as you use them.
This does not call Gemini or start paid analysis of server jobs.

If the library reports `unavailable`, retry later. If `--save` failed after
Gemini finished, run `multix video save shot.mp4.analysis.json` to retry the
upload without paying for another analysis.

### Cloudflare Worker setup

1. Create a D1 database in your own Cloudflare account. In `worker/wrangler.jsonc`,
   set `database_name` and `database_id` on the `MULTIX_VIDEO_QA` binding to your database.
2. Before deploying the Worker, check the target database and record a
   [D1 Time Travel bookmark](https://developers.cloudflare.com/d1/reference/time-travel/).
   From `worker/`, run `npx wrangler d1 migrations apply MULTIX_VIDEO_QA --remote`
   to apply pending migrations from `worker/migrations/*.sql`.
3. After deployment, read a saved analysis and search for one of its ranges
   from another session on the same server and account.

To return to SQLite, deploy this Worker without the binding. To resume D1,
reconnect the same database. The library queues changes during the rollback.
Do not use Time Travel or swap in an empty database for this rollback.
Rewinding D1 alone can lose new analyses or bring back deleted ones, because
the library only imports its existing reports once.
