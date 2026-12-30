---
title: Prompt library
description: Turn images, video, audio and links into prompts that re-create their style, and keep them in a searchable local library.
---

`multix prompt` analyzes a file or a link with Gemini and writes a **recipe**:
what makes the style, a model-neutral prompt, prompts for particular models,
`{variables}` to swap, and facets for search. It describes how to re-create a
similar style; it is not a caption.

```bash
multix prompt extract photo.jpg --save                  # image, video or audio file
multix prompt extract https://youtu.be/dQw4w9WgXcQ      # YouTube is read by Gemini itself
multix prompt extract https://x.com/user/status/123     # social or web page, needs ANYMD_API_KEY
multix prompt extract clip.mp4 --target gemini-omni-1.2-flash --output recipe.json
multix prompt save recipe.json --tag launch
multix prompt search neon portrait --modality image
multix prompt render prm_1a2b3c4d --var subject="a red bicycle"
```

## Extract

`multix prompt extract <source>` needs `GEMINI_API_KEY` and prints the recipe as
JSON on stdout (with `--json`, the recipe is `data` of the result envelope).

| Source | What happens |
| --- | --- |
| Image, video or audio file | Sent inline, or through the Files API above 20 MB |
| YouTube link | Passed to Gemini as a file URI |
| Direct `https` media link | Downloaded with a size cap (image 20 MB, audio 50 MB, video 100 MB) |
| Social or web page | Read through [AnyMD](https://anymd.cc) with `ANYMD_API_KEY`, then its main media |

| Option | Meaning |
| --- | --- |
| `--model <id>` | Default `gemini-3.8-flash`; `gemini-3.5-flash-lite` is cheaper |
| `--target <model>` | Also write a prompt for this model (repeatable; an id from `multix models`). Without it, one is chosen for the kind of media |
| `--language <code>` | Language of the descriptions (default `en`) |
| `--save`, `--dir <dir>` | Save into the library (default `./prompts`) |
| `--output <path>` | Also write the recipe JSON to a file |
| `--estimate`, `--max-cost`, `--dry-run` | Price or preview the run without sending it |

`--estimate` shows a typical cost and a ceiling: the length of video or audio is
not known beforehand, so the ceiling is the model's whole input limit. AnyMD
credits are not part of it.

Pages, posts and media are untrusted. Their text is sent to the model as data,
the request has no tools, and an extracted prompt is never run for you. The
extraction is told to leave out real people's identity, logos and copyrighted
characters; check the result before you use it.

## Library

Each entry is `<id>.json` plus a readable `<id>.md` in the library directory.
The original media is not copied, only its link and hash.

| Command | What it does |
| --- | --- |
| `prompt list` | List, newest first |
| `prompt search <words...>` | Entries holding all the words |
| `prompt show <id>` | One entry (a unique id prefix is enough) |
| `prompt save <file>` | Save a recipe JSON; or `--title` and `--prompt` for one written by hand |
| `prompt edit <id>` | Change title, prompt, tags or facets, or replace with `--from <file>` |
| `prompt rm <id>` | Remove it |
| `prompt render <id>` | Fill `{variables}` with `--var name=value`; `--target` picks a model's prompt |

`list` and `search` filter with `--kind`, `--modality`, `--style`, `--use-case`,
`--technique`, `--mood`, `--model`, `--tag`, `--platform`, `--limit` and
`--offset`.

A multix server also keeps a [prompt library per account](/guides/prompt-library/).

## Server library

With `--remote` (or `--url <origin>`), `list`, `search`, `show`, `save`, `edit`, `rm`, `render` and `extract --save` work on your library on a multix server. It needs `MULTIX_API_KEY` with `library:read` or `library:write`; server entries are addressed by their full id. `multix prompt save --remote --job <job id>` saves what a finished server extraction printed.
