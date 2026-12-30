# multix

**Give every AI agent eyes, ears, a voice and imagination.**

One CLI, one MCP server and one REST API for image, video, speech, music and 3D across 20 providers. Bring your own keys, validate any request for free with `--dry-run`, and get one JSON result shape whichever provider runs it.

[![npm](https://img.shields.io/npm/v/@mrgoonie/multix?color=black)](https://www.npmjs.com/package/@mrgoonie/multix)
[![CI](https://github.com/mrgoonie/multix-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/mrgoonie/multix-cli/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)

**[Docs](https://multix.zuey.me)** · **[Models and prices](https://multix.zuey.me/models)** · **[MCP server](https://multix.zuey.me/guides/mcp-server/)** · **[REST API](https://multix.zuey.me/guides/rest-api/)** · **[llms.txt](https://multix.zuey.me/llms.txt)**

![Isometric technical illustration of multix media workflows](docs-site/public/images/multix-isometric-banner.png)

## Demo

| Website | Quick start |
|---|---|
| ![multix website hero: give every AI agent eyes, ears, a voice and imagination](docs-site/public/images/demo-website-hero.webp) | ![multix website quick start: install in one line, CLI, MCP and REST surfaces](docs-site/public/images/demo-website-quick-start.webp) |
| **MCP dashboard** | **Models and prices** |
| ![multix MCP dashboard: setup steps, MCP URL and provider status](docs-site/public/images/demo-mcp-dashboard.webp) | ![multix models and prices catalog with task, provider and price filters](docs-site/public/images/demo-models-and-prices.webp) |

## Three ways to use it

| Surface | Where it runs | Start with |
|---|---|---|
| **CLI** | On your machine, one binary for every provider | `npm install -g @mrgoonie/multix` |
| **MCP** | In hosted assistants and agents that cannot run a CLI, over Streamable HTTP | `https://multix.zuey.me/mcp` · [guide](https://multix.zuey.me/guides/mcp-server/) |
| **REST** | From scripts and CI, with account API keys and signed webhooks | `https://multix.zuey.me/api/v1` · [guide](https://multix.zuey.me/guides/rest-api/) |

## Install

```bash
npm install -g @mrgoonie/multix
# or run without installing:
npx -p @mrgoonie/multix multix --help
```

**Requirements:** Node >= 20. Media commands also need `ffmpeg` and `magick` (ImageMagick 7+) on `PATH`, and WebP output needs `cwebp`.

## Quick start

```bash
# Check your setup
multix check

# Generate an image with Nano Banana 3
multix gemini generate --prompt "A sunset over mountains" --aspect-ratio 16:9

# Generate an image with OpenAI
multix openai generate --prompt "A clean product photo of a glass espresso cup"

# Analyze an image with Gemini Helium
multix gemini analyze --files photo.jpg --prompt "Describe this"

# Get word timestamps for recorded audio
multix gemini transcribe --files interview.mp3 --model gemini-transcribe-1 --format json

# Convert a PDF to Markdown
multix doc convert --input report.pdf

# Optimize a video to 100MB
multix media optimize --input video.mp4 --output out.mp4 --target-size 100

# Compose local stills into a clean sheet.png, numbered review.png and sheet.json
multix media sheet a.png b.png c.png d.png --columns 2 --rows 2 --numbered --output-dir ./refs

# Check a render offline (no upload, no key) and keep the receipt
multix media verify out.mp4 --profile motion-graphics --receipt-out out.receipt.json
```

Generated files go to `./multix-output/` (override with `MULTIX_OUTPUT_DIR`). Images are converted to WebP by default; pass `--image-format original` to keep the provider's format.

For an [offline blind image comparison](https://multix.zuey.me/commands/media-and-documents/#compare-saved-images-blind), run `multix media blind manifest.json --seed 71 --output-dir trial`. Give reviewers only `trial/review/` and a neutral brief for each group. After scoring, run `multix media reveal trial/answer-key.json --scores trial/review/scores.json --json`.

## Providers

| Provider | What multix runs there | Key |
|---|---|---|
| [OpenAI](https://multix.zuey.me/commands/openai/) | Image and image edits, TTS, STT, optional Codex image driver | `OPENAI_API_KEY` |
| [Gemini](https://multix.zuey.me/commands/gemini/) | Helium for analysis, transcription and extraction, Transcribe 1 for word timestamps, Nano Banana 3 images and edits up to 8K, Omni 1.2 Flash video, Flash TTS, Lyria music | `GEMINI_API_KEY` |
| [MiniMax](https://multix.zuey.me/commands/minimax/) | Image, video, speech, music | `MINIMAX_API_KEY` |
| [OpenRouter](https://multix.zuey.me/commands/openrouter/) | Image, video from frames or reference images, TTS, STT | `OPENROUTER_API_KEY` |
| [Leonardo.Ai](https://multix.zuey.me/commands/leonardo/) | Image, video, upscale | `LEONARDO_API_KEY` |
| [BytePlus](https://multix.zuey.me/commands/byteplus/) | Seedream image, Seedance video, Hyper3D and Hitem3d 3D | `BYTEPLUS_API_KEY` |
| [Cloudflare](https://multix.zuey.me/commands/cloudflare/) | Workers AI image and speech, AI Gateway-routed Replicate video | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` |
| [ElevenLabs](https://multix.zuey.me/commands/elevenlabs/) | TTS, voice cloning, STT, voice changer, SFX, music, dubbing, isolation, alignment | `ELEVENLABS_API_KEY` |
| [Fish Audio](https://multix.zuey.me/commands/fish/) | Drama 3 TTS, multi-speaker turns, pronunciation dictionaries, voice design and cloning | `FISH_API_KEY` |
| [VieNeu](https://multix.zuey.me/commands/vieneu/) | Vietnamese TTS on the hosted Cloud API v4: sync, pcm/ulaw streaming, resumable async jobs, v4 voices; or your own v3 Turbo server with `--mode local` | `VIENEU_API_KEY` (not for `--mode local`) |
| [fal.ai](https://multix.zuey.me/commands/fal/) | Any fal model, including [Kling 4.5 Preview with 1–9 ordered references](https://multix.zuey.me/commands/fal/#kling-45-preview), plus image, video, TTS and 3D shortcuts | `FAL_KEY` or `FALAI_KEY` |
| [Atlas Cloud](https://multix.zuey.me/commands/atlascloud/) | Any model: image, image edit, video, audio, 3D, with resumable predictions | `ATLASCLOUD_API_KEY` |
| [Replicate](https://multix.zuey.me/commands/replicate/) | Any Replicate model, plus image and video, with prediction status and cancel | `REPLICATE_API_TOKEN` |
| [Runway](https://multix.zuey.me/commands/runway/) | Gen-4.5 and Gen-4 Turbo video, Gen-4 images, resumable tasks | `RUNWAYML_API_SECRET` |
| [HeyGen](https://multix.zuey.me/commands/heygen/) | Video Agent prompt-to-video, avatar videos, video translation, lipsync, TTS | `HEYGEN_API_KEY` |
| [Sume](https://multix.zuey.me/commands/sume/) | Any image or video model in Sume's catalog, including lip-sync and captions | `SUME_API_KEY` |
| [TopView](https://multix.zuey.me/commands/topview/) | Product marketing videos, talking and product avatars, product shots; API Platform models such as Seedance, Wan and GPT Image 2 | `TOPVIEW_API_KEY` + `TOPVIEW_UID`, or `TOPVIEW_PLATFORM_API_KEY` |
| [ToAPIs](https://multix.zuey.me/commands/toapis/) | Reseller: Seedance, Veo, Kling, Wan, gpt-image, Gemini image, Seedream, Flux and more on one key | `TOAPIS_API_KEY` |
| [WaveSpeedAI](https://multix.zuey.me/commands/wavespeed/) | Seed3D, Tripo, Hunyuan3D and Meshy 3D, any model with resumable predictions | `WAVESPEED_API_KEY` |
| [IteraCompute](https://multix.zuey.me/commands/iteracompute/) | Pay-as-you-go image generation and editing (GPT-Image, Gemini Nano Banana, Qwen Image, MiniMax H3) with live price estimates | `ITERACOMPUTE_API_KEY` |
| [Meta](https://multix.zuey.me/commands/meta/) | Muse Image 2 images and edits, Muse Video 2 video with sound, Muse Voice Transcribe speech-to-text, SAM 3.1 segmentation, and the live list of models your key can call | `META_API_KEY` |

Provider-neutral commands work across them: [`multix generate`](https://multix.zuey.me/commands/generate/) (one request shape, any provider), [`multix speech`](https://multix.zuey.me/commands/speech/), [`multix scene`](https://multix.zuey.me/commands/scene/), [`multix catalog`](https://multix.zuey.me/commands/catalog/), and [`multix media` / `multix doc`](https://multix.zuey.me/commands/media-and-documents/) for local ffmpeg, ImageMagick and document work. Full list: [Commands](https://multix.zuey.me/commands/).

## Prompt library

`multix prompt` turns media and links into prompts that re-create their style, and keeps them in a searchable library ([docs](https://multix.zuey.me/commands/prompt/)):

```bash
multix prompt extract photo.jpg --save                  # image, video or audio file
multix prompt extract https://youtu.be/dQw4w9WgXcQ      # YouTube is read by Gemini itself
multix prompt extract https://x.com/user/status/123     # social or web page, needs ANYMD_API_KEY
multix prompt extract clip.mp4 --target gemini-omni-1.2-flash --output recipe.json
multix prompt save recipe.json --tag launch
multix prompt search neon portrait --modality image
multix prompt render prm_1a2b3c4d --var subject="a red bicycle"
multix prompt verify prm_1a2b3c4d --reference photo.jpg   # generate, then score how close the style came
```

## Configuration

Set at least one provider key from the table above, in `.env` in your project root or in `~/.multix/.env`. `multix check` shows which keys are set and how to get the missing ones. Priority is `process.env`, then `./.env`, then `~/.multix/.env`.

- Add `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, … to rotate Gemini keys when one is rate-limited. Keys from the same Google Cloud project share one quota.
- A project `.env` may only set the variables multix reads. `*_BASE_URL` and the Cloudflare IDs in a project `.env` are used only when the key sent with them comes from the same file, so a cloned repository cannot redirect your own key. Review a cloned repository's `.env` before running multix in it.
- Optional settings (base URLs, default models, output, history, cache and upload limits) are listed in [`.env.example`](.env.example) and the [environment reference](https://multix.zuey.me/reference/environment/).

## For AI agents

Every command takes `--json` and `--dry-run`, and errors exit with a class code, so an agent can find a model, validate a call for free, check its own result and recover without trial and error:

```bash
multix -V                                     # version, then where an agent should start
multix guide                                  # the agent protocol in one screen
multix skills                                 # agent skills shipped with multix; `multix skills multix` prints one
multix models --task video --ready            # which command and model serve a task, key set or not
multix models --model google/gemini-3.8-flash-tts  # a verified model's inputs, voices, formats, how to run it
multix models --task speech --live            # plus what provider catalogs list now (cached)
multix catalog discover -t image-to-video     # models fal, Atlas Cloud and WaveSpeedAI list now, and whether multix can run them
multix catalog quotes -q "seedance 2.0"       # third-party price quotes across providers (display only, never used for budgets)
multix models --task video --live --json      # every generate provider for the task, with its models
multix generate video "waves" --provider atlas --image frame.png --dry-run --json  # one request shape, any provider
multix models --task image --live --sort released   # newest first by provider-listed date; undated last
multix fal image "a red fox" --dry-run --json # validate; show the request instead of sending it (works without a key)
multix fal image "a red fox" --json           # one-line multix.result/v1 envelope on stdout
multix elevenlabs tts --text "Hi" --estimate  # price range, units, rate and source; nothing is sent
multix elevenlabs tts --text "Hi" --max-cost 0.01  # refuse before sending unless the cost fits
multix history stats --by model               # runs, success rate, p50/p90 time, cost, credits, tokens
multix catalog compare -t video --resolution 720p --duration 10 --audio on --aspect-ratio 16:9  # rank prices for one exact request
multix catalog route video --model kling-v3-pro --duration 5  # providers that serve the same model and settings, and why others cannot
multix rerun last                             # repeat a recorded run
```

- **One result envelope** (`multix.result/v1`): output files with size, MIME, SHA-256, dimensions and duration, provider-reported usage, a cost receipt, and the next commands to run. An unknown cost stays `null`, never $0.
- **Exit codes with `--json`:** `2` usage or input (including a refused `--max-cost`), `3` key or setup, `4` temporary (retry), `5` rejected (quota, safety, model), `6` timed out (the job may still run), `129`/`130`/`143` cancelled, `1` unknown.
- **Run history** in `~/.multix/history.jsonl`, without keys or signed URLs (`MULTIX_HISTORY=0` turns it off).
- **Model presets:** `multix presets set fast --model image=fal:fal-ai/flux/schnell --default` saves preferred models per task; a command run without `--model` then uses them (`MULTIX_PRESET=<name|none>` picks another or none for one run), and an explicit `--model` always wins. The MCP server and REST API keep presets per account (`multix_presets`, `/api/v1/model-presets`). [Model presets](https://multix.zuey.me/guides/model-presets/).
- **Provider routing:** `multix generate video "waves" --model kling-v3-pro --route price --route-providers fal,atlas` lets your policy pick among the providers you approve; it never changes the model, tier or settings. Trying a second provider is off by default and happens only after a refusal that proves nothing was bought. [Provider routing](https://multix.zuey.me/guides/provider-routing/).
- **Verified models only:** `multix models --model` inspects models checked against the provider's own schema; generic runners (`fal run`, `replicate run`, OpenRouter, Atlas) pass other model ids through, marked unverified.

Details: [For AI agents](https://multix.zuey.me/reference/for-ai-agents/) and [Catalogue](https://multix.zuey.me/commands/catalog/).

## Remote MCP server and REST API

`worker/` holds an optional MCP server that runs multix commands in Cloudflare Containers over Streamable HTTP. It is a separate package and is not part of the npm CLI. A hosted instance runs at `https://multix.zuey.me/mcp` for invited GitHub accounts; sign in at `/dashboard` to add your provider keys and output storage.

```bash
claude mcp add --transport http multix https://multix.zuey.me/mcp
```

- **MCP tools:** `multix_catalog`, `multix_model_catalog`, `multix_model_discovery`, `multix_route`, `multix_run`, `multix_decide`, `multix_video_qa`, `multix_route_run`, `multix_job_status`, `multix_job_cancel`, `multix_skills`, `multix_presets`, `multix_library`, `multix_library_manage`, `multix_library_organize`, `multix_library_costs`, `multix_library_share`, `multix_library_trash`, `multix_rerun`, plus `multix_skills_manage` and `multix_workflow` where enabled. Output files are written to your own R2 or S3-compatible bucket and returned as URLs. [MCP server guide](https://multix.zuey.me/guides/mcp-server/).
- **REST API** at `/api/v1` uses an account API key (`mxk_…`) and supports signed [Standard Webhooks](https://www.standardwebhooks.com) for job events. In the Dashboard, open **API keys** to create a key or [edit its scopes](https://multix.zuey.me/guides/rest-api/#scopes) without replacing it. [REST API guide](https://multix.zuey.me/guides/rest-api/), reference at [`/api/docs`](https://multix.zuey.me/api/docs).
- **Usage and budgets:** every remote job is recorded per account with its cost (unknown stays unknown, never zero); budgets warn or block new jobs, and `multix history sync` adds CLI runs when you ask. Dashboard, `multix_usage` and `/api/v1/usage`. [Usage guide](https://multix.zuey.me/guides/usage-and-budgets/).
- **Media library:** the files of every remote job in one library per account, with folders, projects, collections that can fill themselves, tags, ratings and reviews, over your own bucket, with full-screen previews of pictures, video, audio, 3D, PDF and text (Dashboard, `multix library list|download`, `multix_library`, `/api/v1/library`); commands take a library file by reference (`--ref multix://media/<id>` or `@project/alias`); each file shows how it was made and can be made again as a new version (`multix library lineage|rerun`); costs are split per file, project or model without counting a run twice, with alerts and unused files (`multix library costs|alerts|unused`); an AI model can describe and tag files and find them by meaning in any language, off by default and within a budget (`multix library ai`, `multix library search|similar`); `multix library shares` makes public links with a password and an end date that can be revoked; `multix library trash|cleanup|duplicates` tidies up without ever deleting by itself; `multix library backups` writes encrypted backups and restores them on this or another server ([guide](https://multix.zuey.me/guides/library-backups/)); `multix library upload` adds local files and `multix library sync on` (off by default) sends the files of later CLI runs. [Media library guide](https://multix.zuey.me/guides/media-library/).
- **Film QA:** `multix video judge take.mp4 --preset action --adaptive` scores time ranges with Gemini Decision 2. Add `--hybrid` for FFmpeg checks and a Gemini Helium review of selected stills. `--frame-questions` takes custom choice IDs and adds paid midpoint checks. Use `--estimate` first. See [video QA](https://multix.zuey.me/guides/video-analysis/) for CLI, MCP and REST examples, action verification, ranking and trimming. Read `skill://multix/video-qa/SKILL.md` over MCP. For your own typed questions use [`multix gemini decide`](https://multix.zuey.me/commands/gemini/).
- **Video analysis and reuse:** `multix video analyze` asks Gemini to judge each time range (pass, minor or fail) and flag problems. Search a folder or the media library with `multix video search`, or query the library via MCP (`multix_library` `segments`) or REST (`/api/v1/library/segments`). Cloudflare Workers with `MULTIX_VIDEO_QA` use D1 for saved analyses and segment search. The self-hosted Node server uses SQLite. Videos stay in your bucket. [Video analysis guide](https://multix.zuey.me/guides/video-analysis/).
- **Workflows:** a skill can hold a graph of commands, such as image, video and edit in several formats plus music; the server runs independent steps at the same time, shows the whole price first, and never submits a step twice after a restart (`multix workflow plan|run`, `multix_workflow`, `/api/v1/workflows`, Dashboard). [Workflows guide](https://multix.zuey.me/guides/workflows/).
- **Self-hosted:** the same MCP server, dashboard and REST API run as one Node.js container (`ghcr.io/mrgoonie/multix-server:<version>`) on Docker, Compose or Kubernetes. [Self-hosted server guide](https://multix.zuey.me/guides/self-hosted-server/).

```bash
curl -s https://multix.zuey.me/api/v1/me -H "Authorization: Bearer $MULTIX_API_KEY"
```

## Troubleshooting

- **No API key found:** run `multix check`; it prints setup instructions.
- **ffmpeg or magick not found:** install them with your package manager (`brew install ffmpeg imagemagick`, `sudo apt-get install ffmpeg imagemagick`), or from [ffmpeg.org](https://ffmpeg.org/download.html) and [imagemagick.org](https://imagemagick.org/script/download.php) on Windows.
- **Gemini free tier:** image and video generation need a billing-enabled key ([AI Studio](https://aistudio.google.com/apikey)).
- **MiniMax video times out:** the default wait is 10 minutes, and long videos can take longer.

More: [Output and troubleshooting](https://multix.zuey.me/reference/output-and-troubleshooting/).

## Contributing

```bash
git clone https://github.com/mrgoonie/multix-cli
npm install
npm run build
npm test
```

Read [AGENTS.md](AGENTS.md) before opening a PR: every change starts from an issue, commits use conventional commit types, and docs ship with the change.

Releases are automated with Release Please. `main` publishes stable versions to npm with dist-tag `latest`; `dev` publishes `vX.Y.Z-beta.N` with dist-tag `beta`.

## License

MIT — see [LICENSE](LICENSE).
