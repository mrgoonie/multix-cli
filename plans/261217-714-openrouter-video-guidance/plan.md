---
title: "Add OpenRouter video guides and audio selection"
description: "Support ordered image guides and explicit soundtrack selection across the OpenRouter CLI and hosted runner."
status: completed
priority: P2
effort: 3h
tags: [openrouter, video, cli, worker]
created: 2026-12-17
---

# OpenRouter video guidance

Issue [#714](https://github.com/mrgoonie/multix-cli/issues/714). Implement the CLI payload first, then publish the hosted catalog against a container that accepts the new flags. Existing first/last-frame invocations and asynchronous job handling need no migration.

- [x] Accept ordered local or HTTPS references as `input_references` in `openrouter i2v`. Keep first and last frames separate. Validate the mode for real submissions and estimates.
- [x] Forward explicit positive and negative audio flags. Omission leaves the provider default intact.
- [x] Keep the generic `generate video --image` contract as one HTTPS first frame and optional HTTPS last frame. Use explicit `openrouter i2v --ref-image` for ordered guides so a file name or count never silently changes the meaning of a frame.
- [x] Keep hosted inputs in the download sandbox. Verify the generated catalog and reject conflicting options before running the job.
- [x] Price silent Veo and 720p Muse image guidance against the OpenRouter video model catalog. Keep unknown SKUs unpriced.
- [x] Document the CLI, hosted behavior and model limits in English and Vietnamese.
- [x] Run final CLI and worker checks, docs verification, offline Muse smoke test and isolated review.

**Verification.** A local integration copy including the platform fixes from [#715](https://github.com/mrgoonie/multix-cli/issues/715) passed lint, typecheck, build, 3,760 CLI tests (20 skipped), 862 worker tests, worker bundle validation and 34 docs tests. [Isolated review](../reports/code-reviewer-261217-1435-openrouter-video.md) verified the fixes for echoed inline images, server-selected durations and both language versions of the pricing reference. A 30-second 720p dry run used 14 ordered image guides and explicit audio with a $2.40 strict ceiling. No live OpenRouter job was submitted by the new CLI. Deployment remains separate.

**Rollout and rollback.** CLI, worker policy/catalog, and docs have distinct file owners and run in that order where they depend on CLI semantics. Risk is highest at the hosted boundary because uploaded references become file reads and audio may change spend. Ship container first per `AGENTS.md`, then worker catalog/policy. Roll worker catalog/policy back first to stop accepting new flags if needed. The widened container continues to run old frame commands, so rollback requires no data changes.

**Upstream references**

- [OpenRouter video generation guide](https://openrouter.ai/docs/guides/overview/multimodal/video-generation)
- [OpenRouter video submit request schema](https://openrouter.ai/docs/api/api-reference/video-generation/submit-a-video-generation-request)
- [OpenRouter video model pricing overview](https://openrouter.ai/collections/video-models)
