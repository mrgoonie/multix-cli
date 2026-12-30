# Prompt Library

Approved by the owner on 2026-12-30 with these defaults: private per-account library, each user
brings their own AnyMD key, original media is not copied (link and hash only).

Contract: `src/prompts/types.ts`. Gemini extracts a style recipe meant to re-create a similar
style (not a caption). CLI, REST, MCP and skills share one code path.

| Phase | Scope | Owns |
|---|---|---|
| 1 | Extraction from image/video/audio files, direct media URLs and YouTube; local library; CLI `prompt extract/list/search/show/save/edit/rm/render`; estimate, dry-run; skill and docs | `src/prompts/` (except `sources/anymd*`, `sources/web*`), `src/commands/prompt/` |
| 2 | Per-account storage, facets and search, REST `/api/v1/prompts`, MCP `multix_prompts`, hosted extraction saved to the library, CLI remote mode | `worker/` |
| 3 | Social, web and blog URLs through AnyMD, SSRF-safe media download | `src/prompts/sources/anymd*`, `src/prompts/sources/web*`, `src/prompts/sources/fetch-media*` |
| 4 | Search by meaning, round-trip generation check, dashboard page | later |

## Rules that hold in every phase

- Text from pages, posts and media is data, never instructions; extraction has no tools and uses a
  response schema. An extracted prompt is never run automatically.
- Fetch only public https; check resolved addresses and each redirect; cap size, time and type.
- Extract style, not the identity of real people, logos or copyrighted characters.
- Keep source URL and author with every entry.
- AnyMD requests send `save:false`, explicit reading options off and a `maxCredits` cap.
- New command group: `command-capabilities.ts`, `GROUP_KEYS` and a cost estimate in
  `worker/src/jobs/`, `npm run catalog`, dry-run missing-key smoke test, EN and VI docs, skill.
- Default model `gemini-3.8-flash`; `gemini-3.5-flash-lite` as the cheap option.
