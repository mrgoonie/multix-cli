# Code review: Meta Model API provider (commit e1d406c)

Reviewer: independent QA (did not write the code). Date 2026-12-17.
Scope: `git show e1d406c` on `claude/project-thread-yhilov`. Meta docs downloaded to
`/tmp/qa-meta-docs/` (api-reference, images/videos/voice schemas, create-video, transcribe,
SAM segmenting + reading-segmentation, pricing, plus the muse-image, muse-video and
speech-to-text guides).

## Verdict

No blockers. The HTTP contract, prices and limits match Meta's docs. Seven should-fix items
remain: two can lose paid output or leak user audio, one is a catalogue gap, and the docs
are missing from the commit.

## Evidence run

- `npm run typecheck`: clean.
- `npx vitest run tests/unit/providers/meta`: 2 files, 24/24 pass.
- `npm run build`, then dry-runs with `META_API_KEY=test`. These covered image, video
  (with a `video_` id ref), segment, transcribe (mp3 converted by ffmpeg), models, and
  `--estimate` on each priced command.
- Worker `cli-catalog`/`model-catalog` tests: 15/15 pass.
- The key never appears in `--dry-run --json` output (checked with a sentinel key value).
- An SSRF URL (`https://127.0.0.1/...`) is refused before anything is sent.
- Ad-hoc tsx probes of `MetaClient.segment` / `parseSamLine` (scripts in `/tmp/qa-scripts/`).

## Contract and price check (matches the docs)

- Endpoints and bodies match the docs: images/generations and images/edits (`images[].image_url`),
  POST /videos (JSON), GET /videos/{id}, GET /videos/{id}/content, multipart
  /asr/transcribe (`request` JSON part + `audio` part), POST /responses `sam-3.1` with `stream`,
  `store:false`, and string-valued `metadata` (`mask_encoding`, `include_confidence:"true"`,
  `propagation_direction`), and GET /models.
- Prices match the docs: $0.01/image, $0.08/s output and input video, $0.18/h audio rounded
  down to whole seconds, SAM $2.50/1k images, and $0.20/1k frames with a 50-frame minimum.
- Limits match the docs: n 1–10, edit inputs 1–10, video 4–30 s at 720p with the 7 ratios,
  ref images, videos and audios 20/5/5, prompt 32k, transcribe 10 min / 32 MB, SAM 15,000
  frames and 16 objects. The Muse Image 2 size note (1:4–4:1, ~4.6 MP) is confirmed in the
  muse-image guide.
- POSTs are not retried (`fetchJson` has no retry), so a paid job is never duplicated.
  Bearer headers are dropped on a cross-origin redirect (`redirect-fetch.ts`
  `fetchWithValidatedRedirects`), and `raw()` uses `fetchSameOrigin`.
- The client is runtime-neutral (no `node:*` imports in `client.ts`, `types.ts`, `models.ts`,
  `sam-output.ts` or `cost.ts`).

## Should-fix

1. **The temp audio dir leaks on `--dry-run`, Ctrl+C and any `process.exit`.**
   - Where: `src/providers/meta/commands/env.ts:157-158`, `commands/index.ts:451-481`.
   - Evidence: one `meta transcribe --input in.mp3 --dry-run` left
     `/tmp/multix-meta-audio-*` behind, holding the converted user audio. The dry-run guard
     calls `realExit` inside fetch (`src/agent/agent-runtime.ts:539`), so the `finally { audio.cleanup() }`
     never runs.
   - Fix: register the dir with exit and signal handlers. `trackTempDir` in
     `src/core/stdin-file.ts:162` already does this: move it to a shared core module, export
     it, and use its dispose function as `cleanup`.

2. **A SAM parse failure after a paid request throws away the whole result.**
   - Where: `client.ts:256-257`, `sam-output.ts:80-120`, `commands/index.ts:532-546`.
   - Evidence: `parseSamLine` throws a plain `Error` inside `client.segment`. The command then
     writes nothing, and the raw output, already billed per image or frame, is lost. The error
     is not a `ProviderError` either.
   - Fix: parse each line inside a try/catch. Return `frames` plus `parse_errors: [{line, message}]`
     and always return `text`. The command then writes the JSON before it reports
     the problem (non-zero exit if any line failed).

3. **Frame reassembly from SSE deltas is fragile.**
   - Where: `client.ts:232-235`.
   - The rule "a new line iff the delta starts with `<`" fails in two cases:
     - A continuation chunk can start with `<`, because the base85 payload alphabet includes it.
       In a probe this gave `SAM output: mask token is not closed`.
     - One delta can carry two frames separated by `\n`. They are silently merged into one
       mask payload: the probe returned 1 frame instead of 2, with no error.
   - Meta documents one frame per delta, so both are edge cases. Still, the second one
     corrupts data silently.
   - Fix: split each delta on `\n`. Start a new line only when a piece matches
     `/^<\d+f>\d+<\|box;/`, and append any other piece to the current line.
   - Add tests for both cases.

4. **The verified catalogue has no Muse Image row for `image-edit`.**
   - Where: `src/capabilities/model-registry.ts:548-575` (tasks `["image"]`, command `meta image`).
   - Evidence: `multix models --task image-edit --provider meta --json` lists no verified model,
     while `--task image` lists `muse-image-2.0`. Meta documents `muse-image-2.0` on
     `/images/edits`, with `@Image1..` tags and 1–10 inputs.
   - Fix: add a `meta edit` row for `muse-image-2.0` (task `image-edit`, input `images` 1–10,
     JPEG/PNG/GIF/WebP/ICO up to 50,000,000 bytes each), with the same source and `verified_at`.

5. **Transcribe input handling reads too much and checks the wrong limit.**
   - Where: `env.ts:179-209`.
   - `fs.readFileSync(local)` reads the whole input (it can be a multi-GB video) only to sniff the
     WAV header.
   - ffmpeg then converts the full file before any length check.
   - The only guard is the 32 MB size check. A 16 kHz mono WAV passes it up to about 17 minutes,
     but Meta rejects anything over 10 minutes (`HTTP 400`, transcribe.md).
   - Fix: read only the first 64 KiB, and use `wavBytesSource(head, stat.size)` for the layout.
     Probe the duration (`probeDuration`, already used by cost preflight) and refuse more than
     600 s before converting or uploading.

6. **Tests are missing for the new surface.**
   - Not covered: `prepareMetaAudio`/`isMetaReadyWav` (WAV pass-through, `.opus`, conversion,
     size refusal, cleanup), `discoverMetaCatalog` (no key → `unavailable`, cache scope is a key
     hash and never the key), command-level request shapes (`videoRef` `video_` id vs file/URL,
     `meta segment` exactly-one-of), and the worker policies.
   - The worker policy tests should cover four cases:
     - `meta video --duration auto` is refused by the duration cap.
     - An omitted duration is filled with the server default.
     - `--ref-video`/`--previous-video` and `meta segment --video` are uncapped.
     - `fillResolution` sends 720p.
   - The SAM reassembly edge cases from item 3 also need tests.

7. **The docs are not in the commit.**
   - AGENTS.md "Documentation impact" requires them in the same PR. `README.md`, `.env.example`,
     `skill/SKILL.md`, `docs-site/**` (English and `vi/`, including `commands/meta.md`) and
     `llms.txt.ts` are modified or untracked in the working tree but not committed.
   - Commit them with this change, and run `npm run verify:docs`.

## Nits

- **Video duration in `cost.ts:125-127`.** An omitted `--duration` is priced as a proven 10 s for
  every `muse-video-*` model. The schema says "On some models, leaving `duration` out works like
  `auto`". Either send `duration: 10` when the flag is omitted, which makes the proof true, or
  mark it proven only for `muse-video-2.0`.
- **`auto` values.** `--duration auto` and `--ratio auto` are offered, but the muse-video guide
  lists only 4–30 s for `muse-video-2.0`. The server answers 400 `unsupported_value`, so nothing
  is billed. Consider noting this in `--help`.
- **Model gating in `cost.ts`.** `meta transcribe` and `meta segment` prices are not gated on the
  model family (`cost.ts:164-185`), unlike image and video.
- **Transcribe size limit.** `META_TRANSCRIBE_LIMITS.bytes` (`models.ts:196`) is 32 MiB of audio
  only. Meta's 32 MB is the whole request body, so leave headroom (e.g. 32_000_000 minus the
  multipart overhead).
- **Ogg Opus detection.** `.opus`, or a URL path ending in `.opus`, is trusted as Ogg Opus
  (`env.ts:163,180`). Sniff the `OggS` magic bytes instead, and convert anything else.
- **Control characters.** `meta models` prints the server's model ids without stripping control
  characters (`commands/index.ts:580`). Discovery already strips them (`meta-model-discovery.ts:44`).
- **Segment output size.** The JSON stores both the raw `text` and the parsed frames, which each
  carry the full mask data (`commands/index.ts:541-545`). That doubles the file for long clips.
  Keep one, or put the raw text behind a flag.
- **`--direction` with `--image`.** It is accepted, but Meta documents it only for object prompts
  in video. Refuse it with `--image`.
- **Unhandled stream events.** `response.incomplete`, and error frames without a `type`, fall
  through to the generic "ended before response.completed" message. Surface `incomplete_details`
  or `error.message` instead.
- **Segment timeout.** `SEGMENT_TIMEOUT_MS` (15 min) bounds the whole stream, so a 10-minute
  clip could be aborted after it has been billed. Consider an idle timeout between events instead.
- **Discovery cache key.** The cache scope is the key hash only (`meta-model-discovery.ts:95`).
  Include `META_BASE_URL` so that switching to a proxy or mock does not reuse a stale list.
- **Video download redirects.** The content download passes no `validateUrl`
  (`commands/index.ts:218`). Headers are dropped cross-origin, so the key is safe, but a
  redirect to a private host is not refused. Low risk.

## Unresolved questions

- Does Meta ever split one SAM frame across several deltas, or put several frames in one delta?
  The docs say no, but there is no live evidence. Item 3 is defensive.
- Is `META_API_KEY` instead of Meta's documented `MODEL_API_KEY` an accepted product decision?
  The code comment gives a reason (a generic env var name could carry another service's key),
  so it is left as is.
