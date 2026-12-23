---
title: Media library
description: Browse, search and sort every file your multix server account generated, open it with a fresh link, use it in new commands by name, see how it was made and make it again, and add files from your own machine or from before the library existed. Works with your own R2 or S3-compatible bucket.
---

A multix server ([hosted](/guides/mcp-server/) or
[self-hosted](/guides/self-hosted-server/)) keeps a list of the files its jobs
store in your bucket, so you can find a file days later without the job id or
an old link. The files stay in your own bucket. The library holds only facts
about them: name, type, size, when it was made, and by which command, provider
and model.

It also keeps what each job was asked for, with its prompt and settings, so you can see
[how a file was made](#how-a-file-was-made) and make it again. Your keys and signed
links are never part of that.

## What gets added

Set up [output storage](/guides/rest-api/#output-storage) once. After that,
each job's files appear by themselves, usually within seconds of the job
ending:

- You do not have to wait for the job or ask for its result.
- When a job fails, is canceled or crashes, the files that reached the bucket
  are still added.
- A file that did not reach the bucket is not listed as if it did. `GET
  /library` names it under `skipped_files`, with the reason: `too_large` (over
  500 MB), `failed`, `not_sent` (the job was stopped first) or `missing`.

If the bucket or your storage settings cannot be read, the library tries again for about 30 days.

A field the server does not know, such as the length of an image or the
checksum of a file made before the library existed, is `null`.

## Add older files

Files from jobs that ran before the library existed can be added with one scan.
It reads only the folders multix made for your account and never changes or
deletes anything in the bucket. Look first, then add:

```bash
curl -X POST https://mcp.multix.zuey.me/api/v1/library/backfill \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "dry_run": true }'
curl https://mcp.multix.zuey.me/api/v1/library/backfill \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Send `{}` instead to add the files. The scan runs on the server; the `GET` route
shows how many it has `scanned`, `added`, already had (`existing`), left alone
because they are not job files (`excluded`), and found changed since they were
added (`conflicts`). After an interruption it continues where it stopped, and
running it again adds nothing twice.

If you changed the storage folder (`prefix`) in the past, name the old ones:
`{ "directories": ["old-folder"] }`, at most 5.

## Upload files from your machine

Create an API key with the `library:write` scope and set it as `MULTIX_API_KEY`.
Then name the files:

```bash
multix library upload logo.png intro.mp4
multix library upload logo.png --dry-run   # only check the files
```

Each file goes straight from your machine to your bucket, up to 500 MB. If the
transfer breaks off, it is tried again; running the same command later continues
it. A file the library already has is not sent twice.

`MULTIX_REMOTE_URL` or `--url` chooses another server.

## Keep local results in the library

Files made by multix commands on your own machine stay there. To also get them
in your library, turn sync on:

```bash
multix library sync on       # from now on, each command's files are sent when it ends
multix library sync status   # what was sent and what is waiting
multix library sync off      # stop; files already sent stay in the library
```

Sync is off until you do this, and while it is off nothing is sent. It applies to
this machine and to the account of the key in `MULTIX_API_KEY`.

- Only files multix itself made are sent, taken from its
  [run history](/reference/for-ai-agents/#run-history). It never searches
  your folders, and it skips a file that you changed, replaced or deleted since.
  It tells by the checksum in the run history. Files over 64 MB made by an older
  multix version have none (`no_checksum`) and are skipped too: send those with
  `multix library upload`.
- The server learns the file's name, size, checksum and type, and the command,
  provider and model that made it, with the run's id and the library files it used.
  Prompts and folder names are not sent.
- Working offline is fine: the command still succeeds, a warning says the files
  are waiting, and the next command that makes files sends them.
  `multix library sync run` sends them at once; add `--dry-run` to only list them.
- `sync on --since 7d` includes files from the last 7 days, and `--project site`
  labels the files.
- A run with `MULTIX_HISTORY=0` is not recorded, so its files are not sent.

## Find and open files

**In the Dashboard**, open **Media library**. Show your files as a grid, a list, a
wall of pictures or by day, search and filter them, and select a file to see its
details. You can also add a file of up to 15 MB there.
Pictures up to 15 MB and videos show a preview in the list; other files show
their type. [View files full screen](#view-files-full-screen) covers the rest.

With a keyboard: arrow keys move, Enter opens the details, Space selects, Shift
with an arrow selects several, `V` views the file full screen, `F` marks a
favorite, `0` to `5` rate, and Esc closes the details or clears the selection.

**From your terminal**, with an API key in `MULTIX_API_KEY`:

```bash
multix library list --kind image --search logo
multix library download med_…            # save the file here
multix library download med_… --link     # or print a link to share
```

An option without a value is refused before anything is sent, for example when a
shell variable in `--title "$TITLE"` or `--url $SERVER` is empty.

**From an AI assistant** connected to the
[MCP server](/guides/mcp-server/), just ask, for example "find the logo I made
last week". It uses the `multix_library` tool, and `multix_library_manage` to add
files when you ask it to.

**Over REST:**

```bash
curl "https://mcp.multix.zuey.me/api/v1/library/assets?kind=image&q=logo" \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

All four show the same files with the same ids. The filters:

| Parameter | Effect |
|---|---|
| `q` | Words in the name, tags, model, command or project; case and accents do not matter. |
| `kind` | `image`, `video`, `audio`, `document`, `model` (3D) or `other`. |
| `source` | `generated` (made by a job on the server), `synced` or `uploaded`. |
| `provider`, `model`, `job_id` | Exact match. |
| `project` | Files of this project: its id or name, or `none` for files in no project. |
| `favorite` | `true` or `false`. |
| `min_rating` | This rating or higher, 1 to 5. |
| `color` | `red`, `orange`, `yellow`, `green`, `blue`, `purple` or `gray`. |
| `review` | `needs_review`, `approved`, `rejected`, or `none` for files without a review. |
| `tags` | Files that have all of these tags, separated by commas. |
| `folder_id` | Files directly in this folder, or `none` for files in no folder. |
| `collection_id` | Files of this [collection](#collections). |
| `cost` | `known` or `unknown`: whether the cost of the run that made the file is known. |
| `min_cost_usd`, `max_cost_usd` | Known cost of that run, in US dollars. Files with an unknown cost never match. |
| `used` | `known`: opened, downloaded or used in a run through multix. `unknown`: no use on record. |
| `from`, `to` | Created between these dates (UTC). `to` includes that whole day. |
| `limit`, `cursor` | Up to 100 files per page (50 by default), newest first. Pass `next_cursor` to get the next page. |

Every file has an `id` that never changes and a `ref` such as
`multix://media/med_…`. Both keep working when links expire. To open the file,
ask for a fresh link:

```bash
curl https://mcp.multix.zuey.me/api/v1/library/assets/med_…/download \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

The link works for one hour, or for `expires_seconds` (60 to 604800), and never
longer than your [link lifetime](/guides/mcp-server/#link-lifetime-and-retention).
Anyone who has the link can open the file until then, so treat it like a
password.

Two facts can be unknown, and multix never guesses them:

- **Cost** is what the whole run cost when it ended, so files of one run show the
  same amount. When the price is not known the file says unknown, never $0.
- **Last opened** is set when a file is opened, downloaded or used in a run through multix. A file
  without it may still be in use somewhere, for example through an older link.

`status` tells whether a file can be opened:

| `status` | Meaning |
|---|---|
| `ready` | It was in the bucket when last seen. |
| `disconnected` | It is in another bucket than the one connected now. Connect that bucket again to open it; nothing is lost. |
| `missing` | The bucket no longer has it, for example after a cleanup rule removed it. |

`public: true` means your bucket also has a public address
(`public_base_url`). The library's own access check does not protect files that
the bucket shows to everyone.

## View files full screen

In the Dashboard, open a file and choose **View full screen**, or press `V` on
it. You do not have to download it first.

| File | What you can do |
|---|---|
| Pictures: PNG, JPEG, WebP, GIF, AVIF up to 60 MB | Zoom and move. To compare two, select them and choose **Compare**: they zoom and move together. |
| Video: MP4, WebM, MOV | Play, jump to any moment, go one frame at a time, loop. In the list, a video plays without sound while the pointer is on it. |
| Audio: MP3, WAV, OGG, M4A, FLAC | Play, jump to any moment and loop, on a drawing of the sound. |
| 3D: GLB and glTF up to 100 MB | Turn, zoom, play the animation. |
| PDF up to 60 MB | Read, zoom, select text. |
| Markdown, SRT, WebVTT, plain text, CSV, JSON | Read. Files over 1 MB show the first 1 MB. |

Every viewer works with a mouse, by touch and with a keyboard; the screen lists
its keys. If your system asks for less motion, videos do not play on their own.

When a file cannot be shown, the viewer says why and offers the download:

- **SVG, HTML and XML** can only be downloaded, because they can run code.
- FBX, OBJ, USDZ, and glTF files with Draco or KTX2 compression have no viewer. A
  glTF file that keeps its textures or geometry in separate files is shown
  without those textures, or not at all when the geometry is missing.
- A PDF that needs a password must be downloaded.
- Whether a video or sound plays depends on the formats your browser knows.

Files stay private: each part of a file is sent only after your sign-in is
checked. PDF, 3D and text files open in an isolated part of the page that cannot
read your account or contact other sites, so links and remote pictures in them do
not load. Viewing does not change **Last opened**; downloading does.

## Sort your files

You can rename a file, mark it as a favorite, rate it from 1 to 5, give it a
color, a review state and up to 30 tags, and put it in a folder. The file in
your bucket is never renamed, moved or changed, so links and refs keep working.

**In the Dashboard**, open a file to change its details, or select several files
and change them together, up to 100 at once. If some of them cannot be changed,
the others still are; the ones that failed stay selected and say why.

**From your terminal**, with a key that has the `library:write` scope:

```bash
multix library folders create "Spring campaign"
multix library edit med_… med_… --folder fld_… --add-tags logo,blue --rating 5
multix library edit med_… --name "Final logo" --review approved
multix library list --folder fld_… --review approved
multix library tags
```

**From an AI assistant**, ask for it, for example "tag the three logos from
today as final". It uses the `multix_library_organize` tool.

**Over REST:**

```bash
curl -X POST https://mcp.multix.zuey.me/api/v1/library/assets/edit \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["med_…"], "changes": { "favorite": true, "add_tags": ["logo"] } }'
```

The answer has one result for each file, so check `failed`. A renamed file keeps
its extension, and `original_name` still shows the name it had. Folders can be
inside other folders, up to 500 in total, and you can move a folder into another
one (`multix library folders move fld_… --in fld_…`), but not into itself or a
folder inside it. Deleting a folder never deletes files: what was in it moves one
level up. Links and refs to the files keep working through all of this.

## Projects

A file is in one project or in none. A job or an upload with a project label
(`project`) puts its files in the project of that name and creates it if needed, so
you rarely make one by hand:

```bash
multix library projects
multix library projects create "Spring launch"
multix library edit med_… --project prj_…
multix library list --project "Spring launch"
```

After you rename a project, files that arrive with the old label still join it.
Removing a project keeps its files. An account can have 500 projects.

## Collections

A collection gathers files from any folder or project. One file can be in many
collections and is still stored only once.

```bash
multix library collections create "Press kit"
multix library edit med_… med_… --add-to col_…
multix library list --collection col_…
```

A **smart collection** keeps filters instead of a list: every file that matches,
including one made tomorrow, is in it by itself.

```bash
multix library collections create "Approved heroes" --smart \
  --kind image --review approved --tags hero
```

In the Dashboard, filter your files and choose **Keep these filters as a
collection**. You can change the filters later; `multix library collections show`
lists the earlier ones. Files cannot be added to a smart collection by hand, and a
smart collection cannot filter by another collection. Removing a collection keeps
its files. An account can have 500 collections.

AI assistants do the same with `multix_library_organize`, and REST has
`/library/projects` and `/library/collections`
([all routes](/guides/rest-api/)).

## Use your files in commands

Anywhere a command takes a media file, you can name a file of your library instead
of finding a link for it:

| Reference | Names |
|---|---|
| `multix://media/med_…` | This file, in its current version. |
| `multix://media/med_…@2` | Exactly version 2 of it. |
| `@spring-launch/logo` | The file with the alias `logo` in the project "Spring launch". Add `@2` for a version. |

**In the Dashboard**, open a file and choose **Use this file**. multix shows what
you can make with it, then a form with the file filled in. Add more files by
choosing them, by dragging them from your library, or by dropping files from your
computer. **Show the price** estimates the cost before you choose **Run**.
Workflows you have authorized that take a file are offered too.

**From your terminal**, the command runs on your machine and downloads the file
first:

```bash
multix gemini image-to-image --prompt "Put the logo on a paper cup" --ref @spring-launch/logo
multix media optimize --input multix://media/med_… --output small.mp4
multix library actions med_…              # which commands take this file
multix library resolve @spring-launch/logo # which file and version it names now
```

A real file or folder on your machine with the same path wins over a reference
that starts with `@`.

**Over REST and from an AI assistant**, put the reference in `inputs` of
`POST /jobs` or `multix_run`, or in an option that takes a media URL:

```bash
curl -X POST https://mcp.multix.zuey.me/api/v1/jobs \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "command": "gemini analyze",
        "options": { "prompt": "Describe this logo" },
        "inputs": { "files": "@spring-launch/logo" } }'
```

`url` inputs of [skill workflows](/guides/mcp-server/#skill-workflows) take
references as well. `media_inputs` in the answer lists each file used and its
`pinned_ref`, which always names that version.

**References are read only in these inputs.** The same text in a prompt stays
text. Each command says which kinds of file it takes, and a reference to another
kind is refused before anything is spent.

**The version is fixed when you submit.** If you rename the alias or give it to
another file while a run waits, the run still uses the file you named. Just before
it starts, multix checks again that the file is there and is yours, then makes a
short-lived link that it never shows or stores.

### Give a file an alias

```bash
multix library edit med_… --project prj_… --alias logo
multix library edit med_… --alias none     # remove it
```

An alias belongs to one file in a project, so the file must be in a project.
Aliases are lower case; spaces and other signs become `-`, so `Hero Shot` is
`hero-shot`. Project names in a reference are written the same way. A file moved to
another project keeps its alias; the move is refused when the alias is taken there.

A reference that cannot be used stops the run before it costs anything:

| Error | Meaning |
|---|---|
| `not_found` | Your library has no such file, version, project or alias. |
| `ambiguous_reference` | Two of your projects are written alike. Rename one, or use its id: `@prj_…/logo`. |
| `incompatible_media` | The input takes another kind of file. |
| `input_too_large` | The file is larger than the 200 MB a job takes for each file. |
| `file_missing`, `storage_disconnected` | The file is no longer in the bucket, or is in a bucket that is not connected now. |
| `insufficient_scope` | The API key has no `library:read` scope. |
| `alias_taken`, `alias_needs_project` | When setting an alias: another file of the project has it, or the file is in no project. |

## How a file was made

Open a file in the Dashboard and choose **How it was made**. The page shows its
versions, the runs that led to it with their prompt, settings, model, cost and the
files they used, and the runs that used it since.

```bash
multix library lineage med_…       # the runs before and after a file
multix library provenance med_…    # the prompt, settings, inputs and cost of its run
multix library uses med_…          # every run that read it
multix library versions med_…      # its versions, newest first
multix library compare med_…@1 med_…@2
```

Every input is kept with its order and its exact version, so the record stays true
when a file later gets a new version. `lineage` follows 5 runs in each direction;
`--depth` takes 1 to 10, and `truncated` says when there are more.

Values that hold one of your saved keys or a signed link are not kept, and very long
texts are cut. `redacted` names them. Files made before this record existed, and
files sent by [sync](#keep-local-results-in-the-library), show
`parameters_known: false`: multix says what is unknown instead of guessing it.
An unknown cost is `null`, not 0.

### Make a file again

**Make it again** opens a form with the first run's settings. Change what you like,
look at the price, and run it. The result becomes a new version of the same file;
earlier versions stay, and **Use this version** makes any of them the current one.
In a run with several results, only the one in the same place with the same file type
becomes the new version. The others are new files.

```bash
multix library rerun med_… --preview                 # what would run, its price, what is missing
multix library rerun med_… --set seed=8 --max-cost 0.10
multix library edit med_… --file-version 1           # version 1 is the current one again
```

A rerun is a new run: it costs what the run costs and passes the same price checks
and [budgets](/guides/usage-and-budgets/#budgets). It uses the versions of the input
files that the first run used, not newer ones.

Nothing is filled in for you. The preview lists what stands in the way, and nothing
starts until you settle it:

| Problem | What to do |
|---|---|
| `origin_unknown` | The file was uploaded, so there is no run to repeat. |
| `parameters_unknown` | Give the options yourself. |
| `parameter_redacted` | Give this value again. |
| `input_unavailable` | Choose another file with `--input <name>=<file>`. |
| `model_retired`, `model_unknown` | Name the model to use: `--set model=…`. |
| `key_missing` | Save a key for the provider. |
| `budget_required` | Set `--max-cost`. |
| `command_unavailable`, `request_refused` | The server cannot run this request any more; the message says why. |

`setting_kept`, `setting_added`, `settings_unknown` and `model_deprecated` do not stop
the run. They say what differs from the first run, such as a default that changed
since. `settings_unknown` appears for files from before runs were recorded: only the
options and inputs you give are sent, and you always name the model yourself.

### Reuse a result instead of paying again

Every run makes something new, even when you ask for the same thing twice. To get the
earlier result instead, ask for it: tick the box in the Dashboard form, pass
`--reuse` to `library rerun`, or send `"reuse": true` with a job over REST or MCP.

A stored result is handed out only when the command, provider, model, all settings
and the content of the input files are the same, and its files are still in your
bucket. Nothing is sent to the provider then. The answer has `reuse.hit: true`, the
`job_id` of the original run and `new_cost_usd: 0`; your usage counts the original
cost once.

Otherwise the job runs and costs as usual, and `reuse.reason` says why:

| Reason | Meaning |
|---|---|
| `no_match` | You have no finished run with exactly this request. |
| `output_missing`, `storage_disconnected` | The result, or your bucket, cannot be read now. |
| `input_hash_unknown` | An input is a web link or a file without a checksum, or a web address stands in an argument, a prompt or the JSON of `--input`, so the content behind it cannot be compared. |
| `model_not_fixed` | The command picks a model itself. Name one. |
| `not_reusable` | Results of this command are not reused, such as those of `media` commands. |

Results are never shared between accounts. To retry a request safely after a lost
connection, use an [idempotency key](/guides/rest-api/#run-a-job-and-poll-it) instead: it finds the job
that request started, running or finished, and does not look at other runs.

## Share files with a public link

Your files are private. To show some of them to a person without an account, make a
public link: whoever has it can see and download those files, and nothing else.

**In the Dashboard**, open a file or a collection and choose **Share with a link**.
Copy the link right away: it is shown once and only a hash of it is stored.
**Public links** lists what you share and turns links off.

```bash
multix library shares create med_… --expires 7d
multix library shares create --collection col_… --expires never --password-file ./password.txt
multix library shares                      # what is shared; never the links themselves
multix library shares revoke shr_…
```

`--password-file -` reads the password from standard input. In the terminal and the
Dashboard a link ends after 7 days unless you choose otherwise. Over REST and MCP it
has no end unless you send `expires_in_seconds` (60 seconds to 1 year).

- **Visitors see** the files with their names, types, sizes and lengths, under the
  title you gave. They never see prompts, settings, costs, tags, projects or ids, nor
  any address of your bucket: the server checks the link and sends the file itself,
  every time. Pictures, video and audio open on the page; other files are downloaded.
- **A link shows what you shared**: that version of the file, or the files the
  collection had. `--follow` makes it show later changes too: the file's current
  version, or files you add to the collection afterwards. A smart collection then
  shares new files by itself.
- **A password** has 8 to 128 characters. After 10 wrong ones the link takes none for
  15 minutes. A browser that got it right stays in for 12 hours.
- **An expired or revoked link** stops at once, also for people who had it open, and
  answers like one that never existed. Nothing of it stays in a cache. It cannot be
  turned on again; make a new one. Removing a collection ends its links. Ended links
  stay in the list for 30 days.

What a link cannot do:

- It cannot take back what somebody already downloaded.
- If your bucket has a public address (`public_base_url`), whoever knows the address
  of a file there opens it without the link, its password or its end date. multix
  says so before you share and in the list (`originals_public: true`). Remove the
  public address, or use a bucket without one, for files that must stay protected.
- The link is the key: anyone it is forwarded to can use it. It is also in the
  browser history and in the access logs of a proxy in front of a self-hosted server.
- There are no accounts or roles for visitors, and a link cannot be changed. Revoke
  it and make another.

An account can have 500 working links, and a link that keeps the files of a
collection can have 5,000. An API key needs the `library:share` scope to make or
revoke links; `library:write` does not include it. An AI assistant uses
`multix_library_share`, and only after you tick **Also let it make public links to my library files** when
you connect it. For one connected before, disconnect it in the Dashboard and connect
it again.

## Access

An API key needs the `library:read` [scope](/guides/rest-api/#scopes) to list
and open files, `library:write` to upload,
label and sort files or start a scan, and `library:share` to make
[public links](#share-files-with-a-public-link). Using library files in a run needs `jobs`
and `library:read`. Making a file again needs all three. None is ticked by
default, and keys created earlier do not have them: create a new key. Each
account sees only its own files.

## Turn it off

If you run the server, set `MULTIX_LIBRARY_ENABLED=false` and restart (or
redeploy) to turn the library off. Jobs, storage and everything else work as
before, no file in any bucket is touched, and the list is kept. Turn it on again
and run the scan above to add the files of jobs that ran in between.
