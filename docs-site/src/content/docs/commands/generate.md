---
title: Generate (all providers)
description: Image, video, lip-sync, upscale and 3D on any provider with one set of flags, explicit routing, and inputs checked before any request.
---

`multix generate <task>` puts image, video, lip-sync, upscale and 3D on 15
providers behind one set of flags. It does not replace the provider commands;
it maps your request onto the one that serves it and runs that command, so
validation, `--estimate` / `--max-cost`, polling, downloads, history and the
`multix.result/v1` envelope are the provider command's own. Each provider needs
its own key (see [Environment variables](/reference/environment/)).

Tasks: `image` (text-to-image, or image edit with `--image`), `video`
(text-to-video, or image-to-video with `--image` and optionally `--end-image`,
or ordered `--reference-image` inputs on the Kling 4.5 Preview route),
`lipsync`, `upscale`, `3d` (text-to-3D from a prompt, or image-to-3D from one or
more `--image` views).

Providers: `gemini`, `minimax`, `openai`, `openrouter`, `leonardo`,
`byteplus`, `cloudflare`, `fal`, `atlas`, `replicate`, `runway`, `sume`,
`topview`, `heygen`, `wavespeed`.

## Find a model

```bash
multix models --task video --live                 # every provider serving the task, with its models
multix models --task video --live --ready --json  # only providers whose key is set, as JSON
```

With `--live` and a generate task, the JSON gains `providers`: one entry per
provider serving the task, with or without a key.

```json
{
  "provider": "atlas",
  "task": "video",
  "ready": false,
  "keys": ["ATLASCLOUD_API_KEY"],
  "command": "multix generate video --provider atlas --model <id>",
  "default_model": "bytedance/seedance-v1-pro-fast/text-to-video",
  "any_model": true,
  "source": { "kind": "live", "state": "fresh", "url": "https://api.atlascloud.ai/api/v1/models", "fetched_at": "2026-11-07T07:00:00.000Z" },
  "models": [{ "id": "bytedance/seedance-v1-pro-fast/image-to-video", "label": "Seedance V1 Pro Fast", "tasks": ["image-to-video"] }]
}
```

`source.kind` is `live` when the provider's catalog was read (fal, OpenRouter,
Atlas Cloud, Replicate, Leonardo, Sume, TopView; cached like the other
`--live` catalogs) and `static` otherwise. A list that needs a key, or a read
that failed, falls back to the models multix knows, with the reason in
`source.error`. `tasks` are the capability tasks a model serves (`image`,
`image-edit`, `video`, `image-to-video`, `lipsync`, `upscale`, `3d`).
`any_model` means the command passes any provider model id through. For `3d`,
Atlas Cloud's list is its live 3D model and price list; fal, WaveSpeedAI and
BytePlus list the presets multix verified against each endpoint's schema, and
only those run through `generate`.

## Run

```bash
multix generate image "a red fox" --provider fal --aspect-ratio 16:9 --output fox.png
multix generate image "make it night" --provider openai --image day.png
multix generate video "waves at dusk" --model atlas:bytedance/seedance-v1-pro-fast/image-to-video --image frame.png
multix generate video "slow pan" --provider byteplus --image a.png --end-image b.png --duration 5 --no-generate-audio
multix generate lipsync --provider heygen --video in.mp4 --audio line.wav --output out.mp4
multix generate upscale --provider leonardo --image <leonardo-image-id>
multix generate 3d "a wooden chest" --provider fal --model meshy/v7.1/text-to-3d --output chest.glb
multix generate 3d --provider wavespeed --image front.png --image left.png --model tripo3d/h3.1/multiview-to-3d
```

| Flag | Meaning |
| --- | --- |
| `--provider <id>` | Provider. Required unless `--model <provider>:<model>` names it. Nothing picks one for you unless you pass `--route`. |
| `--model <id>` | Model id, or `<provider>:<model>`. Defaults to the provider command's default. |
| `--image <path\|url>` | Input image, repeatable: image edit, first frame, lip-sync subject, upscale source, view of the object for 3D. |
| `--end-image <path\|url>` | Last frame of an image-to-video run (needs `--image`). |
| `--reference-image <url>` | 1–9 ordered public HTTPS URLs for `--model kling-v4.5-preview` with `--route` (fal only). Repeat once per image. Do not combine with `--image` or `--end-image`. |
| `--video`, `--audio` | Source video and audio track (lip-sync). |
| `--aspect-ratio`, `--resolution`, `--duration`, `--num-images` | Mapped onto the provider's own flags and values. |
| `--generate-audio` / `--no-generate-audio` | Soundtrack on video models that make one. |
| `--route <policy>`, `--route-providers`, `--route-region` | Let `priority`, `price`, `latency` or `reliability` pick among the providers you approve, for a portable model; see [Provider routing](/guides/provider-routing/). |
| `--route-fallback`, `--route-attempts <n>` | Try the next approved provider after a refusal that proves nothing was bought. Off unless `MULTIX_ROUTE_FALLBACK=true`; needs `--max-cost`. |
| `--output <path>` | Save the result here (copied from the provider command's file when it has no `--output`). |
| `--async` | Submit and return the job id and resume command instead of waiting. |
| `--wait-timeout <ms>` | How long to wait. Default: `MULTIX_WAIT_TIMEOUT`, else the provider command's. |
| `--json`, `--dry-run`, `--estimate`, `--max-cost`, `--cost-policy` | Passed to the provider command. `--max-cost` is refused when that command cannot enforce it. |

`--estimate` prices the default image and video models of gemini (images), openai (`gpt-image-2`), minimax, openrouter (images and `google/veo-3.1` video), fal, replicate, byteplus (images and the [listed Seedance models](/commands/byteplus/#seedance-video)), runway, cloudflare (video), atlas, sume and toapis from each provider's own price list, plus Gemini video with `--model gemini-omni-1.2-flash` and `topview run` on per-second and per-image routes. The default Gemini video model, Leonardo, Cloudflare images, HeyGen and TopView Seedance routes stay `unknown` (never $0), so `--max-cost` refuses them; see [Image and video prices](/reference/for-ai-agents/#image-and-video-prices) for the prices, sources and reasons.

For `--provider openrouter`, `generate video` stays in frame mode: pass one
public HTTPS `--image` as the first frame and optionally one public HTTPS
`--end-image`. It does not infer reference mode from repeated `--image` values;
use [`multix openrouter i2v`](/commands/openrouter/#image-to-video-jobs) with
`--ref-image` for ordered references. Explicit `--generate-audio` or
`--no-generate-audio` is forwarded when supplied; omit both unless the selected
model supports the control. Model support and regional availability vary, and
`--dry-run` cannot verify provider eligibility.

A request the provider command cannot take (an unsupported task, a flag it has
no equivalent for, a local file where it needs a URL) fails with
`CONFIG_ERROR` (exit 3) before any request, naming each field and the providers
that can do the task.

## Output

The envelope is the provider command's `multix.result/v1`, plus `route`:

```json
{
  "schema": "multix.result/v1",
  "ok": true,
  "command": "fal image",
  "provider": "fal",
  "route": {
    "via": "generate",
    "task": "image",
    "provider": "fal",
    "command": "fal image",
    "args": ["a red fox", "--image-size", "landscape_16_9", "--json"]
  },
  "model": "fal-ai/flux/schnell",
  "outputs": [{ "path": "fox.png", "mime": "image/png" }]
}
```

## Coverage

| Task | Providers |
| --- | --- |
| image | gemini, minimax, openai, openrouter, leonardo, byteplus, cloudflare, fal, atlas, replicate, runway, sume, topview |
| image edit (`image --image`) | gemini, minimax, openai, openrouter, leonardo, byteplus, atlas, runway, sume |
| video | gemini, minimax, leonardo, byteplus, cloudflare, fal, atlas, replicate, runway, sume, topview, heygen |
| image-to-video (`video --image`) | gemini, minimax, openrouter, leonardo, byteplus, fal, atlas, replicate, runway, sume, topview, heygen |
| lipsync | heygen, sume |
| upscale | leonardo (Leonardo image ids only) |
| 3d | atlas, byteplus (Hyper3D Gen2, Hitem3d 2.0), fal, wavespeed (verified presets only) |

### 3D

`generate 3d` runs `atlas 3d`, `byteplus generate-3d`, `fal 3d` or
`wavespeed 3d` and takes a prompt, `--image` (repeatable), `--model`,
`--output`, `--async` and `--wait-timeout`. Before any upload or request it
checks the shape the model takes: a text model needs a prompt and no image, an
image model one image and no prompt, a multiview model 2-4 images (Tripo) or
1-4 (Meshy), Hitem3d at least one image, BytePlus at most 5. On fal and
WaveSpeedAI a model outside the verified presets is refused; use `fal run` or
`wavespeed run` for it. Atlas Cloud checks the request against the model's
published schema.

On fal, [Meshy v7.5](/commands/fal/#3d-models) has a proven price, so `--max-cost`
works. The other fal models, WaveSpeedAI and BytePlus 3D are unpriced, and Atlas
Cloud's list price is an estimate: `--max-cost` refuses those with
`BUDGET_UNPROVEN` (exit 2) before anything is sent. Atlas Cloud passes it with `--cost-policy estimate`, and only for a model its 3D price list
prices (`multix models --task 3d --live` shows which); an unlisted model is still
refused.

Run the provider command directly for anything outside this table (for
example `fal run` with arbitrary inputs).
