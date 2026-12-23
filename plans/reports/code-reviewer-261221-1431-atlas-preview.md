# Atlas preview download review

Both P2 findings passed re-review against the rebuilt CLI. No blocking findings remain in the reviewed scope.

- **Generated thumbnail extension.** The initial version saved valid WebP thumbnail bytes as `clip_thumb.png` when the user specified `--output clip.mp4`. The re-reviewed version writes the video to `clip.mp4` and delivers a byte-identical `clip_thumb.webp` with JSON MIME `image/webp`. A separate replay kept a preexisting thumbnail and published `clip_thumb-1.webp`. See `src/providers/atlascloud/commands/prediction-runner.ts:482`.
- **Contention on the corrected extension.** The initial version failed when a live `mesh-02.webp.part` appeared after the CLI claimed `mesh-02.png.part`. The re-reviewed version succeeds with the FBX and byte-identical `mesh-02-1.webp`, reports MIME `image/webp`, and preserves the competing claim. It cleans its own temporary files and claims. See `src/providers/atlascloud/commands/output-claims.ts:351`.

Reviewed the seven-file diff against `763ce135`, the plan and both Atlas command pages. Scouting covered generation and resume, explicit paths, mixed-output and thumbnail naming, retries, lock cleanup, output tracking, URL validation and stream caps. `git diff --check 763ce135` passed. All three independent CLI replays used offline responses. The lead reported 245 focused tests passing and verified the live re-download of a previously completed FBX job. The full offline rerun was in progress at re-review.

## Unresolved questions

None.
