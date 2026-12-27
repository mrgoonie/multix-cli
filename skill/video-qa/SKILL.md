---
name: video-qa
description: Judge video quality with Gemini Decisions, verify visible actions, localize defects with FFmpeg, rank takes, salvage clean ranges and retrieve versioned QA evidence through multix CLI, MCP and REST.
version: 1.40.0 # x-release-please-version
license: MIT
metadata:
  tasks: analysis, video, video-edit
---

# Select usable footage

Start with the requested action, subject, minimum usable duration and any reference art. Keep the originals. Report intervals in seconds from the original video, with the end excluded. Never regenerate a whole take because a single interval failed.

## Choose evidence before paying

- For file integrity, duration, black or frozen frames, silence or clipping, use [offline media QA](../media-qa/SKILL.md).
- For a narrative description of each scene, use `multix video analyze` with Gemini Helium. Its `pass/minor/fail` analysis remains separate. A keyword in a prompt or in an analysis can find candidates, but cannot confirm an action.
- For comparable scores and cut decisions, read `multix_video_qa` with `{"op":"history","id":"<asset-id>"}` first. Match the file version, action, preset and run key. Use saved evidence when it covers the request. Check `multix_catalog` for the commands available to the connected server or `multix models --task analysis --ready` locally.
- For a new check, use `judge` or `defects` once. Both use Gemini Decision 2. For unrelated typed questions use `multix_decide`, for example `{"text":"Exterior at dawn","questions":{"outdoors":{"type":"noul","instructions":"Is the scene outside?"}},"estimate":true}`. Custom decisions do not create video QA history.

## Run one bounded check

Call `multix_video_qa` with the following arguments after replacing the reference with a video from the connected library. Hosted film QA needs a library source so the report can be attached to the exact version. Upload local footage only when authorized.

```json
{
  "op": "judge",
  "video": "multix://media/med_0123456789abcdef0123456789abcdef",
  "options": {"preset": "action", "action": "the courier sets the bag on the bench", "adaptive": true},
  "estimate": true
}
```

Read the estimate. Within the approved spend, remove `estimate`, set `max_cost_usd` to the approved cap and request `reuse: true` when an identical result is acceptable. If the response is pending, poll `multix_job_status` with its job ID. Never launch another paid job to poll. Pass reference images in top-level `reference` (array) and a board in `storyboard`. With `multix_run` use `command: "video judge"` and put the file references in `inputs`.

- Pick `cinematic`, `anime`, `dialogue`, `action` or `product`. Supply the intended scene in `prompt`, and one specific observable action in `action`. Use a custom preset name with `rubric-json` for project-specific checks. A positive yes/no question or an ordered score contributes to quality. A custom choice records a classification.
- Use 2-second windows initially. At most 32 windows fit per clip. Split longer videos or increase `window-seconds` within 0.25–30. The first request covers all windows. Adaptive review may add one request with actual timestamped frames from up to eight suspect windows. Inspect `sample_times_s` in standard or full detail. Unexamined frames can still hide defects. If `refinement_error` is present, the report retains the first pass. Only successful calls with reported usage count toward its totals. Inspect the suspect windows manually before using them. Manual imports require a matching source digest.
- Obtain the full `multix.qa/v1` report when saving evidence. Use `op: "save"` with the source `id`, `version` and `report` if the result is missing from history. Pass the raw report, never a compact summary or the job envelope. Reopen history on the same account and server and match the key, SHA-256 and source version before claiming it was saved. Retry a failed save using the report.

## Choose the edit

1. Call `multix_video_qa` with `{"op":"search","query":"the courier sets the bag on the bench","min_seconds":1}` for verified matches. Require the exact action checked on the source. Follow `next_cursor` using `cursor` before concluding there is no match. Avoid inferring the action from the generation prompt.
2. Use `rank` to compare the best eligible span per take, or `salvage` for all eligible spans. Request handles around excluded footage. Ask for planner output only when preparing a cut list.
3. Prefer `keep`. Inspect and repair `trim` before use. Exclude `review` and `reject`. A confident major defect vetoes even a high mean. Use full detail to inspect uncertainty and per-check probabilities. A missing or false `verified` cannot establish the requested action.
4. Report the source, in/out, decision, defect and evidence for each suggestion. Preview the actual cut with sound on both sides. Keep failed intervals available for inspection. Only propose a new generation for an uncovered shot.

## Local equivalent

```bash
multix video judge take.mp4 --preset action --action "the courier sets the bag on the bench" --adaptive --estimate
multix video judge take.mp4 --preset action --action "the courier sets the bag on the bench" --adaptive --max-cost 0.06 --detail full
multix video qa-history take.mp4
multix video search --verified --action "the courier sets the bag on the bench" --local .
multix video rank . --min-seconds 1
multix video salvage take.mp4 --handle-frames 2 --planner
```

The example cap is illustrative. Use the user's budget. Local scoring needs `GEMINI_API_KEY` and ffprobe, plus ffmpeg for adaptive review. Use `--save` only when library upload is intended. Read the [video guide](https://multix.zuey.me/guides/video-analysis/) for REST routes, storage and recovery.
