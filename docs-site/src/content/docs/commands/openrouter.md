---
title: OpenRouter commands
description: Generate routed images, submit, poll, or download image-to-video jobs, synthesize speech, and transcribe audio.
---

OpenRouter commands require `OPENROUTER_API_KEY`. Run `multix openrouter
video-models` to discover available video model IDs, `multix openrouter
speech-models` for speech model IDs, and `multix openrouter
transcription-models` for transcription model IDs.

## Images

```bash
multix openrouter generate \
  --prompt "Retro robot in a rainy city" \
  --model google/gemini-3.1-flash-image \
  --aspect-ratio 16:9 --output robot.png

multix openrouter i2i \
  --prompt "Make it cyberpunk" --ref ./photo.jpg \
  --model google/gemini-2.5-flash-image --output cyberpunk.png
```

Image references accept local paths or URLs. `--strength` applies only to
Recraft image-to-image models. If configured, `OPENROUTER_FALLBACK_MODELS`
applies to image generation and image-to-image requests. Image-only models
(for example `openai/gpt-image-2.6-flare`) are served by OpenRouter's
`/api/v1/images` endpoint; multix retries there automatically when chat
completions rejects the model. That endpoint ignores `--strength` and
`OPENROUTER_FALLBACK_MODELS`.

## Image-to-video jobs

`image-to-video` (alias `i2v`) is asynchronous. It has two mutually exclusive
input modes:

- Frame mode uses `--image-url <HTTPS>` and an optional
  `--last-frame-url <HTTPS>`.
- Reference mode repeats `--ref-image <pathOrUrl>`. Local image files are
  accepted on the CLI; public HTTPS URLs are passed through in order as
  `input_references`.

Do not combine the modes. For a hosted `multix_run`, send reference files as
an ordered public HTTPS array in `inputs["ref-image"]`; never put local paths
in `options`. Use `--generate-audio` or `--no-generate-audio` only when the
selected model supports that control. Omit both flags to keep the provider's
default. Model support and regional availability vary; `--dry-run` cannot
verify provider eligibility.

Submit and retain the job ID, then query it with `video-status`; `--download`
implies waiting.

```bash
multix openrouter i2v \
  --prompt "Camera pans left" \
  --image-url https://example.com/first-frame.jpg \
  --last-frame-url https://example.com/last-frame.jpg \
  --model google/veo-3.1

multix openrouter video-status <jobId> --download --output clip.mp4
```

For ordered reference images instead of first/last frames:

```bash
multix openrouter i2v \
  --model meta/muse-video-2 --duration 30 --resolution 720p --generate-audio \
  --prompt "Product rotates slowly" \
  --ref-image ./front.jpg --ref-image https://example.com/side.jpg
```

Add `--estimate` to check the cost before submitting. With image references,
Muse Video 2 is priced per second of 720p output for durations from 4 to 30 seconds.

To submit and wait in one command, add `--wait`; adding `--download` waits and
downloads the completed video.

## Text-to-speech

`tts` sends one request to OpenRouter's `/api/v1/audio/speech`. The default
model is `google/gemini-3.8-flash-tts` (override with `--model` or
`OPENROUTER_TTS_MODEL`). Give the text with `--text` (alias `--prompt`),
`--text-file`, or `--turns-file`, a JSON array of
`{"text", "voice"?, "instructions"?}` for multi-speaker models.

OpenRouter takes turns for Gemini TTS and for Fish Audio models other than S1.
Fish's native `<|speaker:N|>` tags are refused on OpenRouter, because its single
`voice` cannot carry the `reference_id` array the tags index; use
`--turns-file`, or [`multix fish tts`](/commands/fish/#multi-speaker-dialogue)
for the native route. Turns for `fish-audio/s1` are refused too.

```bash
multix openrouter tts --text "Xin chào" \
  --model google/gemini-3.8-flash-lite-tts --voice Kore --output hello.wav

multix openrouter speech-models                     # live catalog
multix openrouter speech-models --model elevenlabs/eleven-v4   # its voices
multix openrouter generation <generation-id>        # cost recorded later
```

- The model and voice are checked against the live speech catalog before the
  paid request; a wrong model or voice fails with the valid choices.
  `--no-model-check` skips the check for a model OpenRouter does not list yet.
- Google Gemini and ElevenLabs models require `--voice` (Gemini: `Kore`,
  `Puck`, ...; ElevenLabs: `sarah`, `george`, ...). Fish Audio
  `fish-audio/drama-3` works without one.
- `--format auto` writes WAV for pcm-only models (Gemini, HeyGen) and MP3
  otherwise. `wav` is pcm wrapped in a WAV header locally (24 kHz mono unless
  OpenRouter states a rate, or `--sample-rate`). Gemini refuses `mp3`; MiniMax
  returns `mp3` only.
- `--instructions` sets tone, pace, and emotion where the model supports it;
  `--provider-options`, `--zdr`, and `--deny-data-collection` control routing.
- The request is never retried, because a second request is a second paid
  generation. A connection cut off after OpenRouter may have accepted it fails
  with `UNKNOWN_REMOTE_STATE`; check `multix openrouter generation <id>` or
  openrouter.ai/activity before sending it again.
- After the audio is saved, the CLI waits up to `--cost-wait` seconds (default
  20, max 120) for OpenRouter to report the cost; `--no-cost` skips it. With
  `--json`, the result includes the generation ID, cost, voice, format, size,
  SHA-256, and duration (pcm/WAV only); unknown values are `null`.
- `input_chars` and `input_utf8_bytes` report the size of the spoken text.
  Fish Audio models (`fish-audio/*`) bill UTF-8 bytes, so their
  `estimated_cost_usd` is the catalog price times `input_utf8_bytes`; other
  per-input models use characters. Accented text has more bytes than
  characters. For the native Fish Audio API see [Fish Audio](/commands/fish/).

## Speech-to-text

`transcribe` sends one request to OpenRouter's `/api/v1/audio/transcriptions`.
The default model is `openai/whisper-large-v3-turbo` (override with `--model`
or `OPENROUTER_STT_MODEL`). `--input` is a local audio file, uploaded as
multipart (at most 25 MB), or a public http(s) URL that the provider downloads;
not every provider accepts URLs. Through the remote MCP server a URL input is
downloaded by the server and uploaded as a file, so the 25 MB limit applies.
The format comes from the file extension or `--audio-format`.

```bash
multix openrouter transcribe --input meeting.mp3 --language en --json

multix openrouter transcription-models              # live catalog with prices
multix openrouter transcription-models --model google/gemini-3.5-transcribe
```

- The model is checked against the live transcription catalog (Whisper, GPT-4o
  transcribe, Gemini Transcribe, ElevenLabs Scribe, Voxtral, Deepgram,
  AssemblyAI, ...) before the paid request; `--no-model-check` skips it.
  `multix models --task transcription` lists these models as well.
- `--language` takes an ISO-639 code (`en`, `ja`) or a tag like `en-US`;
  without it the language is detected.
- The transcript is saved as `openrouter_transcript_<stamp>.txt` in the output
  directory and copied to `--output` if given. Text mode prints only the path,
  never the transcript.
- The request is never retried. A connection cut off after sending, a gateway
  5xx page, or no answer within `--timeout` seconds (default 300, up to 3600)
  fails with `UNKNOWN_REMOTE_STATE`. Before sending it again, check
  `multix openrouter generation <id>` when the error names a generation, or
  openrouter.ai/activity otherwise. Raise `--timeout` for long audio.
- `--cost-wait` and `--no-cost` work as for `tts`. With `--json`, the result
  includes the text, detected language, audio duration, generation ID, cost
  and its source, and the input's size and SHA-256 (a URL input is shown
  without its query string); unknown values are `null`.
