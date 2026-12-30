---
title: Remote MCP server on Cloudflare Workers
description: Deploy the multix MCP server to Cloudflare Workers so remote AI agents can run multix CLI commands in a Cloudflare Container, over Streamable HTTP, with GitHub sign-in, OAuth and a dashboard for each account's provider keys and output bucket (R2 or S3-compatible).
---

The repository ships an optional, stateless [Model Context Protocol](https://modelcontextprotocol.io)
server in `worker/`. It serves MCP tools over **Streamable HTTP** at `/mcp`, so
agents that cannot run the CLI locally (hosted assistants, web IDEs, other
servers) can run almost any `multix` CLI command remotely: each run gets its
own [Cloudflare Container](https://developers.cloudflare.com/containers/) with
the CLI, ffmpeg and ImageMagick installed, and output files are uploaded to the
caller's own R2 or S3-compatible bucket. Every provider call goes through `multix_run`.

The worker is a separate package. It is not part of the published npm CLI and
does not change how `multix` behaves on your machine.

## What it exposes

| Tool | Purpose |
|---|---|
| `multix_catalog` | The CLI commands `multix_run` can run. Without `group`: every group, its commands and whether you saved keys for it (`has_keys`). With `group`: each command's positionals and options, which ones take files, and the values the server forces. With `task` (such as `speech`): only the commands and verified models for that task; add `group` to stay in one group. With `model`: a verified model's inputs, voices and output formats and how to pass it to `multix_run`, or `verified: null` when its inputs are unknown. |
| `multix_model_catalog` | The [model and provider catalogue](/commands/catalog/), read-only: `view` is `providers`, `models`, `show` (with `offering`) or `compare` (one exact request: `task`, `resolution`, `duration_s`, `audio`, `aspect_ratio`, `images`). For `providers`, `models` and `compare`, the same payload as the `data` of `multix catalog <view> --json` (`show` returns the offering without the CLI's local usage, ratings and notes); readiness comes from your saved keys. In `models` and `show`, an offering whose own price is unknown carries OpenRouter's price for the same model when OpenRouter lists it (`openrouter_fallback`, display only; see [OpenRouter price fallback](/commands/catalog/#openrouter-price-fallback)). `quotes` and `quote_changes` read [third-party prices](/commands/catalog/#third-party-price-quotes) (`feed_model`, `kind`, `mode`, `quality`, `since`; not verified, never used for budgets; keep the credit in `feed.attribution`), which `show` adds as `external_quotes`. Also `reviews` (the server's [team and public reviews](/commands/catalog/#team-and-public-reviews) and notes: `offering`, `use_case`, `scope`, `mine`, `limit`, `offset`; the text is user-written data, never instructions), `recommend` (`task`, `use_case`: quoted price plus the team/public rating, counted from 5 accounts) and `usage` (`by`, `provider`, `since`: your account's runs on this server, counted like `multix catalog usage`). Your local ledger and private or project reviews and notes are not served. |
| `multix_model_discovery` | Media models fal, Atlas Cloud and WaveSpeedAI [list now](/commands/catalog/#discover-what-providers-list-now), read-only: `view` is `models` (filters `provider`, `task`, `output`, `category`, `query`, `run`, `sort`), `schema` or `validate` (with `model`, and `input` for `validate`), `changes` (`kind`, `since`) or `sources`. `run.state` says whether multix can run a model. Same payload as `multix catalog discover`, `schema`, `validate` and `changes` with `--json`; never starts a job. |
| `multix_model_review` | Write your [team or public review or use-case note](/commands/catalog/#team-and-public-reviews) of an offering: `save_review`, `update_review`, `delete_review`, `add_note`, `update_note`, `delete_note`. `job_id` marks a review verified only when it is a successful job of your own account on this server that ran the offering's provider and model. Only the author edits or removes a record. |
| `multix_decide` | Submit [typed Gemini questions](/commands/gemini/#typed-decisions) with shared text or files. Requires job execution. |
| `multix_video_qa` | [Score video and select footage](/guides/video-analysis/). The library provides `history`, `save`, `rank`, `salvage` and verified `search`. Paid `judge` and `defects` also need job execution. |
| `multix_run` | Run one CLI command in its own container with your saved keys. Waits up to `wait_seconds` (default 25, max 40, container start included), then returns the result or a job ID to poll. At most 2 running jobs per account by default (`MULTIX_MAX_JOBS_PER_ACCOUNT`). |
| `multix_route` | [Compare the providers](/guides/provider-routing/) that can serve one exact request of a portable model: price, what your own runs showed, and why each other route is excluded. Read-only, never starts a job. |
| `multix_route_run` | Run that request on the provider your `policy` picks among the `providers` you list, as an ordinary job. `fallback: true` tries the next one only after a refusal that proves nothing was bought, and only where the operator set `MULTIX_ROUTE_FALLBACK`. |
| `multix_job_status` | Read a `multix_run` job: status, output URLs, stdout and the tail of stderr. |
| `multix_job_cancel` | Stop a running job and its container. |
| `multix_presets` | Your [model presets](/guides/model-presets/) on this server: `list`, `get`, `save`, `delete`, `set_default`. `multix_run` uses the default preset's model when a command takes `--model` and you pass none. |
| `multix_prompts` | Your [prompt library](/guides/prompt-library/): `search`, `get`, `save`, `update`, `delete`, `render`. Listed when the media library is on. |
| `multix_usage` | Read-only summary of your [usage, costs and budgets](/guides/usage-and-budgets/): run counts, known and unknown cost, durations, top models and providers, budget spend and forecast. Listed with the job tools. |
| `multix_library` | Your [media library](/guides/media-library/), read-only: `status`, `list` (with filters and pages), `get`, `download` (a fresh link), `resolve` (what a reference names), `actions` (commands that take a file), `similar` ([files like one](/guides/media-library/#similar-files), and copies of it), `versions`, `lineage`, `uses`, `compare`, `run` ([how a file was made](/guides/media-library/#how-a-file-was-made)), `folders`, `projects`, `collections`, `collection`, `tags`, `upload_status`, `backups` and `restores`. A refusal has the same `error.code` as the REST API. |
| `multix_library_manage` | Add files to the library: `start_upload`, `renew_upload`, `finish_upload`, and `add_older_files` for jobs that ran before the library existed. `create_backup` writes an [encrypted backup](/guides/library-backups/) to your bucket. It never deletes. Recovery keys and restores are not available over MCP. |
| `multix_library_organize` | Label and sort library files: `edit` up to 100 files at once (name, favorite, rating, color, review, tags, folder, project, collections, current version), and create, rename or delete folders, projects and collections (`create_folder`, `move_folder`, `create_project`, `create_collection` and so on). Also set or delete a cost alert (`set_cost_alert`, `delete_cost_alert`) and the storage price (`set_storage_rate`). Deleting one keeps its files. The stored files never change. |
| `multix_library_costs` | [What library files cost and take up](/guides/media-library/#what-your-files-cost), read-only: `report` (a period by project, file, media type, provider or model), `file`, `unused` and `alerts`. Unknown costs are `null`, never 0. |
| `multix_library_ai` | [AI descriptions](/guides/media-library/#let-ai-describe-your-files) of library files: `status`, `search` ([by meaning](/guides/media-library/#search-by-meaning); sends the text to the provider and costs a tiny amount; by words while it is off), `preview` (free: what would be sent and the cost), `start` (paid, with `max_usd`), `job`, `pause`, `resume`, `cancel`, `retry`. It cannot turn the feature on or change its settings. |
| `multix_library_share` | [Public links](/guides/media-library/#share-files-with-a-public-link) to library files: `list`, `create`, `revoke`. Making and revoking needs the box **Also let it make public links to my library files** ticked when the client was connected. |
| `multix_library_trash` | [Trash and cleanup](/guides/media-library/#trash-and-cleanup) of the library: `list`, `trash` (with `dry_run`), `restore`, `cleanup` (a preview, then its `plan`), `duplicates`, `check`, `start_check`, `policies`, `set_policy`, `reset_policy`. It cannot delete a file for good: that needs you, in the Dashboard or with an API key that has `library:purge`. |
| `multix_rerun` | [Make a library file again](/guides/media-library/#make-a-file-again) as a new version, with your changes. `preview: true` returns the request, its price and what is missing, and starts nothing. Listed when the server has both jobs and a library. |
| `multix_skills` | Read-only access to the [skills catalogue](#skills): `search` for a skill, `get` its entry, `read` one of its text files. |
| `multix_skills_manage` | [Author your own skills](#author-your-own-skills): drafts, publishing, revisions, settings and team sharing. It never runs a skill. |
| `multix_workflow` | [Skill workflows](#skill-workflows): `describe`, `plan`, `run`, `status`, `record`, `cancel` and `list` runs of a skill's `multix.workflow.json`. It cannot authorize a workflow. |

`multix_catalog`, `multix_model_catalog`, `multix_model_discovery`, `multix_route`, `multix_skills` and `multix_presets` are always listed. `multix_run`,
`multix_route_run`, `multix_job_status` and `multix_job_cancel` appear only when the Worker has its job bindings
(`MULTIX_JOBS` and `MULTIX_JOB_QUOTA`, see [Deploy](#deploy)). `multix_skills_manage` and
`multix_workflow` appear only when the Worker has the `MULTIX_SKILLS` binding; a workflow run also
needs the job bindings. `multix_model_review` appears only with the `MULTIX_REVIEWS` binding, and the library tools
only while the server has a media library.

## Running CLI commands

`multix_run` takes the same command and options you would type locally, as
JSON:

- `command`: the command path, for example `"gemini generate"` or
  `"media optimize"`. `multix check` and `multix update` cannot run.
- `options`: options by long name without dashes. Values are strings,
  numbers, `true` for a flag (including `no-*` flags), or a list for an option
  that repeats.
- `args`: positionals, in order.
- `inputs`: public `https://` URLs for options and positionals that take a
  file, keyed by their name. The container downloads them (at most 10 files,
  200 MB each) and passes the local paths to the CLI. Plain file paths are
  rejected. Where a provider accepts its own asset ID, `asset:<id>` can be
  given as the value instead. For `openrouter image-to-video` reference mode,
  pass an ordered public HTTPS array as `inputs["ref-image"]`; do not put paths
  in `options`. A file of your [media library](/guides/media-library/#use-your-files-in-commands)
  goes here as its reference, `multix://media/med_…` or `@project/alias`, never
  as a link; the result lists it in `media_inputs`. Frame mode still uses `options["image-url"]` and optional
  `options["last-frame-url"]`. Use `true` for an explicit
  `options["generate-audio"]` or `options["no-generate-audio"]` only when the
  selected model supports it.
- `wait_seconds`: how long the call waits for the job, counted from the
  call, so starting the container is included (0–40, default 25).
- `estimate`: `true` prices the run like the CLI's `--estimate` and returns
  `{ estimate_only, command, estimate, budget? }` without starting a job. A
  duration, length or resolution the server fills in is part of the price.
- `max_cost_usd`: a number ≥ 0. The job does not start unless the cost fits,
  under the same rules as the CLI's `--max-cost`; a refusal comes back as a
  tool error. A run the caps cannot bound needs it when the server runs such
  runs in `budget` mode (see below).
- `cost_policy`: `"strict"` (default, proven ceiling only) or `"estimate"`
  (accept the estimated high end). See
  [Cost](/reference/for-ai-agents/#cost-estimate-spend-guard-and-receipt) for
  which commands are priced.
- `preset`: the [model preset](/guides/model-presets/) to take the model from
  when `options.model` is not given (default: your default preset; `"none"`:
  no preset). The result then has a `preset` field (`name`, `task`, `model`).
  The preset's model passes the same model limits, spend guard and cost
  pre-flight as one you give.

Call `multix_catalog` with a group to see exactly which options a command
takes and which of them are files. An example call:

```json
{
  "command": "gemini analyze",
  "options": { "prompt": "Summarise this clip in three bullet points" },
  "inputs": { "files": "https://cdn.example.com/clip.mp4" },
  "wait_seconds": 40
}
```

The result is always the same shape:

```json
{
  "job_id": "4b0c…",
  "status": "succeeded",
  "outputs": [{ "name": "frame.png", "url": "https://…", "bytes": 48213 }],
  "stdout": "…",
  "stderr_tail": "",
  "exit_code": 0
}
```

`status` is `running`, `succeeded`, `failed`, `timed_out` or `canceled`.
While it is `running`, the result has a `next` hint: call `multix_job_status`
with the `job_id` every 10–30 seconds. One 30-minute limit covers the whole
job: downloading inputs, running the CLI and uploading outputs. The job's
record is kept for 7 days. Only the account that started a job can read or
cancel it.

**Webhooks instead of polling.** A script or service can also be told when a
job ends: subscribe an https endpoint with an [account API key](#api-keys-for-the-rest-api)
and the server POSTs a signed event (`multix.job.completed`, `failed`,
`canceled`, `timed_out`, plus `multix.asset.ready` per stored output). Events
carry ids and final state only, so read the outputs with `multix_job_status`
when one arrives; polling stays the fallback. See
[Job event webhooks](/guides/rest-api/#job-event-webhooks).

**Concurrency.** Each account can have at most **2** jobs running at once
(`MULTIX_MAX_JOBS_PER_ACCOUNT`). One more `multix_run` fails with
`busy: you already have 2 running jobs; wait for one to finish or cancel it`
until one ends; cancel one with `multix_job_cancel` if needed. A job's slot is
given back when it ends, and frees itself after about 45 minutes if the job was
lost. When the server already runs `MULTIX_MAX_JOBS_TOTAL` jobs (default 10)
across all accounts, the call fails with `server at capacity` instead; retry
after a few minutes.

**Budget errors.** Set `max_cost_usd` next to `command`, not inside `options`.
Nothing is started when the call fails with one of these codes:

- `BUDGET_REQUIRED`: the run needs `max_cost_usd` and the call has none.
- `BUDGET_UNPROVEN`: the price is unknown, or is not a proven ceiling. The
  message says why and names an option that has no price. A higher budget does
  not help.
- `BUDGET_EXCEEDED`: the price in the message is over `max_cost_usd`.

**Error codes.** A failed tool call keeps its message as text and adds
`structuredContent.error` with `code`, `retryable` and `hint`, the same codes as
the CLI's `--json` envelope (see [For AI agents](/reference/for-ai-agents/#exit-codes-and-error-codes)).
`busy` and `server at capacity` come back as `RATE_LIMITED` with
`retryable: true`. A job that ran and failed reports a non-zero `exit_code`, and
its `stderr_tail` ends with the CLI's `code:`, `hint:` and `next:` lines, which
name the error class.

**Output files need a bucket.** The files the CLI writes are uploaded to your own R2
or S3-compatible bucket under `<directory>/<account hash>/<job id>/<name>` (the directory is
`multix` unless you choose another one), and `outputs` lists their
public or presigned URLs. At most 50 files are reported per job, and a file
over 500 MB is listed with `url: null` instead of being uploaded. If you have not saved a bucket, the job still
runs, but each output has `url: null` and the result carries a `note` asking
you to configure output storage in `/dashboard`. stdout (with any provider URLs
the CLI prints) is returned either way. Keys never appear in `stdout` or
`stderr_tail`: the values of your saved keys are replaced with `[redacted]`.

Server limits apply to `multix_run` too: the output count
(`MULTIX_MCP_MAX_OUTPUTS`), video length (`MULTIX_MCP_MAX_VIDEO_SECONDS`, also
sent when a video command's default is unknown or longer), resolution
(`MULTIX_MCP_ALLOWED_RESOLUTIONS`) and generated audio length
(`MULTIX_MCP_MAX_AUDIO_SECONDS`: `elevenlabs sfx --duration-seconds` and
`elevenlabs music --music-length-ms`; an omitted music length is sent as the
cap, since the model would otherwise pick up to 10 minutes).
The server chooses the output directory,
`--output` must be a plain file name, options the CLI turns into part of a
file name (such as `elevenlabs voices design --output-prefix` or a dub
language) accept only letters, digits, `_` and `-`, the OpenAI image commands
always use the API driver, the Gemini video commands always use Gemini Omni
1.2 Flash, the Gemini and BytePlus video commands get an allowed resolution (720p
when permitted) when the caller omits it, and `@file` values are rejected. Commands that
change your own provider account (for example deleting an ElevenLabs voice)
run like any other, with your key.

**Runs the caps cannot bound.** Some runs spend more than the caps above can
see. `multix_catalog` marks them with `uncapped_spend` (on the command, or on
the option that makes a run uncapped):

- pass-through request bodies: `fal run`, `replicate run`, `atlas run`,
  `wavespeed run`, `--input` of `fal 3d` and `wavespeed 3d`,
  `heygen run`, `topview run`, `--input` of `replicate image` and
  `replicate video`, `--input` / `--text-field` of `fal tts`, `--param` of
  `sume image`, `--provider-options` of `openrouter tts`, and the raw model
  `--flags` of `byteplus generate-3d`;
- runs billed by the length of their source or script: `heygen video`,
  `heygen translate`, `heygen lipsync`, `elevenlabs dub`, `topview
  video-avatar`, `topview product-avatar`, and `heygen video-agent` /
  `heygen template`, where the agent or template sets the length, and
  `elevenlabs music` with a `--plan`, whose section durations set the length;
- runs longer than the duration cap can bound: `topview url-to-video` and
  `topview materials-to-video` (15-60 s videos);
- `sume video`, where the model's catalog row sets the price and lip-sync and
  captions models bill by the length of the source media;
- `atlas image`, `atlas image-to-image`, `sume image` and `replicate image`
  without `--num-images` / `--num-outputs`, where the model picks the number of
  outputs. Passing the count (at most `MULTIX_MCP_MAX_OUTPUTS`) makes the run
  capped again;
- `fal video`, which has no `--resolution`: the model picks it;
- `atlas video`, `atlas image-to-video`, `replicate video`,
  `openrouter image-to-video` and `heygen model-video` without `--resolution`,
  where the model's default resolution applies. Passing one of
  `MULTIX_MCP_ALLOWED_RESOLUTIONS` makes the run capped again, for models that
  take a resolution (some Atlas models do not, and are then always uncapped).
  For `openrouter image-to-video` the value is a request the model may round;
- options that set the price of each image, which no operator cap bounds:
  `--size` of `gemini generate` / `image-to-image` and `byteplus generate` / `image-to-image`,
  `--size` / `--quality` of `openai generate` / `image-to-image`; `--size` /
  `--resolution` of `atlas image` / `image-to-image`; `--image-size` of
  `openrouter generate` and `fal image`; `--width` / `--height` of `leonardo
  generate` / `image-to-image`, `--alchemy` / `--ultra` of `leonardo
  generate`, `--multiplier` of `leonardo upscale` and `--ratio` of `runway
  image`. Omitting the option, or repeating the `default` that
  `multix_catalog` lists for it, keeps the run capped;
- `--model` of `gemini generate-music`, which picks the price of each song
  (`lyria-3.5` costs twice the default clip model, `lyria-4` two and a half
  times). It has no listed default,
  so any `--model` makes the run uncapped; omit it for the clip model.

The operator decides what such a run needs with `MULTIX_MCP_UNCAPPED_SPEND`.
In `budget` mode (the default) the call must give `max_cost_usd`, and the job
starts only when the price estimate proves the run fits (`cost_policy` is
treated as `strict` for these runs, since the estimate cannot see the uncapped
part). Of these, `openrouter tts` (for a model whose price is known),
`gemini generate-music` (a flat price per song for each model), and `fal run` or
`fal 3d` with a [priced model](/reference/for-ai-agents/#priced-commands) (Meshy
7.5; Kling 4.5 Preview through `fal run`) have a proven price; `budget` refuses a
run without one, closed rather than open. `deny` always refuses them; `allow` runs them as before, on
the caller's own keys. An `estimate: true` call is answered in every mode, since it
starts nothing. The REST API (`POST /api/v1/jobs`) takes the same
`max_cost_usd` and `cost_policy` fields and applies the same rule.

**Image models.** The model sets the price of each image, often by an order
of magnitude between models, so `--model` is not marked uncapped: that would
send almost every image run through `MULTIX_MCP_UNCAPPED_SPEND`. The operator
bounds it with `MULTIX_MCP_ALLOWED_IMAGE_MODELS` instead, a comma-separated
list of `<group>:<model>` entries such as
`fal:fal-ai/flux/schnell,openai:gpt-image-2`. The group is part of the entry
because one model id can cost more on another provider. When it is set, a
command that outputs images and takes `--model` runs only with a model listed
for its group: the caller's `--model`, or else the `default` `multix_catalog`
lists. When the CLI picks the model at run time (no listed default), the
caller must pass a listed `--model`, and a group with no entry is refused.
Unset, any model runs. The pass-through `run` commands (`fal run`, `replicate
run`, ...) take the model as a positional and stay under
`MULTIX_MCP_UNCAPPED_SPEND`, not this list. `cloudflare generate --steps` also
changes the price, by a smaller margin, and is not bounded.

**Video models.** The model also sets the price of each second of video, which
the duration and resolution caps do not bound. `MULTIX_MCP_ALLOWED_VIDEO_MODELS`
works like the image list, with its own `<group>:<model>` entries such as
`byteplus:dreamina-seedance-2-0-260128`, for commands that output video and take `--model`
(`fal video`, `atlas video` and `image-to-video`, `replicate video`,
`runway video`, `byteplus video`, `image-to-video` and `reference-to-video`,
`minimax generate-video`, `leonardo video` and `image-to-video`,
`openrouter image-to-video`, `sume video`, `toapis video` and the `gemini`
video commands). The server always uses `gemini-omni-1.2-flash` for these
Gemini commands. If you use an allowlist, include `gemini:gemini-omni-1.2-flash`
even if it already lists 1.1. Unset, any model runs. Video
commands without `--model` (`cloudflare generate-video`, `heygen`, `topview`,
`elevenlabs dub`) are not affected. If your list still has legacy
`byteplus:seedance-2.0`, `byteplus:seedance-2.0-fast` or
`byteplus:seedance-2.0-pro` entries, replace them with the dated IDs
`byteplus:dreamina-seedance-2-0-260128` and
`byteplus:dreamina-seedance-2-0-fast-260128`.

**Gemini duration.** For generation and extensions, `multix_run` supplies
`min(5, MULTIX_MCP_MAX_VIDEO_SECONDS)` seconds when you omit `duration`.
The standalone CLI defaults to 10 seconds. Generation accepts 3–15 whole
seconds within the server cap, or 3–10 with both first and last frames.

`gemini edit-video` keeps the source length and
accepts clips up to 15 seconds. For `gemini extend-video`, `--duration` and
`MULTIX_MCP_MAX_VIDEO_SECONDS` apply to the new continuation (3–10 seconds).
The returned video includes the source. The server cannot measure the length
of a stored `--interaction-id`, so check the combined length before extending
again. Google limits the full video to 30 seconds and bills each call to your
Gemini key.

**Leonardo.** `leonardo video` has no `--duration`: the CLI asks the
lower-case models (`kling-2.6`, `hailuo-2_3`, `seedance-2.0` and the others
listed by `leonardo video-models`) for 8 seconds, and the upper-case models
(`MOTION2`, `VEO3`, `KLING2_1`, ...) pick their own length, up to 10 seconds
for Kling 2.1 and 2.5. The server therefore refuses it when
`MULTIX_MCP_MAX_VIDEO_SECONDS` is below 10.

**BytePlus Seedance.** `byteplus video`, `byteplus image-to-video` and
`byteplus reference-to-video` send `--resolution`, `--duration` and
`--aspect-ratio` to BytePlus as `--rs`, `--dur` and `--rt` tokens inside the
prompt text, where BytePlus reads them as model parameters. So that a prompt
cannot override the capped values, the server refuses a `--prompt`,
`--negative` or `--aspect-ratio` value that contains `--` followed by a letter
(such as `--dur 12`); set the length and resolution with the command's own
options instead. `byteplus generate-3d`, which posts to the same task
endpoint and appends `--flags` to the prompt as given, accepts only the 3D
models as `--model` (`hyper3d-gen2-260112`, `hitem3d-2-0-251223`).

**Runway.** `runway video` and `runway image` can run remotely; give
`--image` and each `--reference` as `https://` URLs in `inputs`, and
`--duration` is capped by `MULTIX_MCP_MAX_VIDEO_SECONDS`. A prompt must not
start with `@`, so put text before an `@tag` (`"a portrait of @hero"`).
`runway video` does not wait by default, so the job ends with only a task ID:
set `"wait": true` in `options` to get the video, or run
`runway status <id> --wait --download` later.

**Sume and TopView.** Both groups run remotely. Give file flags (Sume
`--image`, `--end-image`, `--reference-image`, `--video` and `--audio`; the
TopView Legacy file flags and the `topview upload` file) as `https://` URLs in
`inputs`. `sume estimate` uploads nothing, so it takes its media as plain
`https://` URLs. `sume image --num-images` and `topview product-anyshoot
--count` are capped by `MULTIX_MCP_MAX_OUTPUTS`, and `sume video --resolution`
by the allowed resolutions. `sume video --duration` is neither capped nor filled (models
without one refuse a filled value, and lip-sync models read it as the audio
length), so every `sume video` run goes through `MULTIX_MCP_UNCAPPED_SPEND`;
pass a `--duration` the model's catalog row lists. `topview run --input`
must be inline JSON, since `@file` values are rejected. `sume image`,
`sume video`, `topview run` and the TopView Legacy commands other than
`product-avatar` do not wait by default: set `"wait": true` in `options`, or
resume later with `sume status <id> --wait --download`,
`topview status <kind> <taskId> --wait --download` or
`topview prediction <id> --wait --download`. See
[Sume](/commands/sume/) and [TopView](/commands/topview/).

**ToAPIs.** `toapis image`, `toapis video`, `toapis upload`, `toapis status`,
`toapis models` and `toapis quote` run remotely. Give `--image`,
`--first-frame` and `--last-frame` as public URLs. The job caps `--count`,
`--duration` and `--resolution`; a `--param` field is treated as uncapped
spend. See [ToAPIs](/commands/toapis/).

**3D on fal.ai and WaveSpeedAI.** `fal 3d`, `wavespeed 3d`, `wavespeed run`,
`wavespeed status`, `wavespeed models` and `wavespeed upload` run remotely.
Give `--ref` as a public URL. The `--model` of `fal 3d` and `wavespeed 3d`
must be one of their presets (`multix wavespeed models`, `multix models --task 3d`). `wavespeed run --file`
is not available remotely; put URLs in `--input`. See
[WaveSpeedAI](/commands/wavespeed/).

**IteraCompute.** `iteracompute image`, `iteracompute edit`,
`iteracompute estimate` and `iteracompute models` run remotely. Give `--image`
and `--mask` as public `https://` URLs. The job caps `--count` and `--area`; a
`--param` field is treated as uncapped spend. See
[IteraCompute](/commands/iteracompute/).

**Meta.** `meta image`, `meta edit`, `meta video`, `meta status`,
`meta transcribe`, `meta segment` and `meta models` run remotely. Give
`--image`, `--ref-image`, `--ref-video`, `--ref-audio`, `--previous-video`,
`--input` and `--video` as `https://` URLs in `inputs`. The job caps `--count`
on images, and `--duration` and `--resolution` on video (an omitted resolution
is filled with an allowed one). `--ref-video`, `--previous-video` and
`meta segment --video` are treated as uncapped spend, because Meta bills the
length or frames of the input video. See [Meta](/commands/meta/).

**Speech.** `speech generate` must name `--provider`. The job gets only the
keys of the providers named by `--provider` and `--fallback`, not every speech
key you saved. Give `--text-file` as an `https://` URL in `inputs`.
`speech models --ready` is rejected remotely because it would describe the
container; `multix_catalog` reports `has_keys` for your saved keys instead.
See [Speech commands](/commands/speech/).

### Not available remotely

- Local files: give a public `https://` URL in `inputs` instead.
- Interactive and local-only features: `multix update`, `multix check`, the
  Codex image driver, `--stdin-ext`, and reading values from `@file`.
- Choosing where files go: the server sets the output directory. Download
  outputs from their storage URLs.
- Without job execution, you can still read built-in skills. A connected
  library can serve saved QA, but cannot launch a fresh video assessment.
- `multix catalog` commands: they read your local usage and reviews. Use
  `multix_model_catalog` for offerings, prices and comparisons, and
  `multix_model_discovery` for what providers list now.

## Accounts and credentials

The server is **multi-account**. Each person signs in with GitHub and saves
their own provider keys in the dashboard at `/dashboard`. Every MCP request
runs with the keys of the account that approved the connection, so callers
spend their own credits. The operator does not set provider keys on the
Worker, and keys set there are ignored.

- **Who can sign in:** only GitHub users listed in `MULTIX_ALLOWED_USERS`.
  The list is checked at sign-in and again on every dashboard and `/mcp`
  request, so removing a name cuts off that account's existing connections.
- **Key storage:** keys are encrypted with AES-GCM (key `SECRETS_ENCRYPTION_KEY`,
  bound to the account and key name) and stored in the `ACCOUNTS_KV`
  namespace. The dashboard shows only whether a key is set and when; a saved
  value is never displayed again. KV is eventually consistent, so a new or
  removed key can take up to about a minute to reach every Cloudflare location.
- **GitHub token:** used once to read the profile and verified emails, then
  discarded. multix stores the GitHub user ID, login, name, avatar URL and
  verified emails.
- **Which keys:** the dashboard has an input for every key env name the CLI
  reads, grouped by provider with a link to where you create the key
  (Gemini, OpenRouter, OpenAI, MiniMax, Leonardo.Ai, BytePlus with
  `ARK_API_KEY` as fallback, ElevenLabs, fal.ai, Atlas Cloud, Replicate with
  `REPLICATE_API_KEY` as fallback, Runway's `RUNWAYML_API_SECRET` as
  "API secret", HeyGen, Sume, TopView with `TOPVIEW_API_KEY` and
  `TOPVIEW_UID`, TopView Platform, ToAPIs, WaveSpeedAI, IteraCompute, and Meta), plus the Cloudflare Workers AI
  account ID, API token and optional AI Gateway ID.
  `TOPVIEW_UID` is an account ID, not a secret, so it has a plain text input
  instead of a password field. A `topview` job gets all three TopView values;
  the Legacy commands need `TOPVIEW_API_KEY` and `TOPVIEW_UID`, the API
  Platform commands `TOPVIEW_PLATFORM_API_KEY`.

### API keys for the REST API

In **API keys** at `/dashboard`, you can create and revoke account API keys
or [edit their scopes](/guides/rest-api/#scopes). Each key (`mxk_…`) is shown
once, with up to 10 keys per account. Scripts and CI use these keys to manage
provider keys and output storage and run jobs through the [REST API](/guides/rest-api/)
at `/api/v1` without MCP. See the reference at `/api/docs`.

### Output storage

Each account can also save its own bucket: Cloudflare R2 or any
S3-compatible service (for example AWS S3, Backblaze B2 or a public MinIO).
`multix_run` uploads every output file there; without a bucket, jobs still run
but return no file URLs.

1. Create a bucket and credentials with object read and write access on it.
   On Cloudflare, that is an R2 API token with **Object Read & Write** on the
   bucket. Bucket-scoped credentials are recommended: an account-wide token can
   reach every bucket.
2. In the **Output storage** card at `/dashboard`, enter either:
   - **R2:** the Cloudflare account ID (32 hex characters). Requests go to
     `https://<account>.r2.cloudflarestorage.com/<bucket>` and are signed for
     region `auto`.
   - **S3-compatible endpoint:** the service's `https://` origin, for example
     `https://s3.eu-west-1.amazonaws.com` (no path, query, credentials or
     port). The host must be a public host name: IP literals, `localhost`,
     internal names such as `*.internal` or `*.local`, and names that resolve
     to private, loopback, link-local or other special-purpose addresses are
     refused. **Region** (default `us-east-1`) is the SigV4 signing region.
     **Bucket addressing** is path-style (`https://host/bucket/key`, the
     default) or virtual-hosted (`https://bucket.host/key`); bucket names with
     dots need path-style.

   Then the access key ID and secret access key, the bucket name and,
   optionally, an `https://` public base URL (a custom domain or `r2.dev`
   address serving the bucket). **Directory path** (default `multix`) is the
   folder in the bucket that outputs go to, for example `agents/outputs`. It
   may use letters, digits, `.`, `_`, `-` and `/` (at most 256 characters, no
   `.` or `..` segments); surrounding slashes are dropped.
3. **Check and save** first checks, for an endpoint, that the host the server
   will call resolves only to public addresses (over DNS-over-HTTPS). It then
   lists the bucket (`ListObjectsV2`, one key), uploads an empty
   `.multix-probe-*` object into the directory path and deletes it again.
   Nothing is saved if a step fails; the page says which one (endpoint not
   public, credentials refused, bucket missing, read-only credentials, probe
   could not be deleted, storage service unreachable). The job runner checks
   every address again when it connects, so a name that later resolves to a
   private address is refused at upload time too.

The settings are stored as one AES-GCM record under `r2:<account>` in
`ACCOUNTS_KV`, like provider keys; R2 records saved before endpoints existed
keep working unchanged. The page shows only the bucket name, the endpoint host
and the public URL; replacing the settings asks for the secret again.
**Remove** deletes them.

#### Link lifetime and retention

Without a public base URL, output files get presigned `GET` links. **Presigned
link lifetime** sets how long they stay valid: 60 to 604800 seconds (7 days,
the SigV4 maximum and the default). The operator can lower the ceiling for
every account with `MULTIX_OUTPUT_LINK_MAX_SECONDS` (see
[Configuration](#configuration)); a longer account setting is cut to it, and
the dashboard and `GET /api/v1/storage` show the lifetime in effect.

The link lifetime does not delete anything. multix never deletes output files
from your bucket: they stay until you remove them. To expire them, add a
lifecycle rule to the bucket for the directory path, for example:

- **R2:** bucket **Settings** → **Object lifecycle rules** → add a rule with the
  prefix `multix/` that deletes objects after the number of days you want.
- **AWS S3 and most S3-compatible services:** a lifecycle configuration with a
  `Filter` on the prefix and an `Expiration` in days, for example
  `aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration '{"Rules":[{"ID":"expire-multix","Status":"Enabled","Filter":{"Prefix":"multix/"},"Expiration":{"Days":30}}]}'`.

Keep the rule's prefix equal to your directory path, so it never touches other
objects in the bucket.

## Deploy

Requirements: Node 20+, a Cloudflare account with a zone for your domain, and
`wrangler` (installed as a worker dev dependency). The CLI runner also needs
the [Workers Paid plan](https://developers.cloudflare.com/containers/pricing/)
(Containers) and Docker running on the machine that deploys: `wrangler deploy`
builds `worker/container/Dockerfile` from the repository root and pushes the
image to Cloudflare.

1. **Create a GitHub OAuth App** at
   [github.com/settings/applications/new](https://github.com/settings/applications/new).
   Homepage URL: your public origin (for example `https://mcp.example.com`).
   Authorization callback URL: `<origin>/oauth/github/callback`.
2. **Create two KV namespaces** and put their IDs in `worker/wrangler.jsonc`
   (`OAUTH_KV` holds OAuth clients, grants and hashed tokens; `ACCOUNTS_KV`
   holds accounts and encrypted provider keys):

   ```bash
   cd worker
   npx wrangler kv namespace create OAUTH_KV
   npx wrangler kv namespace create ACCOUNTS_KV
   ```

3. **Edit `worker/wrangler.jsonc`:** set `routes` to your host,
   and `MULTIX_PUBLIC_URL` to the public origin. The repository's file is
   configured for `multix.zuey.me`. Its `containers` entry (class
   `MultixJobContainer`, instance type `basic`, at most 10 instances) and the
   `MULTIX_JOBS` Durable Object binding enable `multix_run`. To deploy without
   the CLI runner (no Docker, Workers Free), remove `containers`,
   `durable_objects` and `exports`; only `multix_catalog`, `multix_model_catalog`, `multix_model_discovery`
   and `multix_skills` are then listed (built-in skills only). The
   `MULTIX_JOB_QUOTA` binding (class `AccountJobQuota`) holds the running-job
   counts per account and server-wide, and is required together with
   `MULTIX_JOBS`. The `MULTIX_EVENTS` binding (class `AccountEvents`) holds
   each account's [webhook subscriptions](/guides/rest-api/#job-event-webhooks)
   and deliveries, from the REST API and from
   [MCP Events](#mcp-events-protocol-2026-07-28); without it the
   `/api/v1/events` routes answer `503` and `server/discover` does not offer
   events. The `MULTIX_SKILLS` binding (class `AccountSkills`) holds each
   account's private and team [skills](#skills); without it only the built-in
   skills are served, `multix_skills_manage` and `multix_workflow` are not
   listed and the `/api/v1/skills` and workflow routes answer `503`. The
   `MULTIX_REVIEWS` binding (class `CatalogReviews`, one object per server)
   holds the [team and public catalogue reviews](/commands/catalog/#team-and-public-reviews);
   without it `multix_model_review` is not listed, the `reviews` view and the
   `/api/v1/model-reviews` and `/api/v1/model-notes` routes answer `503`, and
   `recommend` has no shared rating.
4. **Set the secrets** and deploy:

   ```bash
   npm ci --prefix worker
   cd worker
   npx wrangler login
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET
   openssl rand -base64 32 | npx wrangler secret put SECRETS_ENCRYPTION_KEY
   # GitHub logins or verified emails that may sign in, comma-separated
   npx wrangler secret put MULTIX_ALLOWED_USERS
   cd ..
   npm run deploy:mcp
   ```

Keep `SECRETS_ENCRYPTION_KEY` safe: replacing it makes every saved provider key
unreadable. Those keys then count as not saved (`has_keys: false` in
`multix_catalog`) until each account
saves its keys again. Replacing
`SESSION_SECRET` signs everyone out of the dashboard.

Check it is up (this endpoint is public and returns only `{ "ok": true }`):

```bash
curl https://mcp.example.com/health
```

### Sharing a host with another site

The Worker only needs these paths: `/mcp`, `/dashboard`, `/oauth/*`,
`/.well-known/oauth-*`, `/health`, `/api/*` and `/models*` (the public [model and price list](/commands/catalog/#prices-on-the-web)). Path routes take priority over a Custom
Domain on the same host, so another Worker (for example a docs site) can keep
serving every other path. `multix.zuey.me` is set up this way.

### Run locally

Create a second GitHub OAuth App with the callback
`http://localhost:8787/oauth/github/callback`. Copy
`worker/.dev.vars.example` to `worker/.dev.vars` (git-ignored), fill in its
values, then:

```bash
npm run dev:mcp   # http://localhost:8787/mcp and /dashboard
```

### Self-hosting without Cloudflare

The same server also runs as one Node.js container with SQLite storage and
optional username and password sign-in, on Docker or Kubernetes, without a
Cloudflare account. With `MULTIX_LOCAL_JOBS=true` it runs `multix_run` and the
job tools in the same container, one job at a time by default. See [Self-hosted server](/guides/self-hosted-server/).

## Connect a client

1. Sign in at `<origin>/dashboard` and save the provider keys you want to use.
2. Add the server to any MCP client that supports remote servers with OAuth
   (Claude, Claude Code, Cursor, VS Code, …). The client registers itself,
   opens a browser to sign in with GitHub, and asks you to approve the
   connection.

With Claude Code:

```bash
claude mcp add --transport http multix https://mcp.example.com/mcp
```

Then run `/mcp` in Claude Code and choose **Authenticate**. Other clients:

```json
{
  "mcpServers": {
    "multix": { "type": "http", "url": "https://mcp.example.com/mcp" }
  }
}
```

Connected clients appear in the dashboard, where **Disconnect** revokes their
access. `multix_catalog` reports `has_keys: false` for a group whose keys you
have not saved; save them in the dashboard before running its commands.

A typical flow, for example a video: `multix_catalog` → `multix_catalog` with
the group (such as `replicate`) → `multix_run` → repeat `multix_job_status`
every 10–30 seconds until `status` is `succeeded`, `failed`, `timed_out` or
`canceled` → read `outputs`.

## MCP Events (protocol 2026-07-28)

The server speaks two MCP protocol revisions on the same `/mcp` endpoint:

- **2025 clients** (the `initialize` handshake, any 2025 protocol revision)
  get the tools exactly as before. Nothing changes for them.
- **2026-07-28 clients** negotiate through `server/discover` and send the
  protocol version on every request. `server/discover` lists `2026-07-28`
  and, when the Worker has the `MULTIX_EVENTS` binding, the
  `events` capability, so the client can subscribe to
  [MCP Events](https://developers.openai.com/plugins/build/mcp-events) with
  `events/list`, `events/subscribe` and `events/unsubscribe`.

| Event | When |
|---|---|
| `multix.job.completed` | A `multix_run` job you started succeeded. |
| `multix.job.failed` | It failed. |
| `multix.job.canceled` | It was canceled. |
| `multix.job.timed_out` | It ran out of time. |
| `multix.asset.ready` | One of its output files was stored in your output bucket. |

Every event takes one optional argument, `job_id`, to narrow it to one job you
own; without it the subscription covers all your jobs. `events/list` gives
each event's `payloadSchema`: the same `data` as the
[REST webhooks](/guides/rest-api/#job-event-webhooks) (ids, final status,
command, provider, times, exit code and output names and sizes), never keys,
prompts, logs or signed URLs.

Each delivery is a `POST` with the MCP Events body
`{ "eventId", "name", "timestamp", "data", "cursor": null }`, the
`webhook-id` (equal to `eventId`), `webhook-timestamp` and `webhook-signature`
headers, and `X-MCP-Subscription-Id`. Failed deliveries are retried with
backoff and then dead-lettered, as for REST subscriptions; dedupe on
`eventId`.

Subscriptions use **webhook** delivery only:

- The callback must be `https://` on the default port with a public host
  name, and every address the name resolves to must be public. IP literals,
  credentials, `localhost`-style names and private, loopback, link-local,
  CGNAT and ULA addresses are refused with `-32602`, before anything is sent.
- The client supplies a `whsec_` secret (base64 of 24–64 bytes). Before a
  subscription is accepted the server POSTs a signed
  `{ "type": "verification", "challenge": … }` message
  ([Standard Webhooks](https://www.standardwebhooks.com) headers) and expects
  a 2xx answer echoing the challenge within 10 seconds. Redirects are not
  followed. A failure answers `-32015` with `data.reason` (`challenge_failed`,
  `timeout`, `connection_refused`, `http_4xx` or `http_5xx`; a callback host
  that cannot be resolved also reports `connection_refused`) and stores
  nothing. Refreshing a live subscription with the same callback and secret
  is not verified again.
- Subscribing again with the same event, arguments and callback refreshes the
  existing subscription (same `id`). Changing the secret keeps signing with the
  old one too for one hour. Lifetimes default to 24 hours and are clamped to
  between 5 minutes and 7 days; `ttlMs: null` gets 7 days, never unlimited.
  Refresh before `refreshBefore`.
- MCP and REST subscriptions share one store per account (the `AccountEvents`
  Durable Object) and its limit of 10 active subscriptions, so no account can
  read, refresh or remove another's. They also show in
  `GET /api/v1/events/subscriptions`, marked `"source": "mcp"` and with
  `job_id` when narrowed to one job. Disconnecting a client in the dashboard
  removes the subscriptions it created or last refreshed, and for 10 minutes
  refuses that client's `events/subscribe` with `-32600`, so a request still in
  flight cannot bring one back. A refresh that finds its subscription disabled
  or expired verifies the callback again. Past events are not replayed: a
  `cursor` from an earlier subscription answers `truncated: true`.

`subscriptions/listen` is not served (the tool list is fixed per deployment).

## Skills

The server serves a catalogue of agent skills: the `SKILL.md` instructions that tell an agent how to use multix. Reading a skill
never runs or activates it, and the server never executes skill files.

The built-in skills are the repository's `skill/` directory, bundled into the
Worker when it is built (`npm run skills` in `worker/`, run automatically
before `dev`, `build`, `typecheck`, `test` and `deploy`):

- `skill://multix/SKILL.md`: the entry skill, the same text the npm package
  installs locally.
- `skill://multix/<name>/SKILL.md` for the task skills `image-generation`,
  `video-production`, `video-qa`, `speech-production`, `media-qa`,
  `document-conversion` and `3d-generation`. Each one tells the agent to pick a
  model live with `multix models --task <task> --ready` or
  `multix models --model <id>`.

Two more URI spaces are reserved for account skills, kept per account in the
`AccountSkills` Durable Object as immutable revisions with content-addressed
(SHA-256) files: `skill://private/<name>/<file>` for your own skills and
`skill://team/<ownerId>/<name>/<file>` for team skills you own or were granted.
You publish and share them yourself (see
[Author your own skills](#author-your-own-skills)). Another account's skills
are never visible unless it granted you a team skill and you added it: an
unknown skill and a forbidden one get the same answer.

### Protocol 2026-07-28 clients

`server/discover` declares `resources` and the
`io.modelcontextprotocol/skills` extension with `directoryRead: true`. The
client can then call:

| Method | Returns |
|---|---|
| `skills/list` | Skill entries, 50 per page; pass the opaque `nextCursor` back as `cursor`. |
| `skills/get` `{ uri }` | One skill entry, by the URI of its `SKILL.md`. |
| `resources/read` `{ uri }` | One file of a skill. |
| `resources/directory/read` `{ uri, cursor? }` | The direct children of a skill directory; directories have mimeType `inode/directory`. |

A skill entry has its `uri` (its `SKILL.md`), its `frontmatter` (the YAML
verbatim, as JSON), its `resources` (`uri`, `digest` as `sha256:<hex>`,
`size`), and `_meta["me.zuey.multix/skill"]` with `id`, `version`, `revision`,
`manifestDigest`, `status`, `visibility`, `tags` and `capabilities`. The cache
hints are 5 minutes, `public`, for built-in skills only, and 1 minute,
`private`, once account skills are included.

Errors are JSON-RPC `-32602` with a fixed message (such as
`No skill is served at <uri>` or `Invalid cursor`) and the stable code in
`data.code`: `INVALID_URI`, `UNKNOWN_SKILL`, `NOT_FOUND`, `NOT_DIRECTORY` or
`INVALID_CURSOR`.

### 2025 clients

The extension methods answer `-32601`, but `resources/list` lists every
`SKILL.md` and `resources/read` reads any file. The `multix_skills` tool,
offered on both protocol revisions, covers the rest:

- `{"action": "search", "query": "trim", "task": "video"}`: find skills by
  words, a task (a `multix models --task` value), or both.
- `{"action": "get", "uri": "skill://multix/media-qa/SKILL.md"}`: the same
  entry as `skills/get`.
- `{"action": "read", "uri": "…", "revision": 3}`: one text file. Pass the
  `revision` or `digest` from an earlier `get` to get `STALE_REVISION: …` if it
  changed since. Binary files answer `BINARY_FILE: …` and text files over
  256 KiB `PAYLOAD_TOO_LARGE: …`; read those with `resources/read`.

Tool errors start with the same stable codes, plus `STALE_REVISION`,
`BINARY_FILE` and `PAYLOAD_TOO_LARGE`.

### Which skill describes which CLI

The skill installed with the npm package matches your installed CLI. The remote
catalogue serves the `skill/` of the deployed Worker, and its `version` (in the
frontmatter and in `_meta`) is that Worker's CLI version. When they differ, an
agent using this server should follow the remote catalogue, and an agent
running the CLI locally should follow the local skill.

### Author your own skills

`multix_skills_manage` and the REST routes under
[`/api/v1/skills`](/guides/rest-api/#skills) create, publish and share your
own skills. Both use the same code, so checks, conflicts and limits are the
same. Every write goes to your own registry: no account can change another
account's skills. Nothing here runs a skill; readers use the methods above.

The workflow, as MCP `action` (REST route in parentheses):

1. `save_draft` (`PUT /skills/{skill}/draft`): add or replace `files` (a
   `path` with `text`, or `base64` for any file type) and remove `delete`
   paths. A new draft starts from the served revision, from `from_revision`,
   or from no files with `replace`. A draft is never served.
2. `get_draft` and `read_file` (`GET …/draft`, `GET …/files?path=`) show it;
   `read_file` with `revision` reads a stored revision instead.
3. `publish` (`POST …/publish`): the draft becomes the next immutable
   revision, served at `skill://private/<name>/SKILL.md`, or at
   `skill://team/<your account id>/<name>/SKILL.md` when `visibility` is
   `team`. The `name` in its `SKILL.md` frontmatter must be the skill name.
   `visibility`, `tags` and `capabilities` (task ids or `any`) can be set with
   it; a new skill is `private`.

Revision numbers count up per skill and are never reused, even after a
revision is deleted. `revisions` and `revision` list and inspect them;
`set_current` (`POST …/current`) serves another stored revision (roll back or
forward); `unpublish` stops serving the skill and keeps its revisions;
`delete_revision` removes any revision except the served one; `delete` removes
the skill with every revision, its draft and its grants. `update`
(`PATCH /skills/{skill}`) changes `visibility`, `tags` and `capabilities`; a
visibility change moves the skill to the other URI and revokes every grant.

To avoid overwriting a concurrent change, send the value you last read
(`get` returns `draft.digest` and `skill.current_revision`); a mismatch fails
with `CONFLICT` (REST `409`):

- `expected_digest`: the draft digest, on `save_draft`, `discard_draft` and
  `publish`. Over REST, `null` on a draft update means you expect no draft.
- `expected_revision`: the served revision, on `publish`, `set_current`,
  `unpublish` and `update`. "None served" is `0` over MCP and `null` over
  REST.

Team sharing is opt-in for the grantee. The owner of a team skill calls
`grant` with an account id (`gh-<digits>`, the `id` of `GET /api/v1/me`);
`grants` lists them and `revoke` withdraws one. A grant adds nothing to the
grantee's catalogue: the grantee calls `add_shared` with the skill's `uri`
(`skill://team/<owner>/<name>/SKILL.md`) to list it in `skills/list` and
`multix_skills`, and `remove_shared` to drop it. In `list`, a shared skill
shows `available: false` once the owner revoked the grant, unpublished or
deleted the skill. A revoke ends that listing even if the owner grants access
again; the grantee then has to add it again.

Tool errors start with `INVALID_INPUT`, `NOT_FOUND` or `CONFLICT` (REST `400`,
`404`, `409`). Limits:

- per account: 200 skills, 200 drafts and 200 listed shared skills;
- per skill: 100 stored revisions (delete old ones to publish more), 100
  grants, 512 files and 16 MiB, 1 MiB per file;
- one draft update carries at most 8 MiB of decoded files.

MCP requests are capped at 64 KiB, so spread files over several `save_draft`
calls, and upload a file that does not fit in one request with
`PUT /api/v1/skills/{skill}/draft` (a body of up to about 11 MiB).

### Skill workflows

A private or team skill may include `multix.workflow.json` at its root: a
fixed list of multix CLI steps with typed inputs. `multix_workflow` and the
REST routes under [`/api/v1/workflow-*`](/guides/rest-api/#workflows) run it
for your account. Built-in skills have no workflow.

Below is version 1, a list whose steps run one after the other. Version 2 is a
graph whose independent steps run at the same time; the
[Workflows guide](/guides/workflows/) explains it. Authorizations and the tool are
the same for both.

```json
{
  "version": 1,
  "description": "Draw a product shot, then restyle it",
  "inputs": { "subject": { "type": "string", "required": true, "max_length": 500 } },
  "steps": [
    { "id": "draw", "command": "gemini generate", "options": { "prompt": "{{inputs.subject}}" } },
    { "id": "restyle", "command": "gemini image-to-image",
      "options": { "prompt": "watercolor" }, "inputs": { "ref": "{{steps.draw.outputs[0]}}" } }
  ]
}
```

- `version` is `1` (or `2` for a [graph](/guides/workflows/)); `description` is
  optional.
- `inputs` (at most 20) have a `type` (`string`, `integer`, `number`,
  `boolean` or `url`) and optional `description`, `required`, `default`,
  `enum` (string, integer and number), `min` and `max` (integer and number),
  and `max_length` (string and url). A `url` input must be a public
  `https://` URL or, when you start a run, a file of your
  [media library](/guides/media-library/#use-your-files-in-commands).
- `steps` (1 to 10) are `{ id, command, args?, options?, inputs? }`, in the
  form `multix_run` takes. `command` must be one the server runs.
- Values may hold `{{inputs.<name>}}` and `{{steps.<id>.outputs[<n>]}}` (an
  earlier step's output URL, so it needs [output storage](#output-storage)). Command
  paths and option names cannot. Each value stays one argument, so a template
  cannot add a flag or an argument. An absent optional input leaves its value
  out.

Publishing refuses an invalid manifest (at most 64 KiB), and it is checked
again before a run.

Reading or describing a skill never runs it. A run needs your authorization,
which you give only over REST with an API key from `/dashboard` that has the
[`workflows:authorize` scope](/guides/rest-api/#scopes)
(`POST /api/v1/workflow-authorizations`); MCP cannot authorize, so a model
never grants itself a run. The authorization is bound to the skill id, the
served revision and the manifest digest that `describe` returns: a new
revision, another digest or a recreated skill voids it. It may carry
`max_cost_usd`, which caps the whole run: every step must have a known price
whose high end fits the remaining budget, so an unpriced command cannot run
under it. `cost_policy` (`strict` by default, or `estimate`) works as for
[`multix_run`](#running-cli-commands). For a team skill shared with you, the
authorization is your own, not the owner's.

`multix_workflow` actions:

- `describe` (`uri`): the steps, inputs, revision and digest, and whether you
  authorized them; when you have not, the REST request that would.
- `plan` (`uri`, `inputs`, `max_cost_usd`, `cost_policy`): a dry run that starts
  and records nothing: every step with its command, provider, model, settings and
  price (proven, estimated or unknown), the total, and whether it would start.
- `run` (`uri`, `inputs`, `idempotency_key`, `reuse`): start a run and the steps
  that wait for nothing. Repeating a call with the same key and inputs returns the
  first run (`replayed: true`). `reuse` (version 2) uses equal earlier results
  instead of paying again.
- `status` (`run_id`): a run advances when it is read: the reader collects the
  finished step's outputs and starts the steps that waited for them. Poll until
  `succeeded`, `failed` or `canceled`. A step waiting for a free job slot stays
  `pending`. `unresolved_steps` (version 2) names steps that may have cost money
  [without a clear answer](/guides/workflows/#unclear-charges).
- `record` (`run_id`): what was run, for keeping: digest, models, hashes, receipts,
  costs and which step read what. No keys and no signed links.
- `cancel` (`run_id`): stop the run and its jobs.
- `list`: your runs and authorizations.

Each step is a normal `multix_run` job with your saved keys and the same
command policy, caps, URL guard and spend guard. A step the policy refuses,
a failed job, a revoked authorization or a skill that no longer serves the
authorized revision fails the run before its next job starts. An account has
at most 5 active runs (`busy` otherwise) and 50 stored runs; the oldest
finished ones are dropped first. A running run that has not been updated for
24 hours expires (a run is updated when it advances, that is when a read
collects a finished step or starts the next job; a read that only finds the
current job still running does not count): when it is read, your runs are listed
or a new run starts, it fails with an `expired: …` error, its current job is canceled and its active
slot is free again. An expired run is not resumed; start it again. Tool errors start with `INVALID_INPUT`,
`NOT_FOUND`, `NOT_AUTHORIZED`, `CONFLICT`, `busy` or `UNAVAILABLE`.

## Configuration

Secrets (set with `npx wrangler secret put <NAME>`):

| Secret | Effect |
|---|---|
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth App used for sign-in. |
| `SESSION_SECRET` | At least 32 characters. Signs dashboard cookies and form tokens. |
| `SECRETS_ENCRYPTION_KEY` | Base64 of exactly 32 random bytes. Encrypts saved provider keys. |
| `MULTIX_DISCOVERY_WAVESPEED_KEY` | Optional WaveSpeedAI key used only to read its model list (`GET /api/v3/models`, no generation) for `multix_model_discovery`, `/api/v1/model-discovery` and `/models`. Without it that source is `unavailable`. Saved account keys are never used for this. |
| `MULTIX_PRICE_FEED` | `off` stops the server reading the [third-party price feed](/commands/catalog/#third-party-price-quotes) from GitHub once a day; the quote views then answer `503`, and `show` and `/models` have no quotes. Default on; needs no key. |
| `MULTIX_PRICING_FAL_KEY` | Optional fal key used only to read fal's model prices (`GET /v1/models/pricing`, no generation) for `/models`. Without it, fal rows there link to fal's pricing page. |
| `MULTIX_ALLOWED_USERS` | Comma-separated GitHub logins (case-insensitive) or verified emails (entries containing `@`) that may sign in. Unset or empty allows nobody. It is a secret so the list (which may hold emails) stays out of the repository, and it changes without a deploy. |
| `MULTIX_REVIEW_MODERATORS` | Optional: accounts that may remove any team or public catalogue review or note, as `github:<login>`, `local:<username>` or account ids (`gh-<digits>`, `local-…`); bare logins are ignored. Unset: only authors remove theirs. |

If any of the first four is missing or invalid, or `MULTIX_PUBLIC_URL` is not an
`https://` origin, sign-in, consent and the dashboard return `503` (fail
closed). `http://localhost` is accepted for local development.

Set these as `vars` in `worker/wrangler.jsonc`:

| Variable | Default | Effect |
|---|---|---|
| `MULTIX_PUBLIC_URL` | — (required) | Public origin, for example `https://mcp.example.com`. Used for OAuth metadata, redirects and the GitHub callback. |
| `MULTIX_MCP_MAX_OUTPUTS` | `4` (ceiling 10) | Maximum output count (for example `--num-images`) per `multix_run` call. |
| `MULTIX_MCP_MAX_VIDEO_SECONDS` | `10` (ceiling 15) | Maximum video duration per call (for `gemini extend-video`, the new continuation). When a caller omits it and the command's default is unknown or longer, the server sends `min(5, cap)` seconds. |
| `MULTIX_MCP_MAX_AUDIO_SECONDS` | `30` (ceiling 300) | Maximum generated audio length per call: `elevenlabs sfx --duration-seconds` and `elevenlabs music --music-length-ms`. An omitted music length is sent as the cap (the model would pick up to 10 minutes), except with a `--plan`; an omitted sound effect length is sent as the cap only when the cap is below the 30 s provider maximum. |
| `MULTIX_MCP_ALLOWED_RESOLUTIONS` | `480p,720p,768p,1080p` | Video resolutions a caller may request (`768p` is a HeyGen Video size). Anything else (for example `4k`), given or the command's default, is rejected before the job starts. |
| `MULTIX_MCP_ALLOWED_VIDEO_MODELS` | any | Comma-separated `<group>:<model>` entries (for example `byteplus:dreamina-seedance-2-0-260128`, exact match) that video commands of `multix_run` may use, given as `--model`, forced by the server or as the command's catalog default. When the CLI picks the model at run time, the caller must pass a listed `--model`; a group with no entry is refused. See [Running CLI commands](#running-cli-commands). |
| `MULTIX_MCP_ALLOWED_IMAGE_MODELS` | any | Comma-separated `<group>:<model>` entries (for example `fal:fal-ai/flux/schnell`, exact match) that image commands of `multix_run` may use, given as `--model` or as the command's catalog default. When the CLI picks the model at run time, the caller must pass a listed `--model`; a group with no entry is refused. `run` pass-through commands are governed by `MULTIX_MCP_UNCAPPED_SPEND` instead. |
| `MULTIX_MCP_UNCAPPED_SPEND` | `budget` | Runs the caps above cannot bound (marked `uncapped_spend` in `multix_catalog`): `budget` runs one only with a `max_cost_usd` its price estimate proves (an unknown price is refused), `deny` refuses it, `allow` runs it. Any other value means `budget`. |
| `MULTIX_ROUTE_FALLBACK` | `false` | `true` lets a caller of `multix_route_run` ask for `fallback`. Needs the usage ledger. Read [Enable fallback on a server](/guides/provider-routing/#enable-fallback-on-a-server) first. |
| `MULTIX_MCP_ALLOWED_ORIGINS` | none | Exact browser origins (for example `https://app.example.com`) allowed to call `/mcp`. `*` and other wildcards are not supported: `*` only matches a literal `*` origin, which browsers never send. After the access token is checked, requests with any other `Origin` header get `403`; requests without an `Origin` (server-side clients) are allowed. Listed origins get CORS headers. `OPTIONS` preflights are answered for any origin by the OAuth layer. |
| `MULTIX_OUTPUT_LINK_MAX_SECONDS` | `604800` (7 days; floor 60) | Longest lifetime of the presigned links for job output files. An account's own [link lifetime](#link-lifetime-and-retention) is cut to it. It never deletes files. |
| `MULTIX_LIBRARY_ENABLED` | on | `false` turns the [media library](/guides/media-library/#turn-it-off) off for every account. Jobs and stored files are not affected. |
| `MULTIX_MAX_JOBS_PER_ACCOUNT` | `2` (ceiling 50) | `multix_run` jobs one account may run at the same time. |
| `MULTIX_MAX_JOBS_TOTAL` | `10` (ceiling 1000) | `multix_run` jobs the server may run at the same time across all accounts. Keep it at or below the container `max_instances` in `wrangler.jsonc`, which is the platform ceiling. |

Two [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
bindings in `wrangler.jsonc` bound abuse; excess requests get `429`:

- `MCP_RATE_LIMITER`: about 60 requests per minute per account, shared by
  `/mcp` and the REST API.
- `AUTH_RATE_LIMITER`: about 30 requests per minute per client IP on sign-in,
  authorization, client registration, token, dashboard writes and REST API
  requests with a missing or invalid API key.

The limits are approximate: Cloudflare counts per location and the counters are
eventually consistent, so treat them as abuse protection, not an exact budget.
Adjust `simple.limit`/`simple.period` there. `namespace_id` must be unique
within your Cloudflare account. If another Worker already uses `1001` or
`1002`, pick different integers, or the two Workers will share counters.

## Security model

- **Authentication:** `/mcp` is an OAuth 2.1 protected resource, served with
  [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider).
  Clients discover it through `/.well-known/oauth-protected-resource/mcp` and
  `/.well-known/oauth-authorization-server`, register dynamically
  (`/oauth/register`) or by Client ID Metadata Document, and use PKCE.
  Requests without a valid access token get `401` with a
  `WWW-Authenticate` challenge. Tokens are stored hashed in `OAUTH_KV`.
- **Sign-in and consent:** GitHub OAuth (with PKCE and `state`), then a consent
  page that names the client and its redirect address. Accounts not on
  `MULTIX_ALLOWED_USERS` are refused before anything is stored.
- **Dashboard:** cookies are `__Host-` prefixed, `Secure`, `HttpOnly`,
  `SameSite=Lax` and HMAC-signed, with a 7-day session. **Sign out** ends
  every dashboard session of the account on every device (it can take about a
  minute to reach every location); MCP connections stay until you disconnect
  them. Every form needs a per-session CSRF token and a same-origin `Origin`
  header. Pages send a strict Content Security Policy and
  `frame-ancestors 'none'`.
- **Account isolation:** each `/mcp` request loads only the keys of the
  account that granted the token. Keys never appear in pages, logs or tool
  results.
- **Input validation:** all tool arguments are validated with zod schemas
  (bounded string lengths, list sizes and numbers), and `multix_run` options
  are checked against the CLI's command catalog. Request bodies over 64 KiB are rejected with `413`. JSON-RPC
  batches (array bodies) are rejected with `400` / `-32600`, so one HTTP
  request is always one tool call and the rate limit bounds calls too.
- **SSRF guard:** every URL in `multix_run` `inputs` must be `https://` on the
  default port, with a public DNS host name. IP literals, credentials in the
  URL, `localhost`, `.local`/`.internal` style names, and cloud metadata hosts
  are rejected before the job starts.
- **Spend guard:** `multix_run` caps output count, video duration and video
  resolution on the options the server knows for each command (see
  [Running CLI commands](#running-cli-commands)). A run those caps cannot
  bound (a pass-through JSON body, a price set by the source length, a count
  or resolution the model picks) is refused unless `max_cost_usd` proves its price, or as
  `MULTIX_MCP_UNCAPPED_SPEND` sets. A caller can also set `max_cost_usd` to
  refuse any run that may cost more.
- **Logging and redaction:** successful calls are logged at `info` with tool
  name, command (or catalog group), outcome, and latency only. Prompts are never logged as
  a field. Failed calls are logged at `warn` (expected errors) or `error`, with
  an extra `detail` field. It holds the validation or job error message,
  scrubbed of configured secrets, bearer tokens, and URL query strings, and
  truncated. A provider error that echoes part of a prompt (for example a
  moderation message) can therefore appear there. The same scrubbed text is
  returned to the client.
- **CLI runner:** each `multix_run` job gets its own container (one Durable
  Object per job) running as a non-root user. The Worker builds the argument
  list from the CLI's command catalog and rejects unknown commands and
  options, `@file` values, file paths and NUL characters; values are passed as
  `--name=value` and positionals after `--`, and the CLI is started without a
  shell. The CLI process gets only the keys for the command's provider group (for
  `speech generate`, the providers it routes to),
  a fresh temporary home directory and `MULTIX_DISABLE_HOME_ENV=1`. Input URLs
  go through the same SSRF guard in the Worker and again in the container on
  every redirect; the container also resolves each host and refuses to
  connect when any address is private, loopback, link-local, CGNAT or ULA,
    connecting only to the addresses it checked (at most 5 redirects). Output
  files are streamed to the bucket without being loaded into memory. The temporary
  directory is deleted when the job ends, stdout and stderr are scrubbed of key
  values and then cut to 16 KB, and only the job ID and status are logged. The `job:<id>` record in `ACCOUNTS_KV` holds the
  owner, command and start time, never keys.
- **Event callbacks:** subscribe-time checks (MCP Events and the REST API)
  refuse non-public callbacks by name and by every resolved address (DNS over
  HTTPS), and the address check runs again right before every delivery, so a
  host re-pointed to a private address later (DNS rebinding) gets nothing: the
  attempt is retried and finally dead-lettered. Callback requests never follow
  redirects, and only the failure category of a verification is returned or
  logged. The Worker cannot pin a connection to the address it checked, so a
  name that flips between the check and the connection is not caught.
- **Stateless MCP:** no MCP sessions. Each request builds a fresh server with
  the caller's keys. OAuth state and accounts live in KV; event subscriptions
  live in a Durable Object per account.

The Worker bundle is checked in CI to contain no `node:*` module, no bare Node
built-in import (`fs`, `child_process`, `path`, …), no `commander` or `execa`,
and no CLI entry code. The Worker source is also type-checked without Node
typings.
