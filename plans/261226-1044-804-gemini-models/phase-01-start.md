---
title: "Update native Gemini routes"
status: completed
---

# Update native Gemini routes

Check model IDs, request shapes and limits in the [Google AI Studio catalog](https://aistudio.google.com/docs/models) and [API pricing](https://aistudio.google.com/docs/pricing).

- Update src/providers/gemini and src/capabilities for Helium and the Gemini 4 alternatives, Nano Banana 3, Omni 1.2 and recorded audio transcription. Keep general multimodal transcription for prompts and video.
- Align src/budget, the generation adapter, worker job policy and generated catalog. Preserve estimated cost ceilings and check overrides.
- Update the README, example configuration, skills and both docs-site locales. Run provider tests, CLI smoke tests, lint, typecheck, build, MCP and docs verification. Use metadata reads and dry runs only for live checks.
- Review model selection, task-specific limits and budget assumptions. Revert the changes together if a default and its request or pricing prove incompatible.

## Verification

- The [independent review](../reports/code-reviewer-261226-1754-gemini-models.md) identified two issues with task routing and recorded Omni model IDs. Both have regression coverage.
- Google's Models API returned all 17 native IDs in the verified registry for the configured key. Checks used metadata and dry runs only. No content was sent for generation or transcription.
- A clean catalog build on Linux produced the same 37 groups and 309 commands, byte for byte. The Windows generator wrote the catalog but failed to launch Biome through its extensionless path. Running the Windows formatter separately succeeded.
- Lint checked 1,406 files. TypeScript, the CLI build, 519 focused tests and all 34 docs tests passed. The unmodified 1.37.0 checkout reproduced the Windows environment and missing grep failures. The discovery regression was fixed in the shared model metadata.
- Both Linux suites ran against the same code. Of 241 CLI test files, 230 passed initially, ten were skipped and the budget smoke test timed out. All 17 cases in that file passed in isolation.
- Worker type checks and bundle validation passed. Of 104 Worker test files, 93 passed initially, two were skipped and nine needed reruns. After restoring the executable bits from Git on the Linux test fixtures and running smaller groups, all nine passed. The standalone FFmpeg workflow passed with six CPU cores and its original 20-second deadline. The full suites did not pass in a single invocation.
