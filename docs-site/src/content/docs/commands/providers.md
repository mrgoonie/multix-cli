---
title: Provider directory
description: Choose a source-backed command reference for any multix AI provider.
---

## Provider pages

| Provider | Start here | Use it for | Constraint to remember |
| --- | --- | --- | --- |
| Gemini | [Commands](/commands/gemini/) | Analysis, image/video, and TTS | Video uses Gemini Omni Flash and needs a billing-enabled key. |
| OpenAI | [Commands](/commands/openai/) | Image, TTS, and STT | Codex is an experimental image-only driver. |
| MiniMax | [Commands](/commands/minimax/) | Image, video, TTS, and music | `i2i` preserves a subject for a new scene; it does not edit an input image. |
| OpenRouter | [Commands](/commands/openrouter/) | Routed image, image-to-video, TTS, and STT models | i2v first/last frames are HTTPS URLs and jobs can be polled. |
| Leonardo | [Commands](/commands/leonardo/) | Image, video, upscaling, and account tools | i2i/i2v work with existing Leonardo image IDs. |
| BytePlus | [Commands](/commands/byteplus/) | Seedream, Seedance, reference video, and 3D | Use `status` after an async submission. |
| Cloudflare | [Commands](/commands/cloudflare/) | Workers AI image/speech and AI Gateway video | Video needs an AI Gateway ID and Replicate token. |
| ElevenLabs | [Commands](/commands/elevenlabs/) | Voice, speech, audio, and dubbing | Dubbing has a job/status workflow. |
| Fish Audio | [Commands](/commands/fish/) | Native TTS (Drama 3 by default), multi-speaker turns, pronunciation dictionaries, voice models | The model is the exact `model` header; separate from OpenRouter's `fish-audio/*` models and their prices. |
| VieNeu | [Commands](/commands/vieneu/) | Vietnamese TTS on the hosted Cloud API v4: sync, pcm/ulaw streaming, async jobs, v4 voices; or your own v3 Turbo server (`--mode local`) with voice cloning | Voice ids are per engine, and the two modes never fall back to each other. Async submits reuse one `Idempotency-Key`, so a retry is never charged twice. Billed in plan tokens, not priced in USD. |
| fal.ai | [Commands](/commands/fal/) | Any queue model, plus image/video convenience commands | Status/result use the model's app id (first two path segments), not the full model id. |
| WaveSpeedAI | [Commands](/commands/wavespeed/) | Seed3D 2.0, Tripo H3.1, Hunyuan3D Rapid, Meshy and generic jobs | Do not retry an ambiguous paid submit; resume via status. |
| Atlas Cloud | [Commands](/commands/atlascloud/) | Any model: image, image edit, video, audio, and 3D | Inputs are validated against each model's schema; `--async` plus `status --wait --download` resumes a job. |
| Replicate | [Commands](/commands/replicate/) | Any model via the direct API, plus image/video convenience commands | Community models need a version; resume or cancel jobs by prediction ID. |
| Runway | [Commands](/commands/runway/) | Gen-4.5 / Gen-4 Turbo video and Gen-4 images | `video` prints a task ID unless `--wait`; resume with `status <id> --wait --download`. |
| HeyGen | [Commands](/commands/heygen/) | Video Agent (prompt-to-video), scripted avatar video, translation, lipsync, TTS, templates | API credits are billed separately from HeyGen web plans; use `status --type` matching the job (`agent` takes a session ID). |
| Sume | [Commands](/commands/sume/) | Any image or video model in Sume's catalog, including lip-sync and captions | No default model: pass `-m` or set `SUME_*_MODEL`; jobs are async unless `--wait`, and `cancel` works only while queued. |
| TopView | [Commands](/commands/topview/) | Product marketing video, talking and product avatars, product shots; API Platform models | Two APIs with separate keys and balances (Legacy credits, Platform USD); no cancel endpoint, so a submitted task is billed. |
| ToAPIs | [Commands](/commands/toapis/) | Image and video models from many vendors on one key | A reseller, not the model vendor; outputs expire after 30 days, so they are downloaded right away. |
| IteraCompute | [Commands](/commands/iteracompute/) | Pay-as-you-go image generation and editing across multiple vendors on one key | Gateway with live `POST /v1/images/price-estimate` pre-flight quotes and keyless `GET /v1/models` discovery. |
| Meta | [Commands](/commands/meta/) | Muse Image 2 images and edits, Muse Video 2 video with sound, Muse Voice Transcribe speech-to-text, SAM 3.1 segmentation | The model vendor itself; the keyed `GET /v1/models` list feeds `multix models --live`. Muse Video 2 is not available via the API from Illinois or Texas. |

Use `multix <provider> --help` and the specific subcommand's `--help` before
automating a workflow. Those commands own current options and defaults.
