# Code review: replace delisted Meshy examples in the Atlas docs (issue #643)

Commit fef8b82 on `claude/relaxed-clarke-nlum5i` (diff `origin/dev..HEAD`), 3 files, +12/-10.
Docs-only. I checked it against the live Atlas endpoints and the built CLI on 2026-12-16 UTC.

## Verdict

The change is correct and ready to merge. I found no blocking or high-severity problems. Every
price and field name it quotes matches the live data and what the CLI prints.

## Evidence

- **Catalog and price list.** `GET /api/v1/models` and `GET /api/v1/pricing/models` contain no
  `meshy` string at all (case-insensitive). Both list `tripo-h3.1/image-to-3d` and
  `hi3d/v3.0-master/image-to-3d`.
- **Tripo price rows.** The base row is $0.22 (texture true, quad false, both qualities
  standard). With texture false there are four rows: $0.11, $0.165, $0.33 and $0.385. These
  rows vary quad and geometry_quality.
- **Hi3D price.** Hi3D v3.0-master has a single row at $5.185.
- **CLI estimates.** I ran `npm run build`, then each command with a dummy key and an empty
  HOME. Nothing was submitted.
  - `atlas run tripo-h3.1/image-to-3d --input '{"image_url":…,"texture":false}' --estimate`
    prints "$0.1100 expected, $0.1100–$0.3850 range".
  - `atlas 3d --ref … -m tripo-h3.1/image-to-3d --estimate` prints "$0.2200 expected,
    $0.2200–$0.2200". A local `chair.png` gives the same result, so the doc example works with
    a local file.
  - `atlas 3d … -m hi3d/v3.0-master/image-to-3d --estimate` prints "$5.1850 … (proven ceiling)".
- **Tripo schema.** `tripo-h3.1-image-to-3d.json` declares `image_url` (string, required) and
  `texture` (boolean, default true). It has no format field.
- **Format spelling note.** The Hi3D v3.0-master `output_format` enum is lowercase:
  `["glb","obj","stl","fbx","usdz","3mf"]`. The Hunyuan3D rapid `format` enum is uppercase:
  `["GLB","OBJ","USDZ","FBX","STL","MP4"]`. The note "`glb` for Hi3D, `GLB` for Hunyuan3D" is
  accurate.
- **English and Vietnamese pages.** The EN and VI pages change the same lines (87-90, 103-111
  and 123-128). The Vietnamese wording "trước khi Atlas gỡ Meshy" is natural, and the
  diacritics are correct. "thiết lập mặc định của model" keeps the page's existing wording.
- **`npm run verify:docs`.** 34/34 tests pass.
- **Remaining Meshy references.** There are none in `README.md`, `skill/**` or `src/**`, and no
  `should_texture`. The only ones left in docs-site are the intentional historical billing
  example (EN atlascloud.md:125-127, VI atlascloud.md:126-128).

## Findings (ranked)

### Critical
None.

### High
None.

### Medium
None.

### Low

1. **docs-site/src/content/docs/commands/atlascloud.md:108 (VI :108).** The comment
   `# $0.11-$0.385` gives the range, but the CLI also prints "$0.11 expected". The comment does
   not say that the high end comes from leaving `quad` and `geometry_quality` unset. A reader
   could take $0.385 as a cap, which it is not: the CLI says the high end is "an estimate, not
   a cap". Optional fix: `# $0.11 expected, up to $0.385 with quad/detailed geometry`. This is
   cosmetic, and the current text is not wrong.
2. **docs-site/src/content/docs/commands/atlascloud.md:106 (VI :106).** The Tripo `atlas 3d`
   example uses a Tripo model, but the `--format` note now names only Hi3D and Hunyuan3D.
   Tripo has no format field. Running `atlas 3d -m tripo-h3.1/image-to-3d --format glb`
   presumably fails with a "model does not list" error. That is correct behavior, but it is not
   documented. Optional; it is outside this issue's scope.

### Informational (non-blocking, out of scope)

- `tests/unit/providers/atlascloud/pricing.test.ts:30` and
  `tests/unit/providers/atlascloud/model-input.test.ts:43-46` still use `meshy-v7/*` as
  synthetic fixtures. They test parsing behavior, not live availability, so they are harmless.
  Renaming them later would stop future greps for "meshy" from looking like stale references.
  That needs no change here; open a separate issue if wanted.

## Recommended actions

1. Merge as is. Optionally, clarify the `$0.11-$0.385` comment in both languages (Low 1).

## Metrics

- Lint and typecheck do not apply (docs only). The build passes and `verify:docs` passes 34/34.

## Unresolved questions

None.
