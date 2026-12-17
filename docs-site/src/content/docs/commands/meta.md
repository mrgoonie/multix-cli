---
title: Meta commands
description: Generate and edit images with Muse Image 2, video with sound with Muse Video 2, transcribe speech with Muse Voice Transcribe and segment images or video with Segment Anything Model 3.1 through the Meta Model API on one key, with cost pre-flight and a live model list.
---

Meta commands call the [Meta Model API](https://dev.meta.ai/docs)
(`https://api.meta.ai/v1`) and require `META_API_KEY`, created at
[dev.meta.ai](https://dev.meta.ai/). Meta's own docs call the key
`MODEL_API_KEY`; multix deliberately reads only `META_API_KEY`, because a name
that generic could hold another service's key and send it to Meta.

Meta is the model vendor here, not a reseller. One key covers Muse Image, Muse
Video, Muse Voice Transcribe and Segment Anything Model (SAM). See Meta's
[pricing and rate limits](https://dev.meta.ai/docs/pricing-rate-limits) for
current rates.

## Environment

| Variable | Purpose |
| --- | --- |
| `META_API_KEY` | API key (required for every command, including `meta models`). |
| `META_IMAGE_MODEL` | Default model for `meta image` and `meta edit` (default `muse-image-2.0`; also `muse-image-1.0`). |
| `META_VIDEO_MODEL` | Default model for `meta video` (default `muse-video-2.0`). |
| `META_BASE_URL` | API root override for mocks or proxies; see [Base URL overrides and trust](/reference/environment/#base-url-overrides-and-trust). |

## Models and prices

Pay-as-you-go list prices recorded in multix (checked 2026-12-17):

| Model | Command | Price |
| --- | --- | --- |
| `muse-image-2.0` (default), `muse-image-1.0` | `meta image`, `meta edit` | $0.01 per image returned |
| `muse-video-2.0` | `meta video` | $0.08 per second generated, plus $0.08 per second of input video |
| `muse-voice-transcribe-1.0` | `meta transcribe` | $0.18 per hour of audio |
| `sam-3.1` | `meta segment` | $2.50 per 1,000 images; $0.20 per 1,000 video frames, at least 50 frames per video request |

Muse Video 2 is not available through the API from Illinois or Texas (per
Meta), and it is excluded from zero data retention.

## List models (`meta models`)

```bash
multix meta models          # media models this key can call
multix meta models --all    # also the text models (Muse Wonder, Spark, Ember)
```

`meta models` reads the keyed `GET /v1/models` list and prints each id with
the tasks multix runs it for. The same list feeds
`multix models --task <task> --live`: it is cached per key (the cache file name
carries a short hash of the key, never the key), and each Muse Image, Muse
Video, Muse Voice Transcribe or SAM model in it is shown with the `multix meta`
command that runs it, so a new version appears without a multix release. SAM
is listed under task `analysis`. Without `META_API_KEY` the Meta source is
`unavailable`.

## Generate images (`meta image`)

```bash
multix meta image "a lighthouse at dusk, film grain" --size 1280x720
multix meta image "four sticker designs of a fox" -n 4 --format png
multix meta image "a quick concept sketch" -m muse-image-1.0 --reasoning low
```

- `-n, --count` sets 1-10 images ($0.01 each).
- `--size WIDTHxHEIGHT` (for example `1280x720` or `1024x1536`) or `auto`.
  `muse-image-2.0` returns the exact size, with an aspect ratio from 1:4 to 4:1
  and up to about 4.6 MP.
- `--reasoning low|high` sets `reasoning_strength` (`low` is faster and
  cheaper); `--moderation auto|low` applies to models that enable it.
- `--format png|jpeg|webp` sets Meta's `output_format` (Meta's default is
  `webp`) and keeps it. Without it, multix converts the saved image to WebP
  unless `--no-webp` or `--image-format original` is passed.
- Without `--format`, an `--output` ending in `.png`, `.jpg`/`.jpeg` or `.webp`
  asks Meta for that format and keeps it. If the returned bytes are another
  type, the file is saved with the extension of its real type.

## Edit images (`meta edit` / `i2i`)

```bash
multix meta edit "put @Image1 on the table in @Image2" \
  --image ./mug.png --image ./kitchen.jpg

multix meta edit "turn this into a watercolor" --image https://example.com/photo.jpg
```

- `--image` is required and repeatable (1-10): a local JPEG, PNG, GIF or WebP
  file, or a public `https://` URL. Name the inputs in the prompt as `@Image1`,
  `@Image2`, and so on.
- Takes the same options as `meta image`.

## Generate video (`meta video`)

```bash
multix meta video 'A barista says "Your flat white is ready" and slides the cup forward' \
  --duration 8 --ratio 9:16

multix meta video "@Image1 walks along the beach at sunset" --ref-image ./character.png

multix meta video "continue the shot as the camera pulls back" \
  --previous-video video_abc123 --async
```

- Muse Video 2 makes a 4-30 s, 720p clip with sound. Dialogue in quotes in the
  prompt is spoken. `--duration` takes whole seconds from 4 to 30, or `auto`
  (default 10).
- `--ratio` is one of `16:9`, `4:3`, `1:1`, `3:4`, `9:16`, `21:9` or `auto`
  (default `16:9`). `--resolution` accepts only `720p`.
- Reference media are named in the prompt as `@Image1`, `@Video1`, `@Audio1`:
  `--ref-image` (up to 20), `--ref-video` (up to 5; an MP4 or MOV file, a
  public URL, or the id of a completed `video_…` job) and `--ref-audio` (up to
  5; MP3, WAV, OGG, FLAC or M4A). All are repeatable.
- `--previous-video` continues a clip from its last frame (file, URL or
  `video_…` id).
- Input video (`--ref-video`, `--previous-video`) is billed at $0.08 per second
  of its own length, on top of the generated seconds.
- The job is asynchronous. multix waits (`--wait-timeout`, default 20 minutes)
  and downloads the MP4 to `meta-video-<id>-<stamp>.mp4` in the output
  directory, or to `--output` (a file or directory). `--no-download` prints the
  content URL instead; fetching it needs the bearer key.

## Resume a video (`meta status`)

```bash
multix meta video "a paper boat in the rain" --async   # prints the video id
multix meta status video_abc123                        # current state
multix meta status video_abc123 --wait                 # wait, then download
```

`meta status` takes `--wait`, `--wait-timeout`, `--output` and
`--no-download`. A failed job reports Meta's error code and message, and says
when Meta marks it retryable.

## Transcribe speech (`meta transcribe`)

```bash
multix meta transcribe --input ./interview.mp3
multix meta transcribe --input ./meeting.m4a --mode DIARIZATION --turns
multix meta transcribe --input ./call.wav --keyword multix --language English
```

- `--input` takes an audio file or a public `http(s)` URL. Mono 16-bit PCM WAV
  at 16 or 24 kHz and `.opus` files are sent as they are; anything else is
  converted with ffmpeg to 24 kHz mono 16-bit WAV, so ffmpeg must be
  installed for those inputs.
- One request takes up to 10 minutes and 32 MB of audio. Split longer audio
  first.
- `--mode` is `PUSH_TO_TALK` (default, one turn), `ENDPOINTING` or
  `DIARIZATION` (labels speakers). Muse Voice Transcribe supports 25
  languages.
- `--keyword` (repeatable) biases recognition toward a term; `--language`
  (repeatable) biases toward a language given by name, such as `English`.
- The transcript is printed and saved as `meta-transcript-<stamp>.txt`; with
  `--turns` the full JSON response (turns, timings, speakers) is saved instead.
  `--output` sets the path.

## Segment images or video (`meta segment`)

```bash
multix meta segment "yellow school bus" --image ./street.jpg
multix meta segment "dog" --video ./park.mp4 --direction forward --confidence
```

- The prompt is a short noun phrase naming one kind of object. SAM 3.1 returns
  every match as a box and a mask.
- Pass exactly one of `--image` (JPEG, PNG, WebP or GIF) or `--video` (MP4 or
  MOV, H.264, H.265 or MPEG-4, up to about 10 minutes), as a file or public URL.
- `--mask-encoding lossless|one_bit` (default `lossless`; `one_bit` is several
  times smaller), `--confidence` adds the model's 0-1 confidence to every box
  and mask, and `--direction both|forward|backward` sets video tracking.
- The result is written as JSON (`meta-segment-<stamp>.json`, or `--output`):
  `model`, `prompt`, `kind`, `id`, `usage` and `frames`, each with
  `frame` and `objects`. An object has `id`, `box` (`x1`, `y1`, `x2`, `y2`,
  and the source frame's `w` and `h`), an optional `confidence`, and `mask`
  (`height`, `width`, `encoding`, `data`). An output line multix cannot parse
  is kept verbatim under `parse_errors`, so a paid result is never lost.
- Masks stay in Meta's base85 encoding. Decode them with
  `decodeMaskToRaster` from Meta's `@meta-sam/parser` package.

## Cost pre-flight and `--max-cost`

```bash
multix meta video "a fox in snow" --duration 12 --estimate
multix meta image "a fox in snow" -n 4 --max-cost 0.05
```

- `meta image` and `meta edit` are priced at $0.01 per image, a proven
  ceiling.
- `meta video` is priced from `--duration` (10 s when it is not set). With
  `--duration auto`, or with input video whose length is not read before the
  run, the high end is an estimate, so `--max-cost` needs
  `--cost-policy estimate`.
- `meta transcribe` is priced from the length of a local input file; a URL is
  not measured, so the price is `unknown`.
- `meta segment --image` is $0.0025 per request. Video segmentation is billed
  per frame, which multix does not count before the run, so it is `unknown`
  and `--max-cost` refuses it.
- An unknown price is never reported as `$0`.
