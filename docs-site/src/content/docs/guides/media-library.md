---
title: Media library
description: Find every file your multix server account generated in one searchable list, open it with a fresh link, and add files made before the library existed. Works with your own R2 or S3-compatible bucket.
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

## Find and open files

```bash
curl "https://mcp.multix.zuey.me/api/v1/library/assets?kind=image&q=logo" \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

| Parameter | Effect |
|---|---|
| `q` | Words in the file name; case and accents do not matter. |
| `kind` | `image`, `video`, `audio`, `document`, `model` (3D) or `other`. |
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
and open files and `library:write` to start a scan. Neither is ticked by
default, and keys created earlier do not have them: create a new key. Each
account sees only its own files.

## Turn it off

If you run the server, set `MULTIX_LIBRARY_ENABLED=false` and restart (or
redeploy) to turn the library off. Jobs, storage and everything else work as
before, no file in any bucket is touched, and the list is kept. Turn it on again
and run the scan above to add the files of jobs that ran in between.
