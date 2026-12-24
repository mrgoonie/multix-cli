---
title: For AI agents
description: A compact, reliable way for agents to discover multix capabilities and produce reproducible commands.
---

## Prefer Markdown routes

Every documentation route has the same path with `.md` appended. Fetch those
routes when compact, source-oriented context is more useful than rendered HTML.

```text
https://multix.zuey.me/commands/gemini.md
https://multix.zuey.me/commands/minimax.md
https://multix.zuey.me/reference/environment.md
https://multix.zuey.me/llms.txt
```

## Agent protocol

`multix guide` prints this protocol in one screen for the installed version.

1. **Discover.** `multix models --task <task> --ready` lists the commands that
   serve a task, their default model, whether the key is set, and whether they
   run async. Tasks: `image`, `image-edit`, `video`, `image-to-video`,
   `video-edit`, `speech`, `transcription`, `music`, `sfx`, `voice`, `3d`,
   `analysis`, `document`, `avatar-video`, `any`. Add `--provider <group>` to
   narrow, `--json` for an array.
   Generic runners (`fal run`, `replicate run`, OpenRouter, Atlas) pass any
   provider model id through and are marked `any_model` with a `model_scope`;
   multix has not verified those ids. A verified model has known inputs:
   `multix models --model <id>` shows its inputs, voices, output formats and an
   example (an unknown id reports `verified: null`), and `fal run` warns when
   `--input` does not match it. Speech through fal: the ElevenLabs and Gemini
   TTS models use `fal tts` (typed flags, checked before sending; other fal TTS
   ids need `--text-field`), and MiniMax uses a `fal run` row naming only that
   verified model.
   `multix models --task <task> --live` also lists what the fal, OpenRouter
   and Atlas Cloud catalogs serve now (and WaveSpeedAI's, with
   `WAVESPEED_API_KEY`), and, with `GEMINI_API_KEY`, the Gemini media models
   (image, video, speech, music and other audio) that key's Models API list
   names. Gemini reports no output modality, so a model counts as media only
   when it belongs to a family Google documents as producing media; text-only
   models and unknown families are left out. That list is what one key can
   use, cached per key (never shared), so its source carries `scope: "key"`;
   without a key the Gemini source is `unavailable` and verified Gemini models
   stay `listed: null`. A discovered Gemini id that a gemini command accepts
   (for example `gemini-2.5-flash-image` with `gemini generate`) names that
   `command`; other ids say no multix command runs them. With
   `META_API_KEY`, it also reads Meta's keyed `GET /v1/models` list, cached
   per key the same way: Muse Image, Muse Video and Muse Voice Transcribe
   models, and SAM under task `analysis`, each with the `multix meta` command
   that runs it, so a new Muse or SAM version shows up without a multix
   release. Each model is
   marked `verified` or not, with `listed`
   (`true`/`false`, or `null` when the catalog could not be read in full) and status
   `missing` for a verified model a public catalog no longer lists (removed or
   renamed), or `not-listed-for-key` for one the key's list omits: the key may
   lack access (`lyria-4` needs a paid-tier key), so it is not called removed. Catalogs are cached for a day in `~/.multix/cache/models`
   (`--refresh` refetches; `MULTIX_CACHE_DIR` and `MULTIX_MODELS_TTL` override
   the directory and TTL in seconds, up to 7 days). Offline, a stale copy up to 7 days
   old is used; with no such copy the catalog is `unavailable` and nothing is
   claimed available.
   For a listed model multix has not verified,
   [`multix catalog schema`](/commands/catalog/#discover-what-providers-list-now)
   shows its input fields and whether multix can run it, and `catalog validate`
   checks your input for free.
   For `image`, `video`, `lipsync`, `upscale` and `3d`, `--live` also adds
   `providers`: every provider that [`multix generate`](/commands/generate/)
   can route the task to, with its models (live where the provider has a
   catalog, else static), `ready` and the `command` to run.
2. **Validate for free.** Add `--dry-run` to any command: local checks run
   (flags, input files), then the first provider request is shown
   (method, URL without query string, body with long values shortened, header
   names only, except the value of Fish Audio's `model` header) instead of
   being sent. No provider key is needed: a key that is not set is shown as a
   stand-in such as `FAL_KEY_NOT_SET` and listed in `missing_keys`, and the
   real run stops with `MISSING_KEY` until you set it. Local `media` commands
   stop before running. Add `--estimate` to price the run, and `--max-cost <usd>` to cap
   it; see [Cost](#cost-estimate-spend-guard-and-receipt).
3. **Run with `--json`** (or `MULTIX_OUTPUT=json`). stdout is exactly one line,
   a `multix.result/v1` envelope; human output is captured.
4. **Check the result.** Success means `ok: true`, a non-empty `outputs` list
   and no `warnings` (`EMPTY_OUTPUT`, `CONTENT_MISMATCH`, `UNREADABLE_MEDIA`).
5. **On failure** follow `error.hint` and `next[]`; do not resubmit a paid job
   blindly. multix never repeats a paid submit that the provider may have
   accepted: it retries status reads and downloads, and a submit only when the
   provider proved nothing was created (such as a 429).
6. **Long jobs.** Pass `--async` where offered, keep the job id, and run the
   status command from `next[]`.
7. **History.** Every run is recorded locally; see [Run history](#run-history).

## The result envelope

```json
{
  "schema": "multix.result/v1",
  "ok": true,
  "command": "gemini generate",
  "provider": "gemini",
  "model": "gemini-2.5-flash-image",
  "model_requested": "gemini-2.5-flash-image",
  "model_resolved": "gemini-2.5-flash-image",
  "duration_ms": 8120,
  "outputs": [
    { "path": "gemini-image-1.webp", "bytes": 184220, "mime": "image/webp",
      "sha256": "…", "width": 1024, "height": 1024 }
  ],
  "usage": { "tokens": { "input": 12, "output": 1290, "total": 1302 } },
  "http": { "requests": 1, "errors": 0, "ms": 7900 },
  "history_id": "h_mfz3k2ab1c9d",
  "exit_code": 0,
  "next": []
}
```

| Field | Meaning |
| --- | --- |
| `outputs[]` | Files the run wrote: relative path, size, MIME type sniffed from the content, SHA-256, image `width`/`height`, media `duration_s` (with ffprobe). |
| `warnings[]` | Problems found in the outputs, such as an empty file or content that does not match its extension. On a dry run, `MISSING_KEY` names each key that is not set. |
| `data` / `text` | The command's stdout: parsed JSON, or text capped at 32 KB. |
| `error` | `code`, `message`, `retryable`, `retry_after_s`, `hint`, `http_status`, `env` (the key name when one is missing). URL query strings in `message` and `log` are redacted, including a pre-signed input URL a provider echoes back in its error. |
| `usage` | What the provider reported: `tokens` (`input`, `output`, `total`, `thinking`), `cost_usd`, `credits`, and other numeric `metrics` by key path. `sources.cost_usd` / `sources.credits` name where each number came from (for example `api.elevenlabs.io header.character-cost`). Nothing is estimated: a provider's own estimate or quote (such as Runway `estimatedCost`) stays in `metrics` and is never reported as `cost_usd` or `credits`. `cost_usd` and `credits` are what the run spent: an account balance (Leonardo `apiCredit` from `leonardo me`, HeyGen remaining or included credits from `heygen me`, TopView `remainCredit` from `topview credit`) is never reported as `credits` or `cost_usd`. |
| `http` | Provider request count, failed requests and total time. |
| `model_requested` / `model_resolved` | A pair read from one request, the generation request: the first successful non-GET request that named a model in its body or path, or whose path carries the command's model (`fal run <model>`, `replicate run <model>`). `model_requested` is the model that request asked for and `model_resolved` the one its own response reported serving (a top-level `model`, Gemini `modelVersion`, or the same keys under `data`). With a fallback, both come from the route that succeeded. Poll, status and result payloads are never read as the served model. Without a successful generation request, `model_requested` is the first model a request named, else `--model` or a `<model>` argument. `model_resolved` is `null` when that response reported none, and always on a dry run or estimate; it is never guessed. `model` is kept for compatibility: the first model a request named, else `--model` or `<model>`. |
| `job` | `{ provider, id, attempt }` for the job the run is about: the in-flight job (an Atlas prediction, a Sume job or a fal request the run was waiting on), else the job the command was given (`fal result <model> <requestId>`, `replicate status <id>` and the other status readers, named even when the read fails, so a failed read joins that job's operation), else the first id a successful submit returned (file uploads excluded), else the first id a successful status read returned. A Gemini operation `name` (`models/<model>/operations/<id>`, a Veo run), ElevenLabs `dubbing_id` and HeyGen `lipsync_id` are job ids. Ids of failed requests stay in `provider_ids` only. `provider` is the command group, except for `speech` and `scene` runs whose group still names the router: there it is the API host that returned the id (for example `openrouter.ai`). `attempt` is 1, plus one for each failed send of the same submit before it (for example a Gemini call retried on another key after a 429); failed status reads do not count. |
| `provider_ids` | Request, job or prediction ids the provider returned: the first 10, plus the job's id when a run saw more ids before its submit (for example many uploaded inputs). |
| `request` | With `--dry-run`: the request that would have been sent. Header values, secret-named fields, and the query string, fragment and `user:password@` of every URL (in the body and in the Codex driver's `EXEC` args) are redacted; the one header value shown is Fish Audio's `model` (in `header_values`), because it chooses what runs and is billed and holds no secret. An auth header whose key is not set is shown too, with a stand-in (`Key FAL_KEY_NOT_SET`). |
| `missing_keys` | With `--dry-run`: the variables the dry run went on without (keys, and ids sent with them such as `CLOUDFLARE_ACCOUNT_ID`). `next[0]` is then `multix check`. Absent when everything is set. |
| `estimate` | Pre-flight price of the run (with `--estimate`, `--max-cost`, or on a priced command). `estimate_only: true` marks an `--estimate` run. |
| `budget` | With `--max-cost`: `ok`, `max_cost_usd`, `policy`, and the refusal `code` and `message`. |
| `cost` | The run's cost receipt (`multix.cost/v1`); see [Cost receipt](#cost-receipt). |
| `next[]` | Commands to run next: a status command for an async job, `multix check` for a key problem, `multix rerun <id>` for a temporary failure. When a run saved some outputs before a later request failed (`gemini generate --num-images N`), the saved files stay in `outputs`, the hint says so, and `next[]` has a run that requests only the rest instead of a rerun that would pay for them again: first after a temporary failure, last after any other (fix the key, quota or input first). When a fal, Atlas or Sume run fails or stops after the provider accepted its job (a rate limit, network error, provider outage or key error while it reads the job's status or result, a wait timeout, a failed download), `next[0]` is that job's resume command and `next` has no `multix rerun`: the job runs on and is billed, so `error.retryable` is `false` and the hint says not to rerun (wait `retry_after_s` first when it is set; after a key error, fix the key first). This does not apply when the job itself was rejected (invalid input, blocked content) or the provider failed or canceled it (fal reports a failed request as `JOB_FAILED` with its own reason): the usual advice stands. Other providers still offer a rerun. |

## Exit codes and error codes

| Exit | Class | Error codes | What to do |
| --- | --- | --- | --- |
| 0 | success | | |
| 2 | usage or invalid input | `USAGE`, `INVALID_INPUT`, `BUDGET_EXCEEDED`, `BUDGET_UNPROVEN` | Fix the flags; nothing was billed. For a budget error, run the `--estimate` command in `next[]`. |
| 3 | key or setup | `MISSING_KEY`, `INVALID_KEY`, `CONFIG_ERROR`, `BINARY_MISSING` | `multix check`, set the key named in `error.env`. |
| 4 | temporary | `RATE_LIMITED`, `PROVIDER_UNAVAILABLE`, `NETWORK_ERROR` | Wait `retry_after_s`, then `multix rerun <id>`, or `next[0]` when files were already saved (`outputs`). If fal, Atlas or Sume had already accepted the job, `next[0]` resumes it instead (no rerun is offered). |
| 5 | rejected | `QUOTA_EXCEEDED`, `CONTENT_BLOCKED`, `MODEL_NOT_FOUND`, `NOT_FOUND`, `PROVIDER_REJECTED`, `JOB_FAILED`, `RESPONSE_TOO_LARGE` | Change the input, model or provider. |
| 6 | timed out or unknown | `TIMEOUT`, `UNKNOWN_REMOTE_STATE` | The job may still run: use the status command in `next[]`. `UNKNOWN_REMOTE_STATE`: the submit failed without proof that the provider rejected it (cut off, 5xx gateway error), so it may have been queued; check the provider's request list before resubmitting. |
| 129, 130, 143 | cancelled | `CANCELLED` | The run was stopped by SIGHUP, Ctrl-C (SIGINT) or SIGTERM after cleaning up; nothing was left behind. Rerun the command. If a provider request was already sent, the hint says so instead: fetch the result by `provider_ids` before rerunning, or you may pay twice. When the command knows more, the hint is specific: a job it submitted and was waiting on is resumed with `next[0]` (never rerun); a submit stopped in flight may have been accepted under an unknown id (check the provider's console first); a stop before the submit left nothing billed. A second signal stops the run before its cleanup: it then ends with the same status but no envelope, and temporary files may remain. |
| 1 | unknown | `UNKNOWN` | Read `log[]` (last stderr lines). |

These exit classes apply in agent mode (`--json` or `MULTIX_OUTPUT=json`).
Without it a failed command exits 1, as in earlier versions, unless the command
set its own status (a cancelled run keeps its 128 + signal status in both modes),
and prints
`code:`, `hint:` and `next:` lines on stderr. The history ledger records the
error code either way.

## Cost: estimate, spend guard and receipt

Every provider command that sends requests takes three cost flags:

- `--estimate` prices the run and never calls a billable API. It prints the
  low, expected and high cost in USD, the units counted per meter, the rate id,
  its source URL and `last_checked` date, and the assumptions, then exits 0.
  With `--json` the envelope has `estimate_only: true` and `estimate`.
- `--max-cost <usd>` fails closed before anything is sent. `BUDGET_EXCEEDED`:
  the ceiling is over the limit. `BUDGET_UNPROVEN`: the price is unknown, or
  the ceiling is only estimated. Both exit 2 with `--json`, and `next[]`
  suggests the same command with `--estimate`.
- `--cost-policy strict|estimate` (with `--max-cost`). `strict`, the default,
  passes only a proven ceiling; `estimate` accepts the estimated high end.

```text
$ multix elevenlabs tts --text "Xin chào thế giới" --estimate
Estimate: $0.00136 expected, $0.00136–$0.00136 range (proven ceiling)
  model: elevenlabs eleven_multilingual_v2
  text: 17 characters (17 after NFC), 22 UTF-8 bytes
  units: characters 17
  rate: elevenlabs/multilingual@api (list), checked 2026-10-26, https://elevenlabs.io/pricing/api
  Nothing was sent; no provider was billed.
```

### Priced commands

| Command | Billed on | Ceiling |
| --- | --- | --- |
| `gemini generate-speech` | Text tokens in, audio tokens out (25 tokens per second of audio) | Estimated: the model decides the audio length, so `--max-cost` needs `--cost-policy estimate`. |
| `gemini generate-music` | A flat price per song: $0.04 for a `lyria-3-clip-preview` clip, $0.08 for a `lyria-3.5` song, $0.10 for a `lyria-4` song or edit turn; the receipt counts the request | Proven. `gemini music-live` is retired (Google shut down Lyria RealTime on 2026-12-15) and refuses with `CONFIG_ERROR`. |
| `elevenlabs tts` | Characters (Unicode code points as sent) | Proven. `--previous-text` and `--next-text` count only in the high end. |
| `elevenlabs sfx` | $0.12 per minute of sound (`eleven_text_to_sound_v2`, the API's default): the set `--duration-seconds` (0.5 to 30), or 30 s when the model picks the length | Estimated: ElevenLabs also says sound effects are billed per generation and publishes no rounding, so `--max-cost` needs `--cost-policy estimate`. A duration outside 0.5 to 30 is `unknown`. |
| `elevenlabs music` | $0.15 per minute of music (`music_v1`, `music_v2`, `music_v2_5`): `--music-length-ms` (3000 to 600000), from the CLI the total `duration_ms` of a readable `--plan`'s sections or chunks, or 10 minutes when the model picks the length | Estimated, as for `elevenlabs sfx`. Over MCP, or combined with `--prompt` or `--music-length-ms`, a `--plan` is not priced. |
| `elevenlabs transcribe` | $0.20 per hour of input audio (`scribe_v3`, `scribe_v2`, `scribe_v2_medical`), measured from a local `--input` with `ffprobe`; the high end adds 5% and rounds up to a whole minute | Proven. A URL or unreadable file, and the deprecated `scribe_v1` / `scribe_v1_experimental` (no published price), are `unknown`. |
| `openrouter tts` | The model's OpenRouter price: characters for most models, UTF-8 bytes for Fish Audio, tokens for Gemini TTS, seconds of output audio for Seed Audio | Proven for character and byte prices (`--instructions` counts only in the high end); estimated for token and output-second prices. Text must come from `--text`. |
| `fish tts` | UTF-8 bytes of the text as sent, tags included; text from `--text`, or from the CLI a readable `--text-file` or `--turns-file` (the tagged text multix builds) | Proven. Over MCP, file text is not priced. |
| `fish voice-design` | A flat $0.01 per successful request, whatever the prompt or `--count`; the receipt counts the request | Proven. |
| `openrouter transcribe` | Seconds of input audio, measured with `ffprobe` from the local `--input` file | Proven. The high end adds 5% to the measured length and rounds up to a whole minute. A URL input, a file `ffprobe` cannot read, or a token-priced model is `unknown`. |
| `speech generate` | Each route's price, as `gemini generate-speech`, `elevenlabs tts` or `fish tts` would bill it; text from `--text` or `--text-file` | As for that provider. `--style` counts in the high end on Gemini; `--extra elevenlabs.previous_text`/`next_text` count in the high end on ElevenLabs. A `--fallback` plan is priced at its most expensive route and is proven only if every route is. A route on another provider (OpenAI, MiniMax, Atlas) or an ElevenLabs model without a listed price (`eleven_v3_conversational`) makes the whole run `unknown`. Over MCP, `text-file` is not priced. |
| `atlas 3d`, and `atlas run` with a 3D model | Atlas Cloud's live price list (`/api/v1/pricing/models`, cached like `multix models --live`): one price per 3D model, by configuration. `atlas 3d` sets none of the settings the price depends on, so the model's default-settings price applies; `atlas run` narrows the configurations to the settings its `--input` sets. A finished prediction's `data.price` (what Atlas charged) is `cost.actual_usd` (`provider_reported`) for a run that waited and for `atlas status`. Without it, when the estimate names one price for exactly the request's settings, a successful run that waited for its result reports that price (`computed`, `actual_source: "list_price"`); an `--async` submit does not | Proven only for a single price Atlas does not re-quote (Hi3D); the others are estimated (Atlas quotes the final price at submit time), so `--max-cost` needs `--cost-policy estimate`. With no readable list, or one older than 7 days, the estimate is `unknown`. Over MCP, Atlas 3D is not priced. |
| `fal run` / `atlas run` of a Kling 4.5 Preview endpoint | Seconds of the requested `duration` (default 10) at the requested `resolution` (default 1080p): fal $0.049/s at 480p and $0.197/s at 1080p, Atlas's listed $0.06006/s and $0.22386/s. With `ATLASCLOUD_API_KEY`, the CLI prices an Atlas run with Atlas's own `POST /model/calculate` quote for the request (free, account-specific, never cached). A 480p draft's estimate names its 1080p conversion as a separate charge | fal: proven. Atlas: estimated, or proven when Atlas quoted the request. A draft conversion (the draft's length is not in the request), fal `duration: null`, an out-of-range `duration` or an unoffered `resolution` are `unknown`. Over MCP the model id comes from `args[0]`; Atlas quotes are CLI only. |
| `fal run` of a Meshy 7.5 endpoint, and `fal 3d` with a Meshy 7.5 model | fal's list price for the configuration in `--input` (checked 2026-12-23): $0.80 for the base model, plus $0.40 for 2K (the default) or 4K textures or $0.60 for 8K, $0.20 Ultra geometry, $0.40 low-poly model, $0.20 auto-rigging and $0.12 for an animation | Proven. An option the endpoint does not list, an unlisted value, or a `texture_model` other than `meshy-7` is `unknown`, and `detail` names it. Other `fal 3d` models are `unknown`. Works the same over MCP and REST. |
| Image and video commands `multix generate` routes to, default models (see [Image and video prices](#image-and-video-prices)) | Per image, per second of video, per video or per megapixel, from each provider's own price page (`src/budget/media-rates.ts`, checked 2026-12-16) | Proven when the units and price tier are fixed by the request (MiniMax, Runway, fal, Replicate, BytePlus Seedream, Cloudflare video, OpenRouter Veo with `--resolution` and `--duration`); estimated for Gemini, OpenAI and OpenRouter images and Gemini Omni video (token extras on top), BytePlus Seedance (billed by reported tokens) and an unset size or resolution (priced across the tiers). |
| `atlas image`, `atlas image-to-image`, `atlas video`, `atlas image-to-video` | Atlas Cloud's live price list (`/api/v1/pricing/models`, cached 24 h): per image (`/pic`) times `--num-images`, or per second (`/s`) times `--duration` (Atlas's quoted default duration when unset), at the rows matching `--resolution`/`--size`. Never the `base_price` of `/models`, which is the cheapest configuration at best. The list is fetched only when the run asks for a price | Estimated for models Atlas re-quotes at submit time (most of them), so `--max-cost` needs `--cost-policy estimate`. Other billing units (tokens, megapixels), no readable list, or one older than 7 days: `unknown`. Over MCP, Atlas images and video are not priced. |

Any other command or model has estimate status `unknown`, never $0, and
`--max-cost` refuses it.

### Image and video prices

`multix generate image|video --estimate` runs the provider command and prices
its default model (env overrides such as `REPLICATE_IMAGE_MODEL` apply). Prices
checked on 2026-12-16:

| Command | Default model | Price (USD) | Source |
| --- | --- | --- | --- |
| `gemini generate` | `gemini-3.1-flash-image` | $0.045 / $0.067 / $0.101 / $0.151 per 0.5K / 1K / 2K / 4K image, plus input and text/thinking tokens | [Gemini API pricing](https://aistudio.google.com/docs/pricing) |
| `gemini image-to-image` | `gemini-2.5-flash-image` | $0.039 per image, plus tokens | same |
| `minimax generate`, `minimax image-to-image` | `image-01` | $0.0035 per image | [MiniMax pricing](https://platform.minimax.io/docs/guides/pricing) |
| `minimax generate-video` | `MiniMax-Hailuo-2.3` | $0.28 (768P 6 s), $0.56 (768P 10 s), $0.49 (1080P 6 s, the default) per video; 1080P 10 s has no price | same |
| `openrouter generate` | `google/gemini-3.1-flash-image` | image output $60 / 1M tokens: $0.0672 per 1K image (Google's token counts), plus prompt/text tokens | [OpenRouter endpoints](https://openrouter.ai/api/v1/models/google/gemini-3.1-flash-image/endpoints) |
| `openrouter image-to-image` | `google/gemini-2.5-flash-image` | $0.0387 per image, plus tokens | same, for that model |
| `fal image` | `fal-ai/flux/schnell` | $0.003 per megapixel, rounded up per image | [fal model page](https://fal.ai/models/fal-ai/flux/schnell) |
| `fal video` | `fal-ai/kling-video/v1.6/standard/{text,image}-to-video` | $0.056 per second (5 or 10 s) | [fal model page](https://fal.ai/models/fal-ai/kling-video/v1.6/standard/text-to-video) |
| `replicate image` | `black-forest-labs/flux-schnell` | $0.003 per image | [Replicate model page](https://replicate.com/black-forest-labs/flux-schnell) |
| `replicate video`, `cloudflare generate-video` | `prunaai/p-video` | $0.02 / $0.04 per second at 720p / 1080p, draft $0.005 / $0.01 (Cloudflare video is billed by Replicate) | [Replicate model page](https://replicate.com/prunaai/p-video) |
| `byteplus generate`, `byteplus image-to-image` | `seedream-4-0-250828` | $0.03 per output image | [BytePlus ModelArk pricing](https://docs.byteplus.com/en/docs/ModelArk/model-pricing) |
| `runway image` | `gen4_image` | 5 credits (720p) or 8 credits (1080p) per image, $0.01 per credit | [Runway API pricing](https://docs.dev.runwayml.com/guides/pricing/) |
| `runway video` | `gen4.5` | 12 credits per second | same |
| `atlas image`, `atlas video` and their image-input forms | `black-forest-labs/flux-schnell`, `bytedance/seedance-v1-pro-fast/*` | Atlas's live list | [Atlas pricing](https://www.atlascloud.ai/pricing/models) |
| `gemini generate-video`, `gemini image-to-video` | `gemini-omni-1.2-flash` with `--model` (the default `gemini-omni-1.1-flash` has no price) | video output $12 / 1M tokens: $0.0232 / $0.0695 / $0.1043 / $0.2085 per second at 360p / 720p (default) / 1080p / 4k, plus input tokens; no `--duration` is priced at up to 15 s, the longest the model may pick | [Gemini API pricing](https://aistudio.google.com/docs/pricing) |
| `openai generate`, `openai image-to-image` | `gpt-image-2` (Image API; `--driver codex` is not priced) | OpenAI's output cost per image: low $0.006 / $0.005, medium $0.053 / $0.041, high $0.211 / $0.165 at 1024x1024 / 1024x1536 or 1536x1024, plus text and image input tokens; `--size auto` is not priced (the model may pick sizes up to a 3840 px edge) | [OpenAI image generation guide](https://developers.openai.com/api/docs/guides/image-generation) |
| `openrouter image-to-video` | `google/veo-3.1` | $0.40 per second at 720p/1080p, $0.60 at 4K (with audio, Veo's default; without audio $0.20 / $0.40); `--duration` 4, 6 or 8, up to 8 s when unset | [OpenRouter video models](https://openrouter.ai/api/v1/videos/models) |
| `openrouter image-to-video` | `meta/muse-video-2` | Image references at 720p, 4–30 seconds, $0.08 per second. No verified price for `--no-generate-audio`. | [OpenRouter video models](https://openrouter.ai/api/v1/videos/models) |
| `byteplus video`, `byteplus image-to-video` | `dreamina-seedance-2-0-260128` (the default) or another [listed Seedance 2.0, 2.5 or 2.6 model](/commands/byteplus/#seedance-video) with `--model`; the legacy names `seedance-2.0`, `-fast` and `-pro` are priced as the ID multix sends for them | BytePlus's own 5 s 16:9 examples at list price: $0.07 / $0.152 / $0.374 / $0.778 per second at 480p / 720p / 1080p / 4K for the default, the [other models' prices](/commands/byteplus/#seedance-video) on the BytePlus page; billed by the video tokens it reports, which grow with the frame size, so an estimate whose high end uses the largest frame of any aspect ratio at the resolution (at most 4.6% above 16:9); `--duration -1` is priced at up to the longest video the model makes | [BytePlus ModelArk pricing](https://docs.byteplus.com/en/docs/ModelArk/model-pricing) |
| `topview run` (Topview T1, MiniMax H3, Wan 3.0, GPT Image 2 routes) | the route | `saleUnitUsd` of the matching row of TopView's public catalog (cached 24 h, fetched only when a price is asked for) times the seconds or images; resolution, duration and quality from `--input` or the route's API default; pixel dimensions (WxH) in GPT Image 2's `size` or `aspect_ratio` take the 4k tier; a run with a reference video (Topview T1 `video_url`, Wan 3.0 `reference_video`) is not priced, because its input seconds are billed too; the charge is settled by `charged_usd` | [TopView API Platform catalog](https://platform.topview.ai/pricing) |

Not priced, and why (`--estimate` reports `unknown` with this reason; `--max-cost` refuses):

| Command | Reason |
| --- | --- |
| `gemini generate-video`, `gemini image-to-video` (default model) | Google's pricing page prices `gemini-omni-1.2-flash` but not the default `gemini-omni-1.1-flash`; pass `--model gemini-omni-1.2-flash`. Veo models are not priced. |
| `openrouter image-to-video` (other models) | Prices are available for `google/veo-3.1` and `meta/muse-video-2` only. |
| `leonardo generate`, `image-to-image`, `video`, `image-to-video`, `upscale` | Leonardo bills API credits; the credits per generation come only from its signed-in pricing calculator, and it publishes no USD price per credit or per run. The credits a run reports (`apiCreditCost`) are recorded in `usage.credits`. |
| `cloudflare generate` | Workers AI bills flux-1-schnell per 512x512 tile ($0.0000528) and per step ($0.0001056), and Cloudflare does not document the output size, so the tile count is not known. |
| `heygen model-video`, `heygen lipsync` | HeyGen's API price table opens only after sign-in, its public pricing article carries no rates as text, and its quote endpoint answers per account. |
| `topview run` on Seedance routes | Billed by completion tokens, which TopView counts only after the run. Over MCP, `topview run` is not priced. |
| `vieneu tts` | VieNeu bills plan tokens per character (times its engine and global multipliers) and publishes no USD price; the run reports VieNeu's `tokens_charged`. A `--mode local` run goes to your own server, whose cost multix cannot know. |

Receipts: when the provider reports the charge, the run's `cost` receipt is `settled` with `actual_source: "provider_reported"`: TopView's `charged_usd`, and OpenRouter video's `usage.cost` on the status read (`openrouter video-status`), which settles the operation its submit started.

### Pricing catalog

Prices live in a versioned catalog (`multix.pricing/v1`,
[`src/budget/pricing-catalog.ts`](https://github.com/mrgoonie/multix-cli/blob/main/src/budget/pricing-catalog.ts)):
USD per unit, dated price windows (promotions and scheduled changes), billing
tier, `last_checked`, source URL and a verified flag. A price that is missing,
unverified, or last checked more than 120 days ago resolves to `unknown`.
Within 24 hours of a price change the high end uses the higher price; a price
that ends within 24 hours with no known next price is `unknown`.

Prices as checked on 2026-10-26, ElevenLabs Sound Effects, Music and Speech to Text on 2026-11-12, Fish S3 Pro on 2026-12-16 (`--estimate` shows the rate in force):

| Rate id | Models | Price (USD) |
| --- | --- | --- |
| `gemini/gemini-3.8-flash-tts@paid-standard` | `gemini-3.8-flash-tts` | $0.50 / 1M input tokens, $9 / 1M audio tokens; from 2027-01-01: $1 and $18 |
| `gemini/gemini-3.8-flash-lite-tts@paid-standard` | `gemini-3.8-flash-lite-tts` | $0.50 / 1M input tokens, $6 / 1M audio tokens; from 2027-01-01: $1 and $12 |
| `gemini/gemini-3.1-flash-tts-preview@paid-standard` | `gemini-3.1-flash-tts-preview` | $1 / 1M input tokens, $20 / 1M audio tokens |
| `gemini/gemini-2.5-flash-preview-tts@paid-standard` | `gemini-2.5-flash-preview-tts` | $0.50 / 1M input tokens, $10 / 1M audio tokens |
| `gemini/gemini-2.5-pro-preview-tts@paid-standard` | `gemini-2.5-pro-preview-tts` | $1 / 1M input tokens, $20 / 1M audio tokens |
| `elevenlabs/multilingual@api` | `eleven_v4`, `eleven_v3`, `eleven_multilingual_v2` | $0.08 / 1K characters |
| `elevenlabs/flash-turbo@api` | `eleven_v4_turbo`, `eleven_flash_v2_5`, `eleven_flash_v2`, `eleven_turbo_v2_5`, `eleven_turbo_v2` | $0.04 / 1K characters |
| `elevenlabs/sound-effects@api` | `eleven_text_to_sound_v2` (`elevenlabs sfx` only) | $0.12 / minute of sound |
| `elevenlabs/music@api` | `music_v1`, `music_v2`, `music_v2_5` (`elevenlabs music` only) | $0.15 / minute of music |
| `elevenlabs/scribe@api` | `scribe_v3`, `scribe_v2`, `scribe_v2_medical` (`elevenlabs transcribe` only) | $0.20 / hour of input audio |
| `fish/s3-pro@api` | `s3-pro` | $15 / 1M UTF-8 bytes |
| `fish/s3-pro-free@api` | `s3-pro-free` | $0 (the free model's limits are not modelled) |
| `fish/s2-pro@api` | `s2.1-pro`, `s2-pro` | $15 / 1M UTF-8 bytes |
| (no entry) | `s2.1-pro-free` | Unknown: deprecated, replaced by `s3-pro-free`; Fish no longer lists a price for it |
| `fish/s1@api` | `s1` | $15 / 1M UTF-8 bytes |
| `fish/drama-3@api` | `drama-3` | $10 / 1M UTF-8 bytes (promotion until 2026-11-12T17:00Z), then $50 |

OpenRouter speech and transcription prices are copied from OpenRouter's public
models catalog (`/api/v1/models?output_modalities=speech` and
`?output_modalities=transcription`, the same lists `multix openrouter
speech-models` and `multix openrouter transcription-models` print), with rate
ids `openrouter/<name>@api` and the model ids and canonical slugs OpenRouter
lists. That list shows each model's cheapest endpoint, but OpenRouter can route
a request to any of them, so each price is the highest among the model's
endpoints (`/api/v1/models/<id>/endpoints`); for example
`openai/whisper-large-v3-turbo` is priced at $0.0000111/s, not $0.00000333/s.
Character prices count emoji and other astral characters twice in the high end. Transcription models priced per token (`google/gemini-3.5-transcribe`,
`openai/gpt-4o-transcribe`, `openai/gpt-4o-mini-transcribe`) and the MAI
Transcribe models, whose price unit is not stated, stay `unknown`. The OpenRouter
prices of Fish Audio Drama 3 and Gemini 3.8 TTS end with their direct-API price
changes (2026-11-12 and 2027-01-01) and become `unknown` until re-checked.

Gemini prices are the paid Standard tier; the free tier costs nothing (Lyria has no free tier).
ElevenLabs subscription plans spend credits instead of USD. The `fish/*` rates
price the native Fish Audio API (`fish tts`, `speech generate --provider fish`,
`fish voice-design`);
OpenRouter's `fish-audio/*` models have their own `openrouter/*` rates (`openrouter tts`,
`speech generate --provider openrouter`), and multix never switches between the
two routes on its own.

### Cost receipt

Every `--json` envelope of a provider command, and its history entry, carries
a `cost` receipt (`multix.cost/v1`):

| Field | Meaning |
| --- | --- |
| `operation_id` | The logical operation the run belongs to; see `MULTIX_OPERATION_ID` below. |
| `role` | `charge` (sent a billable request), `observation` (status reads or downloads only) or `none` (sent nothing). |
| `status` | `settled` (provider-reported, or $0 because nothing was sent or the provider refused every billable request with a 4xx), `computed` (measured usage at the catalog price), `uncertain` (a billable request was sent and the run failed or was cut off), `unknown`. |
| `estimate` | The pre-flight range in short form, with rate id, source and `last_checked`. |
| `provider_reported` | `cost_usd` and `credits` as the provider reported them; `null` when not reported, which is not $0. |
| `actual_usd`, `actual_source` | The actual cost and where it came from: `provider_reported`, `computed_from_usage`, `list_price` (the provider's list price for exactly this request, when it reports no cost: an Atlas Cloud 3D prediction without `data.price`), `no_request` or `refused`. `null` when unknown or uncertain. |
| `measured` | Units the actual was computed from. |
| `variance_usd` | Actual minus expected estimate. |
| `max_cost_usd`, `policy` | The `--max-cost` limit and policy, when set. |

Text mode prints a one-line `Cost: …` receipt on stderr.

`MULTIX_OPERATION_ID` names the logical operation, so its runs are counted
once: status polls and downloads add nothing, a replayed receipt counts once,
a provider-reported figure settles the operation, and only each distinct paid
submit (a resubmit is billed again) adds its cost. A run that sent nothing never
lowers the operation's cost. The default is
`<provider>:<id>`, where the id is the run's `job` (which never names an
uploaded input file or a rejected call), else the first id any response
returned, or `run:<history id>` when the provider returned no id.
Set it in the shell for the run; a project `.env` cannot set it.

## Run history

Each provider command appends one line to `~/.multix/history.jsonl` (file mode
0600, rotated at 20 MB): id, time, duration, command, provider, model (`model_requested`, `model_resolved`, `job`), argv
(values of options named like key, token, secret or password are redacted, and so
are `user:password@` and the query string of any URL, given whole, as `--opt=<url>` or
inside text, with a parameter named like a credential: `sig`, `token`, `key`, `auth`,
`policy`, `X-Amz-*`, `X-Goog-*` and so on; plain queries such as `watch?v=` are kept
so `multix rerun` can replay them; `next[]` uses the same argv),
outcome and error code, outputs with size and hash, provider usage (tokens,
cost, credits, metrics), HTTP counts and provider ids. Keys and signed URLs are
never written.

```bash
multix history                      # last 20 runs
multix history --failed --since 1d  # failures today
multix history show last            # one run in full (id, id prefix, last, last-N)
multix history stats --by model     # runs, success rate, p50/p90 time, cost, credits, tokens
multix rerun h_mfz3k2ab1c9d         # run it again (extra args are appended)
```

`history stats` skips `--dry-run` and `--estimate` runs and counts each
operation's cost and credits once (a task's cost and credits show once,
normally on its submit run's row, however many `status` runs repeat them), from
known figures only; `cost_uncertain_ops` and
`cost_unknown_ops` count the operations whose cost is uncertain or unknown, so
`cost_usd` is a lower bound when either is present.

`MULTIX_HISTORY=0` turns the ledger off. `MULTIX_HISTORY_FILE` moves it (shell
or `~/.multix/.env` only, not a project `.env`).

`multix history sync` uploads the ledger to a multix server for
[usage reports](/guides/usage-and-budgets/#add-runs-from-the-cli). It is opt-in and
never sends arguments, paths or error text.

`multix library list`, `get` and `download` find earlier files in the
[media library](/guides/media-library/) of a multix server. Keep a file's `ref`
(`multix://media/med_…`): links expire, references do not.
Pass that `ref`, or `@project/alias`, wherever a command takes a media file
(`--ref multix://media/med_…`); the command downloads it first and lists it in
`media_inputs`. In a prompt it is only text. `multix library actions <id>` lists
the commands that take a file and `multix library resolve <ref>` shows which
version a reference names. See
[Use your files in commands](/guides/media-library/#use-your-files-in-commands).

Before you pay for a result the user may already have, look for it: `library list -q`,
then `library provenance <id>` for its prompt and settings. If more than one file
fits, ask which one. `library lineage`, `uses`, `versions` and `compare` show how files
belong together. `library rerun <id> --preview` shows the price and what is missing for
making a file again; without `--preview` it is a new paid run. Do not fill in a missing
or retired value yourself: ask. `--reuse` hands out an equal earlier result at no new
cost. See [How a file was made](/guides/media-library/#how-a-file-was-made).

`multix library edit`, `tags`, `folders`, `projects` and `collections` label and sort
them,
`multix library upload <files...>` adds files, and
`multix library sync on` sends the files of later runs there. Use either only when
the user asks. When the server refuses a request, `error.remote_code` holds its own
code, such as `storage_not_configured`. `error.code` then says what kind of refusal
it was: `INVALID_KEY` (the server's API key), `CONFIG_ERROR` (a missing scope or
workflow authorization), `BUDGET_EXCEEDED` (a budget or cost cap on the server) or
`INVALID_INPUT`. Do not get around a missing permission or a budget: tell the user.

`multix library shares create <file>` makes a public link that anyone can open. Do it
only when the user asks to share that file: say who can see it and until when, and
give them `data.url`, which is shown once. When `originals_public` is true, tell
them the file is already public at its bucket address, so revoking the link does not
take it back. Never put a password in an argument: use `--password-file`.

`multix library trash add <ids...>` hides files and `trash restore` brings them back;
run it with `--dry-run` first and tell the user which public links stop showing them.
`library cleanup` and `trash purge` print a preview with a `plan`. Show the preview,
and run the command again with `--plan` only when the user agrees to exactly that. A
purge cannot be undone: never choose files for it, add `--skip-wait` or work around a
blocker yourself. See [Trash and cleanup](/guides/media-library/#trash-and-cleanup).

`multix library backups create` writes an encrypted backup of the library's records.
The recovery key is for the user alone: have them create it with `backups key --save-to
<file>`, and never print it or read that file. Before `backups restore <backup>`, run it
with `--preview`; on `storage_map_needed`, ask where the files are now instead of picking
a `--map`. A `partial` restore exits with `1`: report what is missing. See
[Library backups](/guides/library-backups/).

When several paid steps depend on each other, use a
[workflow](/guides/workflows/) on the server instead of a chain of commands:
`multix workflow plan <skill> --input name=value` shows every step and the whole
price and starts nothing. Show it to the user and let them authorize the revision
and digest; do not authorize it for them. After `multix workflow run`, a step in
`unresolved_steps` may have cost money: tell the user and check its job before you
run anything again.

`multix catalog usage` groups the same ledger by offering, provider, model, task
or command, and `multix catalog compare` prices one exact request across
offerings before you run it; see [Catalogue](/commands/catalog/).

## Safe command workflow

- Do not print or request secret values; `multix check` reports which keys are
  set.
- Use explicit `--input`, `--output`, and provider flags when reproducibility
  matters.

## Capability map

| Need | Start with |
| --- | --- |
| Compare providers, models and prices for one exact request; your usage, ratings and notes | [Catalogue](/commands/catalog/) |
| Compare or pick providers of the same model and tier under your own policy (`routing` in the envelope) | [Provider routing](/guides/provider-routing/) |
| Analyze or transcribe files | [Gemini](/commands/gemini/) |
| Speech from any TTS provider: compare models by language, one request shape | [Speech](/commands/speech/) |
| Generate or edit images, speech, or transcription | [OpenAI](/commands/openai/) |
| MiniMax image, video, speech, or music | [MiniMax](/commands/minimax/) |
| Routed image, image-to-video, speech, or transcription | [OpenRouter](/commands/openrouter/) |
| Leonardo image IDs, video, or upscale jobs | [Leonardo](/commands/leonardo/) |
| Seedream, Seedance, reference video, or 3D | [BytePlus](/commands/byteplus/) |
| Workers AI image/speech or AI Gateway video | [Cloudflare](/commands/cloudflare/) |
| Voice workflows, dubbing, or generated audio | [ElevenLabs](/commands/elevenlabs/) |
| Native Fish Audio speech: Drama 3, multi-speaker turns, pronunciation dictionaries | [Fish Audio](/commands/fish/) |
| Vietnamese speech on the hosted VieNeu Cloud API v4, streaming, or resumable long-text jobs; or on your own VieNeu-TTS server | [VieNeu](/commands/vieneu/) |
| Any fal.ai queue model, image, or video | [fal.ai](/commands/fal/) |
| WaveSpeedAI 3D models such as Seed3D, Tripo H3.1, Hunyuan Rapid or Meshy, including resumable async jobs | [WaveSpeedAI](/commands/wavespeed/) |
| Any Atlas Cloud model, or a resumable async image/video/audio/3D job | [Atlas Cloud](/commands/atlascloud/) |
| Any Replicate model, image, or video; resume/cancel by prediction ID | [Replicate](/commands/replicate/) |
| Runway Gen-4.5 / Gen-4 Turbo video or Gen-4 images; resume/cancel by task ID | [Runway](/commands/runway/) |
| Avatar video from a prompt (Video Agent) or an exact script, video translation, lipsync | [HeyGen](/commands/heygen/) |
| Any image or video model in Sume's catalog (including lip-sync and captions) with one key; resume/cancel by job ID | [Sume](/commands/sume/) |
| Product marketing video from a URL or materials, talking or product avatars, product shots; TopView API Platform models | [TopView](/commands/topview/) |
| Image or video from many vendors (Seedance, Veo, Kling, Gemini image, Seedream) on one reseller key; price quote; resume by task ID | [ToAPIs](/commands/toapis/) |
| Pay-as-you-go image generation and editing (GPT-Image, Gemini Nano Banana, Qwen Image, MiniMax H3) on one gateway key with live pre-flight price estimates | [IteraCompute](/commands/iteracompute/) |
| Muse Image 2 images or edits, Muse Video 2 video with sound, Muse Voice Transcribe speech-to-text (with diarization), or Segment Anything (SAM 3.1) boxes and masks on one Meta key; resume a video by ID | [Meta](/commands/meta/) |
| Convert a document or optimize media locally | [Media and documents](/commands/media-and-documents/) |
| Self-update the CLI | [Command overview](/commands/#self-update) |

Treat `--help` and a successful local check as the source of truth when they
differ from any saved documentation.
