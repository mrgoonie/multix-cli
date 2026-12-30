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

AnyMD charges its own credits for the pages it reads: 1 for a web page or an X
post, 3 for a document such as a PDF, 5 for an image page without a media file
extension, and 10 for a Facebook, Instagram, Threads or LinkedIn post. YouTube
links and direct media links do not use AnyMD. One read spends at most 10.

Pages, posts and media are untrusted. Their text is sent to the model as data,
the request has no tools, and an extracted prompt is never run for you. The
extraction is told to leave out real people's identity, logos and copyrighted
characters; check the result before you use it.

## Verify

`multix prompt verify <id|recipe.json>` checks an image recipe by trying it: it
renders the prompt, generates an image with a Gemini image model, then asks a
Gemini vision model to score how close the style came. It needs `GEMINI_API_KEY`
and makes two billable requests.

```bash
multix prompt verify prm_1a2b3c4d --reference photo.jpg
multix prompt verify recipe.json --var subject="a red bicycle" --json
```

The original media of a recipe is not stored, so without `--reference` the image
is compared with the recipe's own style fields. The report holds an overall
score (0-100), a score per style aspect (composition, lighting, palette, medium,
camera, mood), the differences and a suggested prompt. The suggestion is only
printed: it is not saved or run. The generated image is saved in the output
directory.

| Option | Meaning |
| --- | --- |
| `--reference <source>` | Image file (up to 10 MB) or direct `https` image link |
| `--var <name=value>` | Value of a variable (repeatable) |
| `--model <id>` | Gemini image model |
| `--judge-model <id>` | Model that compares; default `gemini-3.8-flash` |
| `--aspect-ratio <ratio>` | Of the generated image (default `1:1`) |
| `--dir`, `--remote`, `--url` | Where the entry is read from |
| `--estimate`, `--max-cost`, `--dry-run` | Price or preview the run without sending it |

Only image recipes are checked; video, audio and other recipes are refused.
`--estimate` covers both requests. The image price is an estimate and not a cap,
so `--max-cost` needs `--cost-policy estimate`. Hosted runs take the recipe file
as `inputs.recipe` and, optionally, `inputs.reference`.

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
