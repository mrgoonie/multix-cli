---
title: WaveSpeedAI 3D
description: Generate 3D assets using Seed3D 2.0, Tripo H3.1, Hunyuan3D Rapid, and Meshy.
---

WaveSpeedAI provides asynchronous 3D inference via a single API key, including Seed3D 2.0 (available independently from Atlas Cloud). This provider also accepts arbitrary endpoint IDs with `wavespeed run`.

## Configure

Set `WAVESPEED_API_KEY` in your shell or `~/.multix/.env`. Then run `multix check`. Use [WaveSpeedAI access keys](https://wavespeed.ai/accesskey).

## Image-to-3D

```sh
multix wavespeed 3d --ref ./object.png --model bytedance/seed3d-2.0/image-to-3d
multix wavespeed 3d --ref ./object.png --model tripo3d/h3.1/image-to-3d
multix wavespeed 3d --ref ./object.png --model wavespeed-ai/hunyuan-3d-v3.1/image-to-3d-rapid
multix wavespeed 3d --ref ./front.png --ref ./left.png --model tripo3d/h3.1/multiview-to-3d
multix wavespeed 3d --ref ./object.png --model meshy/v7.1/image-to-3d
```

For Meshy multi-view, 1–4 images are allowed. Tripo multiview needs 2–4 images, with the first as the front view. Use `multix wavespeed models` for the curated model IDs.

For advanced fields use JSON to match each provider's model schema:

```sh
multix wavespeed 3d --ref ./object.png --model bytedance/seed3d-2.0/image-to-3d --input '{"subdivision_level":"high"}'
multix wavespeed run bytedance/seed3d-2.0/image-to-3d --file image=./object.png --input '{"subdivision_level":"medium"}'
```

## Text-to-3D

```sh
multix wavespeed 3d "a small wooden chest" --model tripo3d/h3.1/text-to-3d
```

## Resumable jobs

```sh
multix wavespeed 3d --ref ./object.png --detach
multix wavespeed status PREDICTION_ID --wait
multix wavespeed status PREDICTION_ID --no-download
```

A failed submit with uncertain status is **not retried automatically** because the remote job may have started and incurred charges. GET status requests may be retried. Returned storage upload URLs are short-lived credentials and are used only for direct upload, without the WaveSpeed API key.

Prices shown on model pages are not necessarily the final billed cost. Do not assume a catalog unit price equals one generation. WaveSpeedAI reports no charge for a prediction (its result API has no cost field), so the JSON printed after a download carries no price; check billing in your WaveSpeedAI account.

Outputs are GLB. Tripo H3.1 returns FBX when you pass `--input '{"quad":true}'`. Downloaded files are named `wavespeed-<predictionId>-<n>.<ext>` from the prediction ID that was submitted or passed to `status`.

## Options

| Flag | Applies to | Meaning |
|---|---|---|
| `-m, --model <id>` | `3d` | Preset ID. Default: Seed3D 2.0 with `--ref`, Tripo H3.1 text-to-3D without |
| `--ref <path\|url>` | `3d` | Reference image; repeat for multi-view models. Local files are uploaded first |
| `--input <json\|@file>` | `3d`, `run` | Extra model fields, sent as-is |
| `--file <field=path>` | `run` | Upload a local file into a field; `field[]=path` appends to an array |
| `--detach` | `3d`, `run` | Print the accepted prediction ID and return |
| `--no-download` | `3d`, `run`, `status` | Print the raw prediction JSON instead of saving files |
| `--output <file>` / `--output-dir <dir>` | `3d`, `run`, `status` | Where to save. With several output files, `--output` takes the mesh (else the first file) and the rest go to the output directory. A file whose URL has no extension is named from its Content-Type, else `.bin` |
| `--wait-timeout <ms>` | `3d`, `run`, `status` | Polling limit (default 900000); must be a positive whole number |

Shapes are checked before any upload or paid request: an image model takes one
`--ref` and no prompt, a text model a prompt and no `--ref`. `enable_base64_output`
is refused unless you pass `--no-download`, because base64 outputs leave nothing
to download after the run is billed.

## Upload and any model

```sh
multix wavespeed upload ./object.png        # prints {"url": ...}
multix wavespeed run tripo3d/h3.1/image-to-3d --input '{"image":"https://example.com/a.png","texture_quality":"detailed"}'
```

## fal.ai alternatives

The existing fal client now also has a typed 3D command:

```sh
multix fal 3d --ref ./object.png --model hitem3d/hi3d/v3.0/image-to-3d --input '{"resolution":"2048quality"}'
multix fal 3d --ref ./object.png --model hitem3d/hi3d/image-to-3d --input '{"model":"hitem3dv2.1","resolution":"1536pro"}'
multix fal 3d --ref ./object.png --model fal-ai/hunyuan-3d/v3.1/pro/image-to-3d
multix fal 3d --ref ./object.png --model meshy/v7.1/image-to-3d
multix fal 3d --ref ./front.png --ref ./side.png --model tripo3d/h3.1/multiview-to-3d
```

fal jobs support `--detach` and existing `multix fal result/status` receipt-based resumption. Provider schemas and cost tiers differ.

**References:** [WaveSpeed upload API](https://wavespeed.ai/docs/upload-files-api), [WaveSpeed result polling](https://wavespeed.ai/docs/get-result), [Seed3D model](https://wavespeed.ai/models/bytedance/seed3d-2.0/image-to-3d), [fal Hi3D](https://fal.ai/models/hitem3d/hi3d/v3.0/image-to-3d/api).
