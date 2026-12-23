---
title: "Save Atlas previews with the correct extension"
description: "Match generated image filenames and JSON MIME to the downloaded bytes."
status: completed
priority: P2
effort: 2h
tags: [atlascloud, cli, downloads]
created: 2026-12-21
---

# Atlas preview filenames (#724)

A WebP preview from a `.png` URL must be saved as `.webp` under a directory with `--download --no-webp`. Its bytes stay identical, and JSON reports `image/webp`.

- [x] **Delivery.** Generation and status use `downloadClaimed` in `src/providers/atlascloud/commands/output-claims.ts`. It reads 12 bytes from the completed temporary file and uses `sniffImageKind` to recognize PNG, JPEG and WebP. Other files keep their URL, header or hint fallback. Explicit single-file paths, conversion options, the byte cap and redirect checks are unchanged.
- [x] **File safety.** The opt-in publication hook in `src/core/http-client.ts` runs while the original claim is held. Corrected names are claimed before checking for another completed output. Generated names use exclusive publication, while explicit single-file destinations keep their overwrite policy. Reused files skip conversion.
- [x] **Focused verification and docs.** A mixed-output status regression failed on the old `.png` path. After the fix 243 focused tests passed, with one paid live test skipped. Lint, typecheck, build and 34 docs checks passed. A separate offline run of `dist/cli.js atlas status --download --no-webp --json` reported the FBX, byte-identical WebP preview and PNG texture with no warnings. The retry fetched no media. Both Atlas command pages now explain how generated extensions are chosen.
- [x] **Review fixes.** Two additional regressions reproduced the thumbnail and busy corrected name failures. Both now pass alongside the other 243 focused tests. The rebuilt CLI reported `clip_thumb.webp` next to an explicit `clip.mp4` and used `mesh-02-1.webp` when another process held `mesh-02.webp.part`. Both offline runs completed without warnings.
- [x] **Verification.** Offline suite passed with TMPDIR=/tmp, 3,822 passed and 20 skipped. The default long temporary path on macOS exposes an unrelated Codex smoke assertion for shortened arguments. Both review regressions passed independent replay. Re-downloading a completed Atlas 3D job preserved both files byte for byte and reported the preview as image/webp, without a new prediction. The change is local.

The verification and documentation step follows the delivery and file safety changes. A destination collision or interrupted transfer has high impact, so gate review on collision and cleanup tests. Roll back by reverting the scoped source, tests and docs together. No migration is needed because reuse is keyed by stem.
