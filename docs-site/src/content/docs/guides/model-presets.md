---
title: Model presets
description: Save named sets of preferred models per task, such as image, video or speech, and let multix pick them when a command is run without --model, on the CLI, over MCP and through the REST API.
---

A model preset is a named set of preferred models per task (`image`, `video`,
`speech`, …). When you run a command that takes `--model` and you do not give
one, multix takes the model from the active preset. You can keep several
presets, for example `fast` for drafts and `quality` for final renders, and
mark one as the default.

Presets live in two separate places:

- **CLI:** in a local file, `~/.multix/presets.json` (see
  [Files and environment](#files-and-environment)).
- **MCP server and REST API:** stored per account on the server, read and
  changed with the `multix_presets` tool or `/api/v1/model-presets`. Server
  presets and CLI presets are not synced.

## Which model a run uses

1. A model you give explicitly: `--model` on the CLI, `options.model` in
   `multix_run` or `POST /api/v1/jobs`. It always wins.
2. The active preset's model for the command (see [Selection](#selection)).
3. The command's environment default, such as `FAL_IMAGE_MODEL` or
   `OPENAI_TTS_MODEL` (see [Environment variables](/reference/environment/#model-and-endpoint-overrides)).
4. The command's built-in default.

A preset only fills in `--model` when it has a matching model:

- **Provider commands** (`fal image`, `gemini generate`, `openai generate-speech`, …) use
  the first model, for the task the run performs, whose provider is the
  command's group. For example `gemini generate` (task `image`) takes the first
  `gemini:` model in the preset's `image` list and skips `fal:` entries.
- A command that serves several tasks takes the task from its inputs: a source
  image (`--image`, `--image-url`, `--first-frame`, …) makes `fal video` an
  `image-to-video` run and `toapis image` an `image-edit` run (`toapis video`
  counts only `--first-frame`: its `--image` is a reference image), a source
  image or video with `--audio` makes `sume video` a `lipsync` run; without one they
  are `video` and `image` runs. A run whose task cannot be told (`atlas audio`
  without `--audio`: speech or music?) gets no preset model.
- **`multix generate <task>`** uses the first model for that task, or the
  first one for `--provider` when you give it, and passes it as
  `--model provider:model`. `generate video --image …` looks in
  `image-to-video`, and `generate image --image …` in `image-edit`. Only
  `generate` itself takes a preset: the provider command it runs does not pick
  one of its own.
- **`multix speech generate`** uses the first `speech` model (of `--provider`
  when given) and also sets `--provider` from it when you gave none.
- Commands that run any model, such as `fal run` and `atlas run`, are never
  changed by a preset.

On a server, `multix_run` and `POST /api/v1/jobs` apply presets to provider
commands and `speech generate` (a server does not run `multix generate`; run
the provider command it would route to).

When the preset has no model for the command, the command runs as if there were
no preset. A preset's model is checked like one you typed: on a server it still
passes the server's model limits, the spend guard and the cost pre-flight.

## Selection

| Where | Default | Pick another preset | Use no preset |
|---|---|---|---|
| CLI | the default preset in the presets file | `MULTIX_PRESET=<name> multix …` | `MULTIX_PRESET=none multix …` |
| MCP `multix_run` | the account's default preset | `"preset": "<name>"` | `"preset": "none"` |
| REST `POST /api/v1/jobs` | the account's default preset | `"preset": "<name>"` | `"preset": "none"` |

A preset name that does not exist is an error, never a silent fallback to
another model.

[Skill workflows](/guides/mcp-server/#skill-workflows) (`multix_workflow`) do
not use presets: an authorized workflow revision runs exactly its steps.

## CLI

```bash
# Create a preset (or change one) and make it the default.
# Repeat a task to add fallbacks for other providers.
multix presets set fast \
  --model image=fal:fal-ai/flux/schnell \
  --model image=gemini:gemini-3-pro-image \
  --model speech=openai:gpt-4o-mini-tts \
  --description "cheap drafts" --default

multix presets list                     # every preset, the default marked
multix presets show fast                # one preset's models per task
multix presets set fast --clear speech  # remove one task's models
multix presets default quality          # change the default
multix presets default --none           # no default preset
multix presets delete fast              # alias: rm

# Which model a command would get, without running it
multix presets resolve gemini generate
multix presets resolve generate --task image
multix presets resolve speech generate --preset quality
```

`presets set` replaces the models of each task you name with `--model` and
keeps the other tasks. Every subcommand accepts `--json`.

When a preset supplies the model, multix prints
`Model <provider>:<model> from preset "<name>" (<task>)` on stderr, and the
`--json` [result envelope](/reference/for-ai-agents/) gets a `preset` field:

```json
{ "preset": { "name": "fast", "task": "image", "model": "fal:fal-ai/flux/schnell" } }
```

The chosen model is also recorded in the run history, so
`multix rerun <id>` repeats the run with the same model even after the preset
changes.

### Files and environment

| Variable | Purpose |
|---|---|
| `MULTIX_PRESET` | Preset to use for this command instead of the default, or `none`. |
| `MULTIX_PRESETS_FILE` | Presets file to use instead of `~/.multix/presets.json`. |

A project `.env` may set `MULTIX_PRESET` (it only picks one of your own
presets) but not `MULTIX_PRESETS_FILE`; set that in the shell or `~/.multix/.env`.
With `MULTIX_DISABLE_HOME_ENV` and no `MULTIX_PRESETS_FILE`, presets are off.

## MCP

The `multix_presets` tool manages the account's presets on the server:

| `action` | Arguments |
|---|---|
| `list` | none |
| `get` | `name` |
| `save` | `name`, `models` (replaces the preset's whole task map when given), `description`, `default` (`true` makes it the default, `false` stops it being the default) |
| `delete` | `name` |
| `set_default` | `default_name`: a preset name, or `null` for no default |

```json
{
  "action": "save",
  "name": "fast",
  "models": { "image": ["fal:fal-ai/flux/schnell"], "speech": "openai:gpt-4o-mini-tts" },
  "default": true
}
```

`multix_run` then uses the preset when `options.model` is not given; pass
`"preset": "quality"` or `"preset": "none"` to choose. The result has the same
`preset` field as the CLI envelope when a preset supplied the model.

## REST API

The routes need an API key with the `jobs` [scope](/guides/rest-api/#scopes)
and use the same store as `multix_presets`.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/model-presets` | All presets and the default (`default` is absent when there is none). |
| `PATCH` | `/api/v1/model-presets` | Set or clear the default: `{ "default": "<name>" }` or `{ "default": null }`. |
| `GET` | `/api/v1/model-presets/{name}` | One preset. |
| `PUT` | `/api/v1/model-presets/{name}` | Create (`201`) or replace (`200`): `{ "models", "description"?, "default"? }`. A description left out is removed; `default` left out keeps the preset's default status. |
| `DELETE` | `/api/v1/model-presets/{name}` | Delete it; if it was the default, no preset is the default. |

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/model-presets/fast \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "models": { "image": ["fal:fal-ai/flux/schnell"] }, "default": true }'

curl -s -X POST https://multix.zuey.me/api/v1/jobs \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "command": "fal image", "args": ["a red fox"], "preset": "fast" }'
```

## Rules and limits

- **Names:** 1–64 characters: lower-case letters, digits, `_` and `-`,
  starting with a letter or digit. `none` is reserved.
- **Models:** `<provider>:<model>`, where the provider is the command group
  (`fal`, `gemini`, `openai`, `atlas`, …). The model id may contain more
  colons; no spaces, at most 256 characters.
- **Tasks:** `image`, `image-edit`, `video`, `image-to-video`, `video-edit`,
  `speech`, `transcription`, `music`, `sfx`, `voice`, `3d`, `analysis`,
  `document`, `avatar-video`, `lipsync`, `upscale`.
- At most **50** presets, **8** models per task and a 200-character
  description.
- A preset names models only, never keys.
