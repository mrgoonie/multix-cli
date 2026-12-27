---
title: Video analysis and reuse
description: Describe scenes with Gemini Helium, verify actions with Gemini Decision 2 and recover usable footage through the CLI, multix_video_qa and REST.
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

## Score, compare and trim takes

Use `video analyze` below for descriptions and the original generation record. For an independent decision about each time range, use Gemini Decision 2 with `GEMINI_API_KEY` and ffprobe. Adaptive sampling also needs ffmpeg. Check the estimate first.

```bash
multix video judge take.mp4 --preset action --adaptive --estimate
multix video judge take.mp4 --preset action --adaptive --detail standard \
  --prompt "A courier arrives at the park" --action "sets a bag on the bench" \
  --reference courier.png --storyboard board.pdf --max-cost 0.06
multix video qa-history take.mp4 --detail full --limit 2
multix video search --verified --action "sets a bag on the bench" --local .
multix video rank . --preset action --top 3 --min-seconds 1
multix video salvage take.mp4 --handle-frames 2 --planner
```

The example cap covers two requests at the documented list price. One request scores all windows. `video defects` is the adaptive form of `video judge`. It can add **one** request with up to 96 JPEGs from up to eight suspect windows (30 seconds combined). FFmpeg samples up to 12 frames per second and splits each target into up to four intervals at measured frame times. Check `sample_times_s` before choosing a cut. A defect may start between samples.

- `--window-seconds` defaults to 2 (0.25–30, up to 32 windows). For longer clips, increase the interval or split the input. `--resolution` accepts `low`, `medium` (default) or `high`.
- Use `--preset cinematic` (default), `anime`, `dialogue`, `action` or `product`. The checks cover anatomy, identity, physics, motion, continuity, composition, temporal stability, camera, editability and style. A soundtrack adds audio checks. A brief adds prompt adherence. References and storyboards help compare appearance.
- Supply up to eight additional [Decisions questions](/commands/gemini/#typed-decisions) with local `--rubric checks.json` or inline `--rubric-json`. This also permits a project preset name. Use distinct IDs and at most ten levels or options per question. Choice labels together must fit 128 JSON bytes and cannot contain links. Positive yes/no and ordered score questions contribute to quality. Classifications retain their probabilities without assuming a preferred label.
- The default `compact` detail reports decisions, defects and scores for each range. `standard` adds sample times and individual scores with confidence. `full` includes probabilities, source SHA-256 and rubric version. Times are in source seconds, end exclusive.

A **major defect** with probability at least 0.75 and confidence at least 0.70 vetoes a high overall score. `reject` and `review` are excluded from selections. Unknown, low-confidence or conflicting findings require review. Prefer `keep` over `trim` (minor issue or score below 7/10). A positive action check requires at least 0.75 probability and 0.70 confidence. Search with the same action text, ignoring case. A match in a prompt alone never verifies an action.

`rank` returns the best qualifying span per take. `salvage` returns usable spans with two frames trimmed at unsafe edges by default. `--planner` also exports the original takes and exclusion intervals. Both commands accept a local video, folder or library ID. Omit the target to read the library and optionally filter by `--project`. Review the picture and sound across every proposed cut.

If adaptive sampling fails, the refinement request is too large or the second Decision 2 call fails, `refinement_error` flags a first-pass report. Inspect the affected ranges before cutting. Decision 2 usage only covers successful responses. Manual imports require the video checksum. Use hosted QA on the pinned version when a backfilled file has no checksum.

### Check technical faults and individual frames

Add `--hybrid` to `video judge` or `video defects` to scan the decoded tracks with FFmpeg before sending the video to Decision 2. A failed scan stops the run. With no frame questions, only ranges marked `review` are candidates for a second look by Gemini Helium.

| FFmpeg finding | Effect on overlapping ranges |
|---|---|
| At least 99.5% black pixels for 0.5 s or longer | `black` is major and forces `reject`. |
| Frozen picture (−65 dB threshold) for at least 1 s and two frame periods, excluding black intervals | `freeze` is minor and requires `review`. |
| Silence (−50 dB threshold) for at least 2 s, or throughout a shorter clip | `silence` is minor and requires `review`. |

Check `hybrid.audio` before interpreting silence. An absent track (`absent`) produces no silence defect. A track silent throughout is `silent`. A track with sound is `present` and may still have gaps. A hold or pause may be intentional. Review never overrides a rejection.

Use `--frame-questions` with `--hybrid` for details a single image can establish. For example, check whether a bag is visible in the frame and use `--action` separately to verify that someone sets it down.

```bash
multix video judge take.mp4 --hybrid --action "sets a bag on the bench" \
  --rubric-json '{"bag":{"type":"choice","instructions":"Is the bag visible?","criteria":{"yes":"Visible","no":"Absent","unclear":"Obscured"}}}' \
  --frame-questions bag --detail full --estimate
```

Pass distinct, comma-separated IDs of custom `choice` questions from `--rubric` or `--rubric-json`. Keep links out of the questions. The selected questions move from the video pass to one Decision 2 call per available midpoint image, with all selected IDs together. The estimate allows up to 32 extra calls, or 56 with adaptive sampling. It also reserves one Helium batch of up to six stills (16,384 input and 2,048 output tokens). Check this estimate before replacing `--estimate` with `--max-cost` and your approved USD limit.

- Read `ranges[].frame.time_s` for the actual source timestamp and `frame.labels` for the final classifications. When Helium answers a question, its label replaces the initial one. `frame.decision_labels` preserves the initial choices. See `scores` at full detail for the original Decision 2 probabilities. A still cannot establish motion or sound.
- Helium prioritizes uncertain labels when the lower of confidence and chosen-label probability is below 0.90. Without frame questions, it describes ranges already marked `review`. Unresolved candidates beyond the six-frame limit stay under review. See `frame.helium.summary` and `frame.helium.answers`. A value below 0.70, a disagreement or a missing midpoint requires review. Check `hybrid.missing_frames` for gaps. A failed midpoint pass sets `hybrid.frame_error` and preserves completed scores.
- If Helium fails, `hybrid.helium_error` flags the run. The selected ranges require review and retain their Decision 2 evidence. `usage` covers Decision 2, `hybrid.helium` records reported Helium usage, and `hybrid.total_cost_usd` combines them. A `null` total means the cost is unknown.

### Save and recover scores

Local results live beside the video in fingerprinted `*.qa.json` files. Matching video bytes, settings and references reuse a result. `--refresh` starts a new paid run and keeps the old report. Use `--save --project film-ep4` to upload the video and attach its QA to the library. To attach an existing report to an uploaded video without rerunning the model, use the actual sidecar path and source version.

```bash
multix video qa-save "$REPORT" --id "$VIDEO_ID" --version 1
multix video qa-history "$VIDEO_ID" --version 1 --key "$RUN_KEY" --detail full
```

You can also pass a pinned reference or alias. Both commands below read the saved report directly from the library without downloading the video. A local path reads the sidecars next to the file.

```bash
multix video qa-history "multix://media/${VIDEO_ID}@1" --key "$RUN_KEY" --detail full --json
multix video qa-history "@film/take@1" --key "$RUN_KEY" --detail full --json
```

Several QA runs can coexist for a version. Verify the key and source SHA-256 from a second session on the same account. These reports are independent of the single Helium analysis below.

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

Read the built-in instructions through `multix_skills` with `{"action":"read","uri":"skill://multix/video-qa/SKILL.md"}`. For a price check, send the following to `multix_video_qa` with your own library reference.

```json
{
  "op": "judge",
  "video": "multix://media/med_0123456789abcdef0123456789abcdef@1",
  "query": "sets a bag on the bench",
  "options": {
    "hybrid": true,
    "rubric-json": "{\"bag\":{\"type\":\"choice\",\"instructions\":\"Is the bag visible?\",\"criteria\":{\"yes\":\"Visible\",\"no\":\"Absent\",\"unclear\":\"Obscured\"}}}",
    "frame-questions": "bag",
    "detail": "full"
  },
  "estimate": true
}
```

To run within an approved budget, remove `estimate`, set `max_cost_usd` and poll `multix_job_status` if a job is still running. Use `reuse: true` to request an existing result. A successful hosted job saves `video-qa.json` against the library input version. Check `history` after completion. The source must be a library file, and the account needs output storage.

Both REST submission routes use the [REST job format](/guides/rest-api/#run-a-job-and-poll-it) without a `command` field. Put optional files in `inputs.reference` and `inputs.storyboard`. Both MCP and REST take `rubric-json` as a JSON string. Library reads use `library:read`. Saving needs `library:write`. Remote scoring requires both plus `jobs`.

To estimate the same check over REST, replace the video reference below. For a paid run, replace `estimate` with `max_cost_usd` and the approved limit. On HTTP 202, poll `GET /api/v1/jobs/{id}`.

```bash
curl -sS https://multix.zuey.me/api/v1/video/judge \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "inputs": {"video":"multix://media/med_0123456789abcdef0123456789abcdef@1"},
    "options": {
      "action": "sets a bag on the bench",
      "hybrid": true,
      "rubric-json": "{\"bag\":{\"type\":\"choice\",\"instructions\":\"Is the bag visible?\",\"criteria\":{\"yes\":\"Visible\",\"no\":\"Absent\",\"unclear\":\"Obscured\"}}}",
      "frame-questions": "bag",
      "detail": "full"
    },
    "estimate": true
  }'
```

| Task | `multix_video_qa` | REST |
|---|---|---|
| Score a video | `op: "judge"` or `"defects"`, `video`, optional `reference` array and `storyboard` | `POST /api/v1/video/judge` or `/api/v1/video/defects` |
| Compare saved takes | `op: "rank"` or `"salvage"`, optional `id`, `preset`, `project`, `min_seconds`, `top`, `handle_frames`, `planner` | `GET /api/v1/library/video-qa?op=rank` or `?op=salvage` |
| Verify a match | `op: "search"` and `query` containing the previously checked action | `GET /api/v1/library/video-qa?op=search&action=...` |
| Read runs | `op: "history"`, `id`, optional `version`, `key`, `limit`, `detail` | `GET /api/v1/library/assets/{id}/qa` |
| Save a report | `op: "save"`, `id`, `version`, `report` | `PUT /api/v1/library/assets/{id}/qa?version=1` with raw `multix.qa/v1` JSON, up to 256 KiB |

Follow `next_cursor` with `cursor` for more library results. To inspect the separate narrative analysis, use the following routes.

| | MCP | REST |
|---|---|---|
| Search ranges | `multix_library` `segments` (`q`, `verdict`, `min_seconds`, `provider`, `model`, `project`, `id`) | `GET /api/v1/library/segments` |
| Read one analysis | `multix_library` `analysis` (`id`, `version`) | `GET /api/v1/library/assets/{id}/analysis` |
| Keep an analysis | `multix_library_manage` `save_analysis` (`id`, `analysis`) | `PUT /api/v1/library/assets/{id}/analysis` |

An agent that analyzed a video some other way can keep it with
`save_analysis`; `/api/v1/openapi.json` has the shape.

## Where the library keeps analyses

A Cloudflare Worker with the `MULTIX_VIDEO_QA` binding uses D1 for Helium
analyses and versioned Decisions QA reports. Without that binding, including on the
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
