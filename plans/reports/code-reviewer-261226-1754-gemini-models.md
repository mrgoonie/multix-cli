# Gemini model refresh review

Status: DONE_WITH_CONCERNS

Two compatibility and routing defects require attention before landing. The current image/video prices, current Omni limits, 1.1 price alias and dedicated transcription request/response shapes were confirmed against Google AI Studio documentation. No tests or live generation calls were made during this isolated review.

## High priority

- `worker/src/jobs/cli-command-policy.ts:291` and `worker/src/jobs/run-argv-builder.ts:210` change the forced Gemini model from Omni 1.1 to 1.2. The builder rejects any caller-supplied model differing from the forced value. Rerun uses both old explicit options and old recorded applied settings (`worker/src/jobs/rerun.ts:226`), so recorded Omni 1.1 jobs can no longer rerun. Google now routes the 1.1 API ID to 1.2 at the same pricing. Accept the legacy alias in the forced model policy and emit the canonical 1.2 ID, retaining regression coverage for an explicitly recorded 1.1 model. [Google Omni model migration](https://aistudio.google.com/docs/omni)

## Medium priority

- `src/capabilities/gemini-models.ts:152`, `src/commands/agent/models-command.ts:439` and `worker/src/jobs/catalog-view.ts:182` expose inconsistent verified task routing. A task-specific list returns the correct command, but inspecting the same model (including `multix models --model … --task …`) resolves its primary command. For example, Omni appears under video edits with `gemini edit-video`, yet its detailed usage is `gemini generate-video` and lacks the source video or interaction ID. Provide command-and-input detail per task or explicitly expose alternate task routes in the canonical detail. Test the task-to-model detail flow for image edits, video edits and multimodal transcription.

## Checks

- Verified Nano Banana 3 supports the existing generateContent path and 8K, with 300-second timeout guidance. Verified Nano Banana 3 output token prices and Omni 1.2 output token rates. [Google image generation](https://aistudio.google.com/docs/image-generation?generate-content=true), [pricing](https://aistudio.google.com/docs/pricing)
- Verified Omni 1.2 generation lasts 3–15 seconds with 10-second default, two-frame interpolation and extension are limited to 10 seconds, extension total is limited to 30 seconds, six reference images are supported, and uploaded edit video is limited to 15 seconds. [Omni](https://aistudio.google.com/docs/omni)
- Verified dedicated transcription accepts inline audio and Files API audio and uses `audioTranscriptionConfig.wordTimestamp` with response `audioTranscription.words`. [Google transcription](https://aistudio.google.com/docs/transcribe?generate-content=true)
- Reviewed request sequencing, key affinity, media boundaries, price preflight, catalog and existing focused test sources. No new auth, data exposure, database or concurrency defect was found in the inspected changes.

## Resolution

The worker accepts an explicit legacy Omni 1.1 ID and applies operator limits to the canonical 1.2 ID. The replay and argument tests cover both the old ID and the allowlist. Task-specific model lookups now return the corresponding CLI and MCP commands, examples and inputs. The CLI live lookup confirmed the edit and transcription routes.

The discovery test also caught a new dependency on Node environment access. Moving model metadata to `model-catalog.ts` kept discovery runtime-neutral. See the [verification record](../261226-1044-804-gemini-models/phase-01-start.md).
