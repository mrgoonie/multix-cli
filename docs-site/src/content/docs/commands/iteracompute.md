---
title: IteraCompute commands
description: Generate and edit images through the IteraCompute pay-as-you-go API gateway (GPT-Image, Gemini Nano Banana, Qwen Image, MiniMax H3) on one key, with pre-flight USD price estimates and live model discovery.
---

IteraCompute commands call the [IteraCompute](https://iteracompute.com) API
(`https://api.iteracompute.com/v1`) and require `ITERACOMPUTE_API_KEY`, created
in the [IteraCompute console](https://iteracompute.com/console/api-keys). One
key and one USD balance cover image generation and editing across multiple model
families.

IteraCompute is a pay-as-you-go multi-model API gateway, not the model vendor.
See the live [IteraCompute model catalog](https://iteracompute.com/models/) and
[OpenAPI spec](https://iteracompute.com/openapi.json) for current models and
rates.

## Environment

| Variable | Purpose |
| --- | --- |
| `ITERACOMPUTE_API_KEY` | API key (required for `image`, `edit`, `estimate`, and live `--estimate` / `--max-cost` pre-flight). |
| `ITERACOMPUTE_IMAGE_MODEL` | Default model for `iteracompute image` and `edit` (default `openai/gpt-image-2.6-sunburst`). |
| `ITERACOMPUTE_BASE_URL` | API root override for mocks or proxies; see [Base URL overrides and trust](/reference/environment/#base-url-overrides-and-trust). |

## Discover models and estimate cost

```bash
multix iteracompute models                                           # live image models (no key required)
multix iteracompute models --all                                     # full live catalog (no key required)
multix iteracompute estimate -m openai/gpt-image-2.6-sunburst --prompt "a blue ceramic cup" --size 1024x1024 --quality medium -n 2
multix iteracompute estimate -m gemini/gemini-nano-banana-2.1 --prompt "isometric greenhouse" -n 2
```

- `models` calls `GET /v1/models` without a key and defaults to image-capable
  models (`--all` lists the full catalog).
- `estimate` calls `POST /v1/images/price-estimate` and prints the total USD
  quote across all requested images (`-n`) without generating an image or
  billing anything. For OpenAI GPT-Image 2.6 models the API returns a total
  balance reservation (`reservation_cost_usd` / `reservation_cost_micros`); for
  Gemini it returns the total output-limit maximum (`maximum_cost_usd` /
  `maximum_cost_micros`).

## Generate images (`iteracompute image`)

```bash
multix iteracompute image "a ceramic teapot on linen, studio light" \
  -m openai/gpt-image-2.6-sunburst --size 1024x1024 --quality medium -n 1

multix iteracompute image "isometric terracotta courtyard" \
  -m minimax/MiniMax-H3-Image --aspect-ratio 16:9 --area 2K

multix iteracompute image "minimalist poster, crisp typography" \
  -m qwen/qwen-image-3.0-pro --seed 42 --format png
```

Verified image models (`GET /v1/models`, verified 2026-12-16):

- `openai/gpt-image-2.6-sunburst` (default; `generations` and `edits`)
- `openai/gpt-image-2.6-flare` (`generations` and `edits`)
- `gemini/gemini-nano-banana-2.1` (`generations`)
- `qwen/qwen-image-3.0-pro` (`generations` and `edits`)
- `minimax/MiniMax-H3-Image` (`generations` and `edits`)
- `minimax/MiniMax-H3-Image-Highspeed` (`generations` and `edits`)

### GPT-Image 2.6 variants (`sunburst` vs `flare`)

`openai/gpt-image-2.6-sunburst` and `openai/gpt-image-2.6-flare` are OpenAI's
own **GPT-Image 2.6** image generation and editing models (not IteraCompute
custom forks), routed by IteraCompute over official / authorized cloud supply
channels (`openai`, `azure`, `aws-bedrock`) under vendor-prefixed IDs:

- **`openai/gpt-image-2.6-sunburst`** (default): OpenAI's quality- and
  precision-oriented GPT-Image 2.6 variant for detailed compositions, text-heavy
  layouts, stronger prompt adherence, and structural consistency across edits
  ([IteraCompute model page](https://iteracompute.com/models/gpt-image-2-6-sunburst/)).
- **`openai/gpt-image-2.6-flare`**: OpenAI's faster, iteration-oriented
  GPT-Image 2.6 variant built for interactive drafts and high-volume generation
  ([IteraCompute model page](https://iteracompute.com/models/gpt-image-2-6-flare/)).

Both share OpenAI's standard token pricing schedule ($5/1M text input, $8/1M
image input, $30/1M image output; verified in `GET /v1/models`), accept 1–4
images per request (`b64_json`, non-streaming), and support quality tiers
`auto`, `low`, `medium`, `high`, `xhigh`, and `max`.

## Edit images (`iteracompute edit` / `i2i`)

```bash
multix iteracompute edit "replace the background with a sunlit studio" \
  --image ./photo.png -m openai/gpt-image-2.6-sunburst --size 1024x1024

multix iteracompute edit "remove the cup on the table" \
  --image ./scene.png --mask ./mask.png -m openai/gpt-image-2.6-flare
```

- Alias: `multix iteracompute i2i`.
- `--image` is repeatable and accepts local file paths or `https://` URLs
  (validated on every redirect hop, capped by `MULTIX_MAX_DOWNLOAD_MB` and the
  50 MB upload limit, and sent as `multipart/form-data` to
  `POST /v1/images/edits`).
- `--mask` optionally uploads a PNG mask file or `https://` URL.

## Options and pass-through fields

- `--format png|jpeg|webp` sets the provider `output_format` and keeps it; when
  omitted, multix converts the saved image to WebP unless `--no-webp` or
  `--image-format original` is passed.
- `--response-format b64_json|url` requests either inline base64 or a temporary
  download URL from the API; multix streams `url` downloads with
  `MULTIX_MAX_DOWNLOAD_MB` and URL safety checks, and verifies recognized image
  magic bytes before saving.
- `--background auto|opaque|transparent` (GPT-Image models) and `--seed <n>`
  (Qwen Image models) map directly to IteraCompute's request schema.
- `--param key=value` (repeatable, dotted keys nest, JSON values parse) forwards
  model-specific fields. Keys that affect price (`model`, `prompt`, `n`, `size`,
  `quality`, `area`, `aspect_ratio`, `operation`) are refused inside `--param`
  so pre-flight cost estimation stays aligned with the request.

## Outputs

- Files are saved as `iteracompute-image-<stamp>.<ext>` or
  `iteracompute-edit-<stamp>.<ext>` in `MULTIX_OUTPUT_DIR` (`./multix-output`
  by default), and `--output <path>` receives a copy of the first finalized
  image after WebP conversion (or original format when opted out).

## Cost pre-flight and `--max-cost`

```bash
multix iteracompute image "a fox in snow" --size 1024x1024 --quality medium --estimate
multix iteracompute image "a fox in snow" --size 1024x1024 --max-cost 5.00 --cost-policy estimate
```

- When `--estimate` or `--max-cost` is set, multix calls IteraCompute's
  `POST /v1/images/price-estimate` before running `image` or `edit`.
- The endpoint quotes the **total** request amount across all `-n` images (see
  [IteraCompute image billing docs](https://iteracompute.com/docs)). If the
  response echoes a mismatched `n`, multix fails closed as `unknown` so
  `--max-cost` never under-counts.
- Quotes are marked `upper_bound: "estimated"` because token-billed models
  settle on actual supplier token usage: use `--cost-policy estimate` with
  `--max-cost` when you want to enforce the quote ceiling.
- Without `ITERACOMPUTE_API_KEY`, under `--dry-run`, or if the estimate request
  fails, multix reports `status: "unknown"` (never `$0`) and fails closed under
  `--max-cost`.
- An `edit` is always priced `status: "unknown"`. The estimate endpoint takes
  no source images or mask, so its quote leaves out the input-image tokens that
  models such as GPT-Image 2.6 and MiniMax H3 bill. multix shows the quote in
  the estimate's `detail` as a floor, and `--max-cost` refuses the edit.
