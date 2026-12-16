---
title: ElevenLabs commands
description: Work with voices, speech, transcription, audio generation, and asynchronous dubbing.
---

ElevenLabs commands require `ELEVENLABS_API_KEY`.

## Voice workflow and speech

List an account's voices or search the public library before passing a voice ID
to TTS or speech-to-speech. A designed voice is a two-step workflow: `design`
creates previews and returns generated voice IDs; `create-from-preview` stores
the selected preview in the account.

```bash
multix elevenlabs voices list
multix elevenlabs voices search --search "warm narrator"
multix elevenlabs voices design --description "Friendly narrator" --auto-text
multix elevenlabs voices create-from-preview \
  --generated-voice-id <id> --name "Narrator" --description "Friendly voice"

multix elevenlabs tts --text "Welcome to multix." --voice <voiceId> --output welcome.mp3
multix elevenlabs clone --name "My Voice" --files sample1.wav sample2.wav
multix elevenlabs voice-changer --input source.wav --voice <voiceId> --output changed.mp3
```

`tts` returns audio synchronously. Clone input is local audio and should total
one to three minutes. A voice ID passed to `voices get`, `voices delete`, `tts`
or `voice-changer` must be letters, digits, `_` or `-`; anything else is
refused before a request.

## TTS models and options

| Model | Use | Max characters | Style | Speaker boost | Previous/next text |
|---|---|---|---|---|---|
| `eleven_v4` | Highest quality, 90+ languages, audio tags | 10,000 | no | no | yes |
| `eleven_v4_turbo` | v4 quality at low latency, 0.5 credits per character | 10,000 | no | no | yes |
| `eleven_v3` | Expressive, audio tags | 5,000 | no | no | no |
| `eleven_v3_conversational` | v3 tuned for dialogue | 5,000 | no | yes | no |
| `eleven_multilingual_v2` (default) | 29 languages | 10,000 | yes | yes | yes |
| `eleven_flash_v2_5`, `eleven_turbo_v2_5` | Low latency, 32 languages | 40,000 | no | no | yes |
| `eleven_flash_v2`, `eleven_turbo_v2` | English only | 30,000 | no | no | yes |

```bash
multix elevenlabs tts --model eleven_v4 --text "[warmly] Xin chào!" --language-code vi
multix elevenlabs tts --model eleven_v4_turbo --text "Hello" --timestamps --format wav_24000
multix elevenlabs models   # live capabilities, languages, text limit, credit multiplier
```

The CLI checks options against the model before sending anything. A non-zero
`--style` on a model without style control, `--previous-text`/`--next-text` on
`eleven_v3`, or text over the model's limit is rejected with the models that do
support it. `--style 0` or `--no-speaker-boost` on a model without that control
is reported as a warning and not sent. Audio tags such as `[whispering]` are
performed by v3 and v4; other models read them aloud, so the CLI warns. The API
itself rejects a `--language-code` the model does not support; nothing is
billed. `eleven_multilingual_v2` accepts the codes on its list but does not
enforce them, so the CLI warns. `--clone-strength` (0 to 1, for Professional
Voice Clones fine-tuned for v4) is sent only to `eleven_v4` and
`eleven_v4_turbo`; other models reject it. SSML `<break>` tags on v3/v4 trigger a
warning, and so do `<phoneme>` tags on multilingual v2, Flash v2.5 and Turbo
v2.5, which drop the tagged word from the audio (v4, v4 Turbo, v3, v3
conversational, Flash v2 and Turbo v2 speak it).
`--voice` must be a voice ID (letters, digits, `_`, `-`). Text length is
counted in Unicode code points, as the API counts it. An unknown
`--model` id is passed through unchecked with a warning.

`--timestamps` saves character timings next to the audio as
`<audio>.timestamps.json`. If the response carries no audio, the raw body is
saved as `elevenlabs_tts_raw_*` before the command fails, since the request
may already be billed. TTS also accepts `wav_*`, `opus_48000_*`,
`alaw_8000`, `mp3_24000_48`, `pcm_32000` and `pcm_48000` formats.

After each run the CLI prints the credits ElevenLabs reports in its
`character-cost` header. With `--json` the same number is `usage.credits`, and
`usage.sources.credits` names the header. The CLI never presents an estimate
as credits charged.

## Transcription and generated audio

```bash
multix elevenlabs transcribe --input interview.mp3 --diarize --format srt
multix elevenlabs sfx --text "Car engine starting" --duration-seconds 5
multix elevenlabs music --prompt "Dreamy synthwave loop" --output music.mp3
multix elevenlabs isolate --input noisy.wav --output clean.wav
multix elevenlabs align --input narration.mp3 --text-file transcript.txt
```

`transcribe` uses `scribe_v2` by default. Pass `--model scribe_v3` for ElevenLabs'
most accurate batch model or `--model scribe_v2_medical` for clinical audio.
`scribe_v1` (deprecated) and `scribe_v1_experimental` (no longer listed by
ElevenLabs) are still accepted.

`sfx` and `music` can be priced before they run. `--estimate` prices the
length you ask for at ElevenLabs' API rate ($0.12 per minute of sound, $0.15
per minute of music): `--duration-seconds`, `--music-length-ms` or, from the CLI, the
total `duration_ms` of a `--plan`'s sections or chunks (over MCP a plan is not
priced). Without a length, the model picks one, so the estimate
assumes the longest it may pick (30 s of sound, 10 minutes of music). The high
end is an estimate, so `--max-cost` needs `--cost-policy estimate`.

```bash
multix elevenlabs sfx --text "bronze drum hit" --duration-seconds 3 --estimate
multix elevenlabs music --prompt "Dreamy synthwave loop" --music-length-ms 14000 \
  --max-cost 0.05 --cost-policy estimate
```

`transcribe` is priced from the length of a local `--input` file (read with
`ffprobe`) at ElevenLabs' Speech to Text rate, $0.20 per hour of audio for
`scribe_v3`, `scribe_v2` and `scribe_v2_medical`. The high end adds 5% to the
measured length and rounds up to a whole minute, so it is a proven ceiling and
`--max-cost` works under the default policy. A URL, and the deprecated
`scribe_v1` and `scribe_v1_experimental` (ElevenLabs publishes no price for
them), stay `unknown`.

```bash
multix elevenlabs transcribe --input clip.mp3 --model scribe_v2 --estimate
multix elevenlabs transcribe --input clip.mp3 --model scribe_v2 --max-cost 0.01
```

## Dubbing jobs

`dub` is asynchronous. Use `--async` to receive a dubbing ID immediately, then
download a completed language track through `dub-status`.

```bash
multix elevenlabs dub --input video.mp4 --target-lang es --async
multix elevenlabs dub-status <dubbingId> --download es --output video-es.mp4
```

Alternatively, `dub --download` waits for the job before downloading. The
dubbing ID, `--target-lang` and the `--download` language must be letters,
digits, `_` or `-`, because they go into the request path and the default file
name; anything else is refused before any upload, request or file write.
