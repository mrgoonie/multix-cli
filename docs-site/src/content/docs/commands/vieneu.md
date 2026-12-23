---
title: VieNeu commands
description: Vietnamese text-to-speech on the hosted VieNeu Cloud API v4 (pcm/ulaw streaming, resumable async jobs, v4 voices) or on your own VieNeu-TTS v3 Turbo server.
---

By default, VieNeu commands use the hosted [VieNeu Cloud API](https://docs.vieneu.io/docs/cloud-api/overview/)
(`https://api.vieneu.io/api/v1`, engine v4) and need `VIENEU_API_KEY`. Create a
key on the Developer page of the VieNeu web app (see the
[quickstart](https://docs.vieneu.io/docs/cloud-api/quickstart/)); a key needs an
active token grant. `vn_test_` keys work like live `vn_sk_` keys but cap each
request at 100 words. Check the installed CLI before automating:
`multix vieneu <command> --help`.

`--mode cloud` (the default) is this hosted API, and everything up to
[Your own server](#your-own-server---mode-local) describes it. `--mode local`
uses a VieNeu-TTS v3 Turbo server that you run, which needs no VieNeu Cloud key.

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
route (your own server does: see [Clone a voice](#clone-a-voice)). A `clone_…`
id then works on every `tts` route.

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

## Your own server (`--mode local`)

`--mode local` talks to a [VieNeu-TTS](https://github.com/pnnbao97/VieNeu-TTS)
v3 Turbo server that you run. It is a separate backend: it has its own voices,
its own address and its own optional key. multix never falls back from one mode
to the other, and never sends `VIENEU_API_KEY` to your server.

### Start the server

multix does not install or start it. From a clone of the VieNeu-TTS repository,
pick one:

```bash
uv run python -m apps.openai_speech                              # GPU when CUDA is present, otherwise CPU
docker compose -f docker/docker-compose.yml --profile api-cpu up # ONNX Runtime on the CPU
docker compose -f docker/docker-compose.yml --profile api-gpu up # PyTorch on an NVIDIA GPU (CUDA)
```

| | CPU (ONNX) | GPU (CUDA) |
| --- | --- | --- |
| Streams at once, by default | 1 (2 with `VIENEU_PRECISION=int8`, which needs a CPU with VNNI) | 16 |
| Upstream's measured speed | 0.55 to 0.61 s per second of audio on a 6-core desktop | faster than real time for 16 streams on an RTX 3060 |

The server listens on `http://127.0.0.1:8000` once its weights are loaded. A
first start downloads them, so it can take minutes; until then multix reports
that it cannot connect. Upstream's
[streaming guide](https://github.com/pnnbao97/VieNeu-TTS/blob/main/docs/streaming.md)
lists the server's own settings.

```bash
export VIENEU_LOCAL_BASE_URL=http://127.0.0.1:8000/v1   # this is the default
multix vieneu status --mode local
multix vieneu voices list --mode local --json
multix vieneu tts --mode local --text "Xin chào từ server riêng" --voice "Mai Anh" --output speech.wav
multix vieneu tts --mode local --text "Xin chào" --format pcm --sample-rate 24000
```

`status --mode local` reads `/health`, the model list and the voices, and fails
when the server is offline, refuses the key or reports a dead speech engine.
`multix check` also reports the server when one of its two variables is set.

### Local options

| Option | Values |
| --- | --- |
| `--voice` | A voice of that server. Without it the server uses its default voice. v4 voice ids do not exist there. |
| `--format` | `wav` (default) or `pcm` (16-bit little-endian mono, no header). |
| `--sample-rate` | 48000 (default), 24000, 16000 or 8000. |
| `--temperature`, `--top-k`, `--top-p`, `--repetition-penalty` | Sampling: 0 to 2, 1 to 1024, above 0 up to 1, 1 to 2. |
| `--max-chars` | Longest piece the text is split into, 64 to 512. |
| `--stream` | `sse` (default) or `audio`. |
| `--wait-timeout` | Limit for the whole run in milliseconds, 30 minutes by default. |

A request takes at most 20,000 characters. `--speed` is refused, because the
server accepts it and ignores it. The hosted-only options (`--engine`,
`--ai-refine`, `--no-pronunciation`, `--async`, `--wait`, `--idempotency-key`)
are refused too. The server always loads v3 Turbo, whatever model a request
names, so multix has no model option here; v3 Nano is not supported.

The server always streams. By default multix reads SSE and keeps the file only
after `speech.audio.done`, checking that every sample arrived. With
`--stream audio` a dropped connection still fails the run, but there is no end
marker, so the result says `completion_proven: false`. A failed run leaves no
file. WAV files are written with their real length, so any player can seek in
them.

### Clone a voice

```bash
multix vieneu voices clone --mode local --name "My Voice" --file reference.wav
multix vieneu tts --mode local --text "Giọng vừa thêm" --voice "My Voice"
```

Use 3 to 8 seconds of one speaker, with that person's permission: wav, mp3,
flac, ogg or m4a, at most 20 MB. The server removes background noise first
unless you pass `--no-denoise`. `--name` and the optional `--description` take
1 to 64 letters, digits, spaces, `.`, `-` or `_`. A built-in voice's name is
refused; reusing your own name replaces that clone.

The server keeps clones **in memory only** and has no delete route. A restart
drops them, so keep the reference clips and run `voices clone` again after each
start.

### Keys and remote servers

If the server was started with a key (its own `VIENEU_API_KEY` variable), put
that value in `VIENEU_LOCAL_API_KEY` on the multix side. The server's variable
has the same name as multix's VieNeu Cloud key: start the server from a shell
that does not hold your cloud key, or the server takes it as its own. The Docker
profiles publish port 8000 on every network interface, so give them a key. Plain `http://` is
accepted only for `localhost`, `127.0.0.1` and `[::1]`. To use a server on
another machine, set a key on it, put it behind a reverse proxy with HTTPS and
use that address:

```bash
export VIENEU_LOCAL_BASE_URL=https://tts.example.com/v1
export VIENEU_LOCAL_API_KEY=your-server-key
```

Let the proxy pass `/health` as well as `/v1/`, and turn off its response
buffering so the audio streams.

`--mode local` exists only in the CLI. The remote MCP server always uses the
hosted API and has no `voices clone`, so a remote caller cannot make it reach an
address in your network.

### Local errors

| Status | Meaning |
| --- | --- |
| cannot connect | The server is not running or still loading. |
| `400` | Unknown voice (a clone is gone after a restart), or an unsupported value. |
| `401` | `VIENEU_LOCAL_API_KEY` is missing or wrong. |
| `409` / `413` | The clone uses a built-in voice's name / the clip is over 20 MB. |
| `429` | Every stream slot and the queue are taken. multix waits for `Retry-After` and tries up to 5 times. |
| `503` | The speech engine died and does not recover: restart the server. |

## Configuration

| Variable | Use |
| --- | --- |
| `VIENEU_API_KEY` | VieNeu Cloud API key (`vn_sk_…` or `vn_test_…`). |
| `VIENEU_CLOUD_BASE_URL` | API root override for mocks or proxies (default `https://api.vieneu.io/api/v1`). Follows the same trust rules as other `*_BASE_URL` settings. |
| `VIENEU_LOCAL_BASE_URL` | Your own server, used only with `--mode local` (default `http://127.0.0.1:8000/v1`). Same trust rules. |
| `VIENEU_LOCAL_API_KEY` | The key that server was started with, if any. |
