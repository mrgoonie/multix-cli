---
title: Media library
description: Find every file your multix server account generated in one searchable list, open it with a fresh link, and add files from your own machine or from before the library existed. Works with your own R2 or S3-compatible bucket.
---

A multix server ([hosted](/guides/mcp-server/) or
[self-hosted](/guides/self-hosted-server/)) keeps a list of the files its jobs
store in your bucket, so you can find a file days later without the job id or
an old link. The files stay in your own bucket. The library holds only facts
about them: name, type, size, when it was made, and by which command, provider
and model.

It never stores your bucket's keys, a link, or the prompt.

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
  provider and model that made it. Prompts and folder names are not sent.
- Working offline is fine: the command still succeeds, a warning says the files
  are waiting, and the next command that makes files sends them.
  `multix library sync run` sends them at once; add `--dry-run` to only list them.
- `sync on --since 7d` includes files from the last 7 days, and `--project site`
  labels the files.
- A run with `MULTIX_HISTORY=0` is not recorded, so its files are not sent.

## Find and open files

**In the Dashboard**, open **Media library**: search by name, filter by type, and
select a file to open it. You can also add a file of up to 15 MB there.

**From your terminal**, with an API key in `MULTIX_API_KEY`:

```bash
multix library list --kind image --search logo
multix library download med_…            # save the file here
multix library download med_… --link     # or print a link to share
```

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
| `q` | Words in the file name; case and accents do not matter. |
| `kind` | `image`, `video`, `audio`, `document`, `model` (3D) or `other`. |
| `source` | `generated` (made by a job on the server), `synced` or `uploaded`. |
| `provider`, `project`, `job_id` | Exact match. |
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

`status` tells whether a file can be opened:

| `status` | Meaning |
|---|---|
| `ready` | It was in the bucket when last seen. |
| `disconnected` | It is in another bucket than the one connected now. Connect that bucket again to open it; nothing is lost. |
| `missing` | The bucket no longer has it, for example after a cleanup rule removed it. |

`public: true` means your bucket also has a public address
(`public_base_url`). The library's own access check does not protect files that
the bucket shows to everyone.

## Access

An API key needs the `library:read` [scope](/guides/rest-api/#scopes) to list
and open files and `library:write` to upload files or start a scan. Neither is ticked by
default, and keys created earlier do not have them: create a new key. Each
account sees only its own files.

## Turn it off

If you run the server, set `MULTIX_LIBRARY_ENABLED=false` and restart (or
redeploy) to turn the library off. Jobs, storage and everything else work as
before, no file in any bucket is touched, and the list is kept. Turn it on again
and run the scan above to add the files of jobs that ran in between.
