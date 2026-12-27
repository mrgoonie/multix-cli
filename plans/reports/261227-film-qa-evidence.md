# Film QA verification

The new workflow recovered two cuttable spans from one test take. This verifies scheduling, evidence storage and edit decisions. It does not measure Gemini accuracy on a production film.

| Check | Multix 1.40.0 at `9535e9d2` | Change in [#812](https://github.com/mrgoonie/multix-cli/issues/812) |
| --- | --- | --- |
| Inspect a shot | Helium describes ranges and records pass, minor or fail. | A separate Gemini Decisions rubric scores ranges, marks defects, checks a visible action and can refine suspect intervals. |
| Recheck | One replaceable analysis per version. | History by account, asset, version and run key. The prior analysis remains available. |
| Retrieve | Search words can match the generation prompt. | Verified search requires positive evidence for the requested action. Rank selects the best span from each take. Salvage exports contiguous spans and planner input. |
| Agent handoff | Seven built-in skills. | The eighth skill, `video-qa`, is searchable and readable over MCP. |

## Reproduce the checks

Run the focused Vitest suites in [tests/unit/video-qa](../../tests/unit/video-qa/) with FFmpeg and ffprobe installed. The [CLI and FFmpeg check](../../tests/unit/video-qa/judge-ffmpeg.test.ts) decodes real media and substitutes only the paid HTTP responses. Under `worker/`, run the `test/qa-` suites with Vitest. They exercise estimates, OAuth MCP, REST, CLI, D1 via Miniflare, standalone SQLite, job delivery and the packaged skill.

- A separate built CLI run used a two-second 160×90 test pattern at 24 fps, action preset, one-second windows, one action question and an injected motion defect. The second pass included 12 JPEGs from the suspect second. It narrowed the rejection to [1, 1.25) seconds.
- With two frames of safety margin, `video salvage --planner` and the external anime-creator `clean_spans` function returned [0, 0.916667) and [1.333333, 2) seconds. That leaves 38 of 48 frames. A whole-take rejection would have kept zero. The baseline Helium workflow already allowed manual cuts.
- With the same successful report, minified UTF-8 JSON measured 6,989 bytes in full and 793 bytes in compact detail, an 88.65% reduction. This measures payload size, not token billing. An identical local replay reported `cached: true`, no provider request and zero new charge. Fixture token counts are excluded from real-world savings claims.
- No paid requests were sent. These tests cannot establish live model quality, throughput or average spend. Test accounts and media were isolated. The production D1 migration was checked separately after obtaining a Time Travel bookmark. The schema now includes `video_qa_runs` with the four-part key above.
