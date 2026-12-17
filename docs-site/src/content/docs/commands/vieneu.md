---
title: VieNeu commands
description: Vietnamese text-to-speech on the hosted VieNeu Cloud API v4, with pcm/ulaw streaming, resumable async jobs for long text, and the v4 voice catalogue.
---

VieNeu commands use the hosted [VieNeu Cloud API](https://docs.vieneu.io/docs/cloud-api/overview/)
(`https://api.vieneu.io/api/v1`, engine v4) and need `VIENEU_API_KEY`. Create a
key on the Developer page of the VieNeu web app (see the
[quickstart](https://docs.vieneu.io/docs/cloud-api/quickstart/)); a key needs an
active token grant. `vn_test_` keys work like live `vn_sk_` keys but cap each
request at 100 words. Check the installed CLI before automating:
`multix vieneu <command> --help`.

Only the hosted cloud API is supported. `--mode` accepts only `cloud` and never
falls back to a self-hosted VieNeu-TTS server, whose v3 Turbo voices are a
different catalogue.

## Text-to-speech

```bash
multix vieneu tts --text "Xin chào Việt Nam" --voice "Ngọc Lan" --output out.mp3
multix vieneu tts --text "Xin chào" --voice ngoc-lan --format wav --output out.wav
multix vieneu tts --text "Xin chào [cười]" --voice clone_<id> --output custom.mp3
```

Give the text with `--text` (alias `--prompt`) or `--text-file` (UTF-8, at most
1 MiB); VieNeu takes at most 50,000 characters per request. The audio is saved
as `vieneu_tts_<stamp>.<ext>` in the output directory and copied to `--output`
when given. The file is checked before the run reports success: its first bytes
and Content-Type must match `--format`, and a 200 answer that is not that audio
fails with the bytes kept for inspection.

| Option | Values |
| --- | --- |
| `--voice` | A v4 voice id (`ngoc-lan`) or display name (`Ngọc Lan`) from `multix vieneu voices list`, or one of your own `clone_…` voices. Without it VieNeu uses its default voice. |
| `--format` | `mp3` (default), `wav`, `opus`, `pcm`, `ulaw`. `--output` must use a matching extension. |
| `--sample-rate` | 8000, 16000, 22050, 24000, 44100 or 48000. `opus` is always 48000 and `ulaw` 8000; `pcm` defaults to 24000. |
| `--speed` | 0.5 to 3. |
| `--engine` | Only `v4`. VieNeu retired `v3` from the cloud API on 2026-09-24. |
| `--ai-refine` | VieNeu's AI text pass (formulas, acronyms, mixed English), billed with a surcharge. Off by default. |
| `--no-pronunciation` | Read the text as sent, without the pronunciation rules saved on your VieNeu account. |

`pcm` and `ulaw` files have no header. The result reports their sample rate
(`sample_rate_hz`, from VieNeu's `X-Sample-Rate`) and `encoding` (16-bit
little-endian mono, or G.711 mu-law mono), which a player needs to read them.

v4 renders five inline cue tags: `[cười]` (also `[chuckle]`, `[cuoi]`),
`[thở dài]` (`[sigh]`, `[tho dai]`), `[hắng giọng]` (`[clear throat]`,
`[hang giong]`), `[ừm]` (`[uhm]`, `[um]`) and `[shh]`. A number in brackets is a
pause of up to 10 seconds: `[0.5]`, `[2]`, `[1,5]`, `[1.5s]`, `[2 giây]`. v4
deletes any other `[tag]` from the text, so multix warns when the text has one. v4 has no reading styles: the old
`emotion` and `instructions` fields do nothing there, and multix does not send
them.

The synchronous request is sent once and never retried, because a second
request is a second paid generation. If the connection breaks after VieNeu may
have accepted it, the run fails with `UNKNOWN_REMOTE_STATE`; check your usage
before sending it again.

## Streaming

```bash
multix vieneu tts --text "Xin chào" --voice ngoc-lan --stream --output live.pcm
multix vieneu tts --text "Xin chào" --stream audio --format ulaw --output line.ulaw
```

`--stream` writes the audio while it is generated. Only `pcm` (the default with
`--stream`) and `ulaw` can stream: VieNeu encodes each chunk separately, so
streamed mp3, wav or opus chunks would not join into one playable file.

- `--stream sse` (the default) reads VieNeu's Server-Sent Events and keeps the
  file only after `speech.audio.done`, the proof that the audio is whole.
  `speech.audio.error`, or a stream that ends before `done`, fails the run and
  deletes the partial file (VieNeu refunds such a stream).
- `--stream audio` reads raw chunked bytes. They carry no end marker, so the
  result reports `completion_proven: false` and a warning.

## Long text: async jobs

```bash
multix vieneu tts --text-file article.txt --voice "Ngọc Lan" --async --wait --output article
multix vieneu tts --text-file chapter.txt --voice ngoc-lan --async
multix vieneu job status <jobId> --wait --output chapter
multix vieneu job status <jobId1> <jobId2> <jobId3>
```

`--async` submits a job (`POST /v1/tts`) instead of holding one connection open.
Without `--wait` the run prints the job id and the command that resumes it, in
the same or a later shell. `--wait` polls until the job completes or fails
(`--wait-timeout`, default 30 minutes) and downloads the audio. When the same
audio is already cached, VieNeu answers `completed` at once (still billed) and
the audio is downloaded without polling. The job route has no format choice, so `--format`
and `--sample-rate` are refused with `--async`; the audio is saved in the
format VieNeu returns (checked from its bytes), and `--output` gets that
format's extension: `--output article` becomes `article.wav` for a WAV job, and
an `--output` with another extension is renamed with a warning. The signed
download URL is never printed.

`job status` takes up to 50 job ids. Several ids are polled with one batch
request; ids that are unknown or belong to another account are listed as
missing.

### Retries without double charges

VieNeu charges a job when it is created, before it answers. Each `--async`
submission carries one `Idempotency-Key`, and every retry sends the same key
with the same body. Connection resets, timeouts, edge 5xx pages,
`409 IDEMPOTENCY_IN_FLIGHT` (waiting for `Retry-After`) and short rate limits
are retried a few times, and so is a success answer that could not be read;
VieNeu then returns the first job instead of charging again.
`422 IDEMPOTENCY_KEY_REUSED` and other 4xx answers are not retried.

If the retries run out without a clear answer, or an attempt after an unclear
one fails, the run fails with `UNKNOWN_REMOTE_STATE` and names the key. Resubmit the same text and options
with `--idempotency-key <key>` within 24 hours to get that job back without a
second charge.

## Voices

```bash
multix vieneu voices list
multix vieneu voices list --search "ngoc" --region south --json
multix vieneu voices list --kind cloned
```

Lists the v4 catalogue with id, name, gender, region, kind (`catalog` or
`cloned`) and engine. The list needs no key; with `VIENEU_API_KEY` set it also
includes your own cloned voices. `--search` ignores Vietnamese accents. Voice
ids belong to one engine: a voice id from a self-hosted v3 server, or an old
`vieneu-…` id, is not a v4 voice and VieNeu answers `400`.

Cloned voices are created in the VieNeu web Studio
([vieneu.io/#/clone](https://vieneu.io/#/clone)); the API has no enrolment
route. A `clone_…` id then works on every `tts` route.

## Status and balance

```bash
multix vieneu status
multix vieneu status --json
```

Shows the engines VieNeu offers now, with their features, sample rate and
billing multipliers (`GET /v1/engines`), and with `VIENEU_API_KEY` set, the
tokens the key can spend (`GET /v1/balance`). Neither call is billed.

## Cost

VieNeu bills plan tokens per submitted character (at least 50 per request),
times the engine and global multipliers that `multix vieneu status` shows. It
publishes no USD price per character, so `--estimate` reports `unknown` and
`--max-cost` refuses `vieneu tts`. A successful run reports VieNeu's own
`tokens_charged` and `tokens_remaining` when VieNeu sends them.

## Errors

| Status | Meaning |
| --- | --- |
| `400` | Unknown voice, a voice from another engine, an unsupported format or sample rate, or text over the limit. |
| `401` | `VIENEU_API_KEY` is missing, malformed or revoked. |
| `403` | No active token grant, tokens used up or expired, or the plan does not include the feature. |
| `429` | Rate limit or daily/weekly token cap (with `Retry-After`), or the edge proxy throttling your IP address (no `Retry-After`). |
| `5xx` | VieNeu server or worker error; retry shortly. |

Errors quote VieNeu's message, its error code and the request id, never the
text or the key.

## Configuration

| Variable | Use |
| --- | --- |
| `VIENEU_API_KEY` | VieNeu Cloud API key (`vn_sk_…` or `vn_test_…`). |
| `VIENEU_CLOUD_BASE_URL` | API root override for mocks or proxies (default `https://api.vieneu.io/api/v1`). Follows the same trust rules as other `*_BASE_URL` settings. |
