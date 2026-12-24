---
title: BytePlus commands
description: Use BytePlus ModelArk for Seedream images, Seedance video, reference video, and 3D assets.
---

BytePlus commands require `BYTEPLUS_API_KEY` (or its `ARK_API_KEY` fallback).

## Seedream images

```bash
multix byteplus generate \
  --prompt "Studio product photo" --size 2K --aspect-ratio 16:9 \
  --output product.png

multix byteplus i2i \
  --prompt "Make it cyberpunk" --ref ./photo.jpg --output cyberpunk.png
```

Both image commands accept repeated local-path or URL image references where
their `--input-image` or `--ref` options are exposed.

## Seedance video

Text-to-video, image-to-video, and reference-to-video can run to completion or
submit a task with `--async`. Preserve the task ID, then use `status` to poll
or fetch the MP4.

```bash
multix byteplus video --prompt "Ocean waves" --resolution 1080p --duration 8 --async
multix byteplus i2v ./photo.jpg --prompt "Camera pans left" --async

multix byteplus r2v \
  --prompt "Reveal the product in Image 1 with the camera move of Video 1" \
  --ref-image ./hero.jpg \
  --ref-video ./motion.mp4 --async

multix byteplus status <taskId> --wait --download --output reveal.mp4
```

The default model is `dreamina-seedance-2-0-260128`; pass `--model <id>` (or set
`BYTEPLUS_VIDEO_MODEL`) for another one. IDs and limits are those in BytePlus's
[model list](https://docs.byteplus.com/en/docs/ModelArk/1330310) and
[create-task API](https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api),
prices those of its [pricing page](https://docs.byteplus.com/en/docs/ModelArk/model-pricing)
(5 s 16:9 examples without video input), all read on 2026-12-23:

| Model ID | Resolutions | Duration | Reference images / videos / audio | $ per second at 480p / 720p / 1080p / 4K |
|---|---|---|---|---|
| `dreamina-seedance-2-0-260128` (default) | 480p, 720p, 1080p, 4K | 4-15 s | 9 / 3 / 3 | 0.07 / 0.152 / 0.374 / 0.778 |
| `dreamina-seedance-2-0-fast-260128` | 480p, 720p | 4-15 s | 9 / 3 / 3 | 0.056 / 0.12 |
| `dreamina-seedance-2-0-mini-260615` | 480p, 720p | 4-15 s | 9 / 3 / 3 | 0.036 / 0.076 |
| `dreamina-seedance-2-5-260628` | 480p, 720p, 1080p, 4K | 4-30 s | 30 / 10 / 10 | 0.1028 / 0.2312 / 0.5686 / 0.9136 |
| `dreamina-seedance-2-5-flash-261115` | 480p, 720p | 4-30 s | 10 / 5 / 5 | 0.068 / 0.152 |
| `dreamina-seedance-2-6-261215` | 720p, 1080p, 4K | 4-30 s | 30 / 10 / 10 | – / 0.2528 / 0.622 / 1.0108 |
| `dreamina-seedance-2-6-flash-261215` | 480p, 720p, 1080p | 4-30 s | 10 / 5 / 5 | 0.05 / 0.1016 / 0.2042 |

- All of them take text, a first frame, first and last frames, or references,
  and generate audio unless you pass `--no-audio`.
- `--resolution` defaults to 1080p, or 720p on a model without 1080p.
  `--duration` defaults to 8; `-1` lets the model pick the length.
- multix refuses a resolution or duration a listed model does not take before
  it sends anything. Other values of `--model`, such as an endpoint ID, are
  passed through unchecked and have no price.
- Seedance 2.5 and 2.6 always keep the first frame's aspect ratio in
  `image-to-video`, so omit `--aspect-ratio` there. To edit or extend a
  reference video with them, pass `--aspect-ratio adaptive` (and
  `--duration -1` for an edit), or BytePlus fails the task.
- Prices are list prices. BytePlus takes 20% off Seedance 2.6 Flash until
  2027-01-14 (individual users) or 2027-01-31 (enterprise users); `--estimate`
  does not subtract it. A reference video has other token rates and a minimum
  charge, so `reference-to-video` stays `unknown`.

The names older multix versions used (`seedance-2.0`, `seedance-2.0-fast`,
`seedance-2.0-pro`) are not BytePlus model IDs: multix still accepts them,
prints a warning and sends the documented ID instead (`-pro` becomes
`dreamina-seedance-2-0-260128`, as BytePlus has no Seedance 2.0 Pro).

How many references `reference-to-video` accepts depends on the model (see the
table; other IDs get the Seedance 2.0 limits). Say in the
prompt what each one is for: BytePlus numbers them in the order given
(`Image 1`, `Video 1`, `Audio 1`). multix sends the one role BytePlus has for
each kind (`reference_image`, `reference_video`, `reference_audio`); any other
`path:role` label is dropped with a warning. An `https://` URL works as typed;
escape a colon in a file path as `\:`.

By default the settings are appended to the prompt text (`--rs 1080p --dur 8`),
where BytePlus may ignore a value it does not accept. With
`BYTEPLUS_VIDEO_PARAMS_MODE=structured` they are sent as request fields
(`resolution`, `ratio`, `duration`, `seed`, `camera_fixed`), which BytePlus
checks strictly. It documents `camera_fixed` for Seedance 1.0 only.

## 3D

```bash
multix byteplus 3d \
  --input-image ./front.png ./side.png \
  --prompt "Generate a 3D asset" --async
```

`generate-3d` (alias `3d`) accepts one to five local or URL reference images;
the command prints a task ID when submitted asynchronously.
