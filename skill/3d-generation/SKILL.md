---
name: 3d-generation
description: Generate 3D models with multix through WaveSpeedAI Seed3D/Tripo/Hunyuan/Meshy, fal.ai Hi3D/Tripo/Hunyuan/Meshy, BytePlus and Atlas Cloud. Use when the user asks for a 3D model, mesh or asset from views or a description.
version: 1.30.2 # x-release-please-version
license: MIT
metadata:
  tasks: 3d
---

# multix 3D generation

Check verified model capabilities before picking a model: `multix models --task 3d --ready` lists each command with its default model and whether its key is set, and `multix models --model <id>` shows a verified model's inputs and example. The capability registry is authoritative; do not rely on a static model list. Agent protocol, keys and output dir: [../SKILL.md](../SKILL.md). Atlas Cloud 3D (`multix atlas 3d`) and its async/resume rules are in [../SKILL.md](../SKILL.md#atlas-cloud). Price an Atlas 3D run before it runs with `--estimate` (or cap it with `--max-cost <usd> --cost-policy estimate`); `multix models --task 3d --live` lists every Atlas 3D model with its price range and `multix catalog models --task 3d` one price per configuration.

## When to use

- Generate 3D models through WaveSpeedAI, fal.ai, Atlas Cloud and BytePlus

## BytePlus Hyper3D / Hitem3d

```bash
multix byteplus 3d --input-image ./front.png ./side.png --prompt "Generate from these views"
```

The default model is set by `BYTEPLUS_3D_MODEL` (see the environment table in [../SKILL.md](../SKILL.md#environment-variables-selected)).

## WaveSpeedAI

Auth is `WAVESPEED_API_KEY`. Defaults: `bytedance/seed3d-2.0/image-to-3d` with `--ref`, `tripo3d/h3.1/text-to-3d` with a prompt only. `multix wavespeed models` lists the verified IDs and their input field.

```bash
multix wavespeed 3d --ref ./object.png                                          # Seed3D 2.0
multix wavespeed 3d "a wooden chest" -m meshy/v7.1/text-to-3d
multix wavespeed 3d --ref ./front.png --ref ./left.png -m tripo3d/h3.1/multiview-to-3d
multix wavespeed 3d --ref ./object.png -m wavespeed-ai/hunyuan-3d-v3.1/image-to-3d-rapid --detach
multix wavespeed status <predictionId> --wait                                  # resume; never resubmits
multix wavespeed 3d --ref ./object.png --input '{"subdivision_level":"high"}'   # model-specific settings
```

- Image models take one `--ref`; Tripo multiview needs 2-4 (front, left, back, right order); Meshy multi-image takes 1-4. Text models take a prompt and no `--ref`. Shapes are checked before any upload or paid request.
- Local images upload through a signed storage URL that never receives the API key; `https://` URLs pass through.
- A submit with an unknown outcome is not retried (it may be billed): resume with `status` or check WaveSpeedAI's prediction history.

## fal.ai

Auth is `FAL_KEY`. `multix fal 3d` covers Tripo H3.1 (image, text, multiview), Hi3D v3.0 and v2.1, Hunyuan3D 3.1 Pro and Rapid, and Meshy v7/v7.1. Default: `tripo3d/h3.1/image-to-3d` with `--ref`, `tripo3d/h3.1/text-to-3d` without.

```bash
multix fal 3d --ref ./object.png -m hitem3d/hi3d/v3.0/image-to-3d --input '{"resolution":"2048quality"}'
multix fal 3d --ref ./object.png -m hitem3d/hi3d/image-to-3d --input '{"model":"hitem3dv2.1","resolution":"1536pro"}'
multix fal 3d --ref ./object.png -m fal-ai/hunyuan-3d/v3.1/pro/image-to-3d
multix fal 3d --ref ./a.png --ref ./b.png -m meshy/v7.1/multi-image-to-3d --detach   # resume with fal status / fal result
```

Output follows each endpoint: Hunyuan3D 3.1 Rapid text-to-3D returns OBJ, Hi3D follows `export_format` (default GLB), Tripo returns GLB or FBX, Meshy and the other Hunyuan presets GLB. `multix models --model <id>` lists the formats.

## Cost

Neither command has a pre-flight price: texture, geometry and PBR settings change the charge. A model page's list price is not the cost of one run. WaveSpeedAI reports no charge for a prediction (its result API has no cost field), so the printed JSON carries none; check billing in the WaveSpeedAI account.
