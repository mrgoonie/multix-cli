---
title: Gemini commands
description: Use Gemini for multimodal analysis, document extraction, image/video generation, speech, and Lyria music.
---

Gemini commands require `GEMINI_API_KEY`. Extra keys in `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, … are used when a key hits its quota; see [Environment variables](/reference/environment/#gemini-key-rotation). Run `multix gemini <command> --help`
before automating a workflow.

## Typed decisions

Use `gemini decide` when a program needs a value and a confidence estimate. Ask independent questions over one shared text, images, videos, audio files or PDFs. Give each question its own instructions. The model cannot see other answers.

```bash
multix gemini decide --files take.mp4 --questions '{"bag":{"type":"noul","instructions":"Does the courier visibly put the bag down?"}}'
multix gemini decide --text "Exterior at dawn" --questions checks.json --output decisions.json
```

Supply `--text`, `--files <paths...>` or both, and an inline question map or a local `.json` file. The [Decisions API](https://aistudio.google.com/docs/decisions-api) accepts 1–1,000 questions within a shared 262,144-token limit.

| Question | How to read the answer |
|---|---|
| `noul` | Probability of yes, from 0 to 1. Optionally define `criteria.true_description` and `false_description`. |
| `choice` | Map option IDs to descriptions in `criteria`. Inspect the winning option and all probabilities. Include an unknown category if no label may fit. |
| `score` | Supply ordered descriptions from lowest to highest in `criteria`. The score is an expected level starting at 0 and can be fractional. Check the distribution before acting. |

Each answer has `confidence`. Route uncertain answers to a reviewer. The JSON includes `model`, `answers`, `usage` and `costUsd` at list price. Only input tokens are billed. Use `--estimate` before setting `--max-cost`. Default model `gemini-decision-2` also accepts a switch to `--model gemini-decision-1`. Recheck thresholds when changing models. Image, video and PDF resolution defaults to `medium`, with `low` and `high` available.

Over MCP use `multix_decide` with a `questions` object and `text` or `files`. The [REST API](/guides/rest-api/) accepts `POST /api/v1/decisions` with job options and inputs. Use [video QA](/guides/video-analysis/) for scores tied to source time ranges and saved file versions.

## Analyze, transcribe, and extract

`analyze`, `transcribe` and `extract` default to Gemini Helium (`gemini-helium`).
To switch models, pass `--model` or set `MULTIMODAL_MODEL`, which takes precedence
over `GEMINI_MODEL`. Alternatives include `gemini-4-carbon`, `gemini-4-neon`,
`gemini-4-hydrogen` and `gemini-3.8-flash`. The separate `multix doc convert`
command also defaults to Helium and accepts `--model` to override it.

Pass one or more local files with `--files`. Choose `text`, `json`, `csv`, or
`markdown` output where supported. Files over 20 MB are streamed from disk to
the Gemini Files API, which accepts files up to 2 GB (2,000,000,000 bytes); a
larger file is rejected before anything is uploaded. The upload may take as
long as the file needs at 1 MB/s plus one minute (about 35 minutes for 2 GB)
before it times out; on a slower link, set `MULTIX_UPLOAD_MIN_KBPS` to the speed
to allow for, in kilobytes per second (for example `500` for 0.5 MB/s).

```bash
multix gemini analyze --files photo.jpg clip.mp4 --model gemini-4-neon --prompt "Describe the scene"
multix gemini transcribe --files interview.mp3 --format markdown
multix gemini transcribe --files interview.mp3 --model gemini-transcribe-1 --format json
multix gemini extract --files report.pdf --prompt "Extract tables as JSON" --format json
```

For word timestamps, choose [Gemini Transcribe 1](https://aistudio.google.com/docs/models/gemini-transcribe-1)
with `--format json`. Each successful result includes the transcript in `response`
and a `words` array with `word`, `startOffset` and `endOffset`. The other formats
show time ranges per segment when available. Transcribe 1 accepts recorded audio
up to 8 hours per file and rejects video and custom `--prompt` values. Use
Helium for those inputs. The CLI waits up to 10 minutes for each synchronous
Transcribe 1 request, separate from any file upload.

Use `-` as a file name to read piped stdin. The type is detected from the
content (common image, audio, video, PDF and UTF-8 text formats). When it
cannot be detected the command stops and asks for `--stdin-ext`. `-` may appear
once and can be mixed with other files, and results label it `<stdin>`. Piped
input is limited to 2 GB. It is copied to a private temporary file that is
removed when the command finishes or is interrupted with Ctrl+C; a hard kill
can leave it in the system temp folder. If nothing arrives on stdin, a hint is
printed after two seconds. In Windows PowerShell 5.1, piping binary data between
programs corrupts it; use PowerShell 7.4+, cmd or Git Bash instead.

```bash
cat screenshot.png | multix gemini analyze --files - --prompt "What is shown?"
curl -s https://example.com/talk.mp3 | multix gemini transcribe --files - --stdin-ext mp3
```

## Images

`generate` and `image-to-image` (alias `i2i`) default to Nano Banana 3
(`gemini-nano-banana-3`). Use `--model` for a single run, or set `IMAGE_GEN_MODEL`
or `GEMINI_IMAGE_GEN_MODEL` in that order of priority. Other options include
`gemini-3.1-flash-image` (Nano Banana 2), `gemini-3.1-flash-lite-image` and
`gemini-3-pro-image`. Both commands reject retired Imagen models.

```bash
multix gemini generate --prompt "A mountain lake" --aspect-ratio 16:9 --size 8K
multix gemini i2i --prompt "Make it watercolor" --ref ./photo.jpg --ref ./style.png --size 2K
```

- Nano Banana 3 offers `--size 1K` (default), `2K`, `4K` and `8K`. Only this
  model accepts `8K`. Nano Banana 2.1 (`gemini-nano-banana-2.1`) goes up to
  `4K`. The CLI allows five minutes per request at `4K` or `8K`.
- `generate` defaults to `1:1`. Edits keep the input ratio unless you pass
  `--aspect-ratio`. Repeat `--ref` to combine images. Nano Banana 3 supports
  `21:9` and panoramic `1:4`, `4:1`, `1:8` and `8:1`. At `8K`, the output is
  8192 × 8192 for `1:1` or 10880 × 6120 for `16:9`.
  [Google's image size table](https://aistudio.google.com/docs/image-generation?generate-content=true#aspect-ratios-and-image-size)
  lists the dimensions for each ratio.
- `--output` copies the first image to the given path. With `generate --num-images`
  (1–4), requests run one at a time. If a later request fails, multix keeps the
  images already saved and suggests a command for the remaining count.

## Video

`generate-video` and `image-to-video` (alias `i2v`) use
[Gemini Omni 1.2 Flash](https://aistudio.google.com/docs/omni)
(`gemini-omni-1.2-flash`) by default through the Interactions API. Use
`--model` or `VIDEO_GEN_MODEL` to override it. Video generation requires billing.

```bash
multix gemini generate-video --prompt "Ocean waves" --resolution 1080p --duration 15
multix gemini generate-video --prompt "A cat walks in" --reference-images ./first.png ./last.png
multix gemini i2v ./first-frame.png --prompt "camera pans left" --last-frame ./last-frame.png
```

- `--resolution` accepts `360p`, `720p` (default), `1080p` or `4k`.
  `--aspect-ratio` accepts `16:9` (default) or `9:16`.
- `--duration` defaults to 10 seconds. Choose 3–15 whole seconds for a text
  prompt, a single opening frame or 3–6 subject images.
- With `generate-video --reference-images`, one image sets the opening frame,
  two set the opening and closing frames, and 3–6 guide subject appearance.
  Two-frame interpolation, including `i2v --last-frame`, allows 3–10 seconds.
- Each request is stored and runs in the background. The interaction id is
  written to `gemini_omni_<timestamp>-<random>.json` in the output directory before
  polling starts. On success stdout prints `Generated video: <path>` and
  `Interaction ID: <id>`.
- `--no-wait` submits, prints `{interaction_id, status, session}` as JSON and
  exits. `--wait-timeout <ms>` (default 15 minutes) is one deadline for the
  whole run up to the finished video: uploads, the submit and polling all
  count against it, and once it has run out nothing is submitted. A submit
  that has started may still take up to 2 minutes, so an accepted (billed)
  job never loses its id. Saving the finished video has its own budget (up to
  5 minutes for the file to become ready, then up to 10 minutes to download).
- A video that comes back inline is read only up to the base64 size of
  `MULTIX_MAX_DOWNLOAD_MB` plus 64 MB of JSON, and never more than 384 MB; a
  larger one fails at once with a `video-status` resume command instead of
  being downloaded on every poll.
- `--no-store` sends one synchronous request that Google does not keep: the
  result cannot be edited, extended or resumed, and `--no-wait` cannot be
  combined with it.
- `--upload-timeout` is deprecated and ignored; `--no-thumb` applies to Veo
  only.

### Edit and extend

Supply a completed interaction (`--interaction-id`) or a local clip (`--video`)
uploaded to the Files API. Both commands default to `gemini-omni-1.2-flash`
and accept an Omni `--model` and up to six `--reference-images`.

- `edit-video` changes a clip up to 15 seconds long.
- `extend-video` uses the final 10 seconds of the source as context and appends
  3–10 seconds per turn (default 10). The returned video includes the original
  and can be at most 30 seconds long. For a 24-second source, choose
  `--duration 6` or less.

```bash
multix gemini edit-video --prompt "make it night time" --interaction-id <id>
multix gemini edit-video --prompt "add falling snow" --video ./clip.mp4 --reference-images ./snow.png
multix gemini extend-video --prompt "the camera follows the ball out the door" \
  --interaction-id <id> --duration 6
```

Without `--resolution` or `--aspect-ratio` the result keeps the source format.
`extend-video --video` cannot take `--aspect-ratio` (the API refuses it for an
extension); the continuation keeps the source frame.

With `--video` the request names the task (`edit` or `extend`). With
`--interaction-id` the API does not accept a task, so multix starts the prompt
with `Edit this video:` or `Extend this video:` unless it already says so.
Without it the model guesses from the wording: "the ball turns blue" sent as an
extension came back as an edit.

In the EEA, Switzerland and the UK, editing and extension are available only
for model-generated videos through `--interaction-id`. Stored interactions
and uploaded files expire. Files API uploads last about 48 hours.

### Status, resume and cancel

```bash
multix gemini video-status <id>                      # JSON summary
multix gemini video-status <id> --download --output ./clip.mp4
multix gemini video-cancel <id>
```

`video-status` prints only JSON (or the saved path with `--download`) on
stdout, never file URIs or media bytes; progress goes to stderr, so the output
can be piped to `jq`. It exits non-zero when the interaction failed, was
cancelled or is incomplete. `--wait` polls until it finishes; `--download`
saves a completed video. `video-cancel` reads the interaction first and leaves
a finished one as is.

### Keys and cost

With several keys in the [rotation pool](/reference/environment/#gemini-key-rotation),
only the submit rotates, and only on a rate limit. The key that accepted the
request is used for polling and download, and follow-ups use the key whose
project holds the interaction. A network failure on submit is not retried,
because the video may already be generating and billed.

The session estimates cost from reported usage at
[Google's Omni 1.2 Flash rates](https://aistudio.google.com/docs/pricing#gemini-omni-1.2-flash).
Per million tokens, video output costs $12, text and thought output $9 and
input $1.50. A 10-second 720p clip costs about $0.70 for video output alone.
Google's bill determines the final amount.

### Migrating from Veo

Google retired Veo 3.0, the Veo 3.1 previews and `gemini-omni-flash-preview`.
Requests for the deprecated `gemini-omni-1.1-flash` now route to
`gemini-omni-1.2-flash`. Remove the old model override to use the new default.

```bash
# Preserve the 1080p resolution of an earlier Veo workflow
multix gemini generate-video --prompt "Ocean waves" --resolution 1080p
```

An explicit `--model veo-*` (or `VIDEO_GEN_MODEL=veo-*`) still runs the Veo
path, with a shutdown warning for preview models. Veo supports `720p` and
`1080p` (default `1080p`); `--duration`, `--no-store` and `--no-wait` fail with
Veo. Any model that is neither Omni nor Veo is rejected.

## Speech

Use `generate-speech` with `--text` or `--prompt`; repeat `--speaker name:voice`
for up to two speakers.

```bash
multix gemini generate-speech --text "Welcome to multix." --voice Kore --output-format wav
multix gemini generate-speech --text "Joe: Hi. Jane: Hello." --speaker Joe:Kore --speaker Jane:Puck
```

The default TTS model is `gemini-3.8-flash-lite-tts`. Other supported models
are `gemini-3.8-flash-tts`, `gemini-3.1-flash-tts-preview`,
`gemini-2.5-flash-preview-tts`, and `gemini-2.5-pro-preview-tts` (override
with `--model` or `GEMINI_TTS_MODEL`). The Gemini 3.8 models (`gemini-3.8-flash-tts`,
`gemini-3.8-flash-lite-tts`) read text verbatim and accept a `--style`
delivery direction instead of inline prompt cues:

```bash
multix gemini generate-speech --text "Welcome to multix." \
  --model gemini-3.8-flash-tts --voice Kore --style "cheerful and friendly"
```

`--style` requires a Gemini 3.8 TTS model and is rejected for older models.

## Music

`generate-music` makes music with Google Lyria through the Interactions API.
The default `lyria-3-clip-preview` returns a 30-second MP3 clip; `lyria-3.5`
returns a full song of up to about 3 minutes, as MP3 or, with
`--output-format wav`, WAV. `lyria-4` (paid tier only) returns a song of about
45 seconds to 5 minutes (steer the length in the prompt) as 48 kHz stereo MP3
or WAV. Override the default with `--model` or `GEMINI_MUSIC_MODEL`.

```bash
multix gemini generate-music --prompt "upbeat synthwave with a driving bassline"
multix gemini generate-music --model lyria-3.5 --output-format wav \
  --prompt "warm acoustic folk ballad, female vocals" --lyrics-file lyrics.txt
multix gemini generate-music --prompt "a soundtrack for this scene" --image scene.png
```

- `--lyrics` or `--lyrics-file` (UTF-8, up to 64 KB) adds lyrics to the
  prompt; section tags such as `[Verse]` and `[Chorus]`, and timings such as
  `[0:00 - 0:15] Intro`, steer the structure.
- `--image` (repeatable, up to 10 PNG, JPEG, WebP or HEIC images) steers the
  mood on `lyria-3-clip-preview` and `lyria-3.5`. `lyria-4` takes no images and
  refuses `--image` before anything is sent.
- The song is saved as `gemini_music_<stamp>.mp3` (or `.wav`). Lyrics or a song
  structure the model returns are saved next to it as `gemini_music_<stamp>.txt`.
- Lyria is billed per song (US$0.04 for a clip, US$0.08 for a `lyria-3.5`
  song, US$0.10 for a `lyria-4` song or edit turn, no free tier), so
  `--estimate` and `--max-cost` work. A key without billing gets an error and
  nothing is generated.
- The request runs as a stored background interaction. Its id is printed and
  written to `gemini_lyria_<stamp>.json` before the command polls for the
  song (`--wait-timeout`, default 600000 ms). If the wait times out or the run
  is interrupted, the song keeps generating and is already billed: fetch it
  with the `music-status` command the error prints instead of running
  `generate-music` again. `--no-wait` prints the id and exits.
- The submit is sent once: after a timeout or a dropped connection before the
  id arrives it is not re-sent, because Google may already have generated and
  billed the song; the error is `UNKNOWN_REMOTE_STATE` and not retryable. Only
  a rate-limit answer moves on to the next `GEMINI_API_KEY_<n>` key.

```bash
multix gemini generate-music --model lyria-3.5 --prompt "indie pop" --no-wait
multix gemini music-status <interaction-id>              # JSON status, no audio bytes
multix gemini music-status <interaction-id> --download --output song.mp3
```

`music-status <id>` sends GET requests only and never creates or bills a song.
`--wait` polls until the interaction finishes; `--download` waits if needed,
then saves the song (and any lyrics) and prints its path. It finds the key
whose project owns the interaction among the configured `GEMINI_API_KEY_<n>`
keys. Google keeps stored interactions for a limited time.

### Lyria 4 references and edits

```bash
multix gemini generate-music --model lyria-4 --prompt "upbeat funk, 2 minutes" \
  --audio groove.wav --audio-mode style
multix gemini generate-music --model lyria-4 --previous-interaction-id <id> \
  --prompt "Replace the drums in the second chorus with brushed snare"
```

- `--audio` takes one instrumental MP3 or WAV reference, 3 seconds to about
  5 minutes (307 s), with no singing, speech or humming (Google refuses it with
  `prohibited_content`). Its length is checked before sending (WAV header, or
  `ffprobe` for MP3). A file up to 20 MB is sent inline; a larger one goes
  through the Files API, which keeps it for 48 hours.
- Google picks how the reference is used from the prompt wording.
  `--audio-mode style` adds a sentence asking for a new song in the clip's
  style (Google samples about 30 seconds of it); `--audio-mode arrange` asks to
  build on the clip and keep its timeline.
- `--previous-interaction-id <id>` edits an earlier completed `lyria-4` song
  (describe the change in `--prompt`): it runs on the key whose project stored
  that song, and every turn is billed as a new song. Google keeps stored
  interactions for 55 days; an earlier turn that used a Files API upload
  cannot be followed after that file expires, so keep references under 20 MB
  for long edit chains. One-shot runs are unchanged.

### Lyria RealTime (retired)

Google shut down Lyria RealTime and the Live Music API (`lyria-realtime-exp`)
on 2026-12-15 ([Google's notice](https://aistudio.google.com/docs/realtime-music-generation)).
`multix gemini music-live` is kept only so old scripts get a clear answer: it
refuses before it reads a key or opens a connection, with `CONFIG_ERROR`
(exit code 3 with `--json`; switch commands, retrying never helps). Use
[`generate-music`](#music) instead: `--model lyria-4` (full song, paid
tier), `--model lyria-3.5` (full song) or `--model lyria-3-clip-preview` (30 s
clip). `lyria-realtime-exp` is no longer a verified model, and `multix models`
never offers it as runnable.
