---
title: Library backups
description: Make encrypted backups of the media library of your multix server account, keep them and your files somewhere else, and restore them on the same or another server, also with another bucket. Files keep their ids, versions and history.
---

Your media files are in your own bucket. What makes them a
[library](/guides/media-library/) is kept by the multix server: names, folders,
projects, versions, tags, and how each file was made. A backup is an encrypted copy of
that. You can restore it on the same server or on another one, with another bucket, and
every file keeps its id.

## Create the recovery key

Backups are encrypted with a recovery key. Create it once:

```bash
multix library backups key --save-to ./multix-recovery-key.txt
```

**In the Dashboard**, open **Library → Backups** and choose **Create recovery key**.

:::caution[Keep the key somewhere else]
Put it in a password manager, not on the server and not next to the backups. It is shown
once. If you lose both the key and the server, nobody can read your backups, and there
is no way around it.
:::

The server keeps the key encrypted, so it can make backups without asking you. A new key
(`--replace`) is used from then on; earlier backups still need the key they were made with.

## Make a backup

```bash
multix library backups create                    # the whole library
multix library backups create --project prj_…    # one project
multix library backups                           # what there is, and how old the newest is
```

A backup is never overwritten: each one gets its own folder in your bucket, under
`backups/` in the folder of your account. Nothing makes backups by itself. Run the
command from cron or CI for a regular one, with an API key that has `library:write`.
Delete old ones with `multix library backups delete <id>`; that never deletes a media file.

| In a backup | Not in a backup |
|---|---|
| Files with their ids, names, all versions, checksums, and where they are stored | **The media files themselves** |
| Folders, projects, collections, descriptions, tags, aliases, ratings and reviews | Provider keys, storage credentials, API keys and sign-ins |
| How files were made: prompts, settings, inputs and costs of the runs | [Public links](/guides/media-library/#share-files-with-a-public-link) and their passwords |
| The trash, cleanup rules, cost alerts and storage prices | Jobs and uploads under way, the settings and jobs of [AI descriptions](/guides/media-library/#let-ai-describe-your-files) and what was prepared for [search by meaning](/guides/media-library/#search-by-meaning) (off after a restore on another server), the usage history, budgets, activities and skills |

A backup of one project holds its files with their folders, collections, runs and rules.
[Smart collections](/guides/media-library/#collections) are only in a backup of the
whole library. A source file that is in another project is named, but not included.

## Keep a copy somewhere else

The backup is in the same bucket as your files, so it does not help when the bucket is
lost. Save both on another machine:

```bash
multix library backups download bkp_… --files --output ./library-backup
```

Run it again to continue after a broken connection, or to repair the copy: it fetches the
encrypted parts again, and only the media files that are missing or damaged.

`--files` also saves the media files, each checked against its checksum. **The media files
are not encrypted**: protect the folder as you protect the files. The command exits with
`1` when a file is no longer in the bucket, and lists it under `media.gone`.

## Restore

First [connect a bucket](/guides/mcp-server/#output-storage) on the server you restore to. Then
check the backup, which changes nothing, and restore it:

```bash
multix library backups restore ./library-backup --recovery-key-file ./multix-recovery-key.txt --preview
multix library backups restore ./library-backup --recovery-key-file ./multix-recovery-key.txt --map connected
```

`restore` takes a folder on your machine or the id of a backup in the bucket. From a
folder it sends the backup to the bucket, and the media files the bucket lacks if you saved
them with `--files`.
Keys of other servers work with their backups; add the key with
`multix library backups key --recovery-key-file <path>` to go on using it here.

### Say where the files are now

A backup remembers the bucket of every file. When that is not the bucket connected now,
multix does not guess:

| `--map` | Use it when |
|---|---|
| `connected` | The files are in the connected bucket under the same names, or are being sent there: by this command, or by a copy you make with a tool such as `rclone`. |
| `keep` | They stay in the old bucket. The library lists them, but opens them only while that bucket is connected. |
| `sb_…=connected` | The backup has files in several buckets. Repeat it for each; `--preview` lists them. |

If you copy a bucket to another one with its folders, the backups go with it. Restore
such a backup by id, and name its folder with `--path`.

### Read the result

```text
bkp_…: restored, everything is there
  The backup was 3 hours old (2026-12-20T08:00:00.000Z); later changes are not in it.
  Records: 412 added, 0 there already, 0 kept as they are here
  Files: 96 verified, 2 with the right size (no checksum to compare), 0 missing, …
  Recovery took 41 s.
```

The age of the backup is what you lost: everything after it. The recovery time runs until
every file was looked up in the bucket.

| State | Meaning |
|---|---|
| `checking` | The records are back. The server is still looking for the files, and goes on by itself. |
| `complete` | Every file is in the bucket. |
| `partial` | Some files are `missing`, `different` (something else has that name; it is not overwritten) or in a bucket that is not connected, or some versions were not restored. The command exits with `1`. |

Files that are not there stay in the library as missing. Send them, then run
`multix library backups restores <rst_…> --check`.

### Run it again

A restore only adds. What the library already has stays as it is, also when the backup
says otherwise, so you can repeat a restore, or restore into a library that is in use:

- A name that is taken gets a number, such as `Campaign (2)`. An alias another file has is left out.
- A version that the library has with other content is not touched, and is listed under `conflicts`.
- A file you [deleted for good](/guides/media-library/#delete-files-for-good) comes back as missing, and works again if you still have a copy to send.

### When a backup cannot be used

Every part is read and checked before anything changes. In these cases nothing is restored:

| `error.remote_code` | What to do |
|---|---|
| `backup_incomplete` | A part is not there, such as after an interrupted copy. Copy it again, or use another backup. |
| `backup_corrupt` | A part was changed or damaged, or holds a value that cannot be in a library. Download the copy again, or use another backup. |
| `backup_unsupported` | It is from a newer server: update this one. Or it is from an older format this server no longer reads: restore it with that version of multix and make a new backup. |
| `wrong_recovery_key` | It was made with another key. |
| `recovery_key_needed` | Give the key with `--recovery-key-file`. |
| `storage_map_needed` | Add `--map`. |

## Practise it

A backup is only worth something once you have restored it. Start a second
[self-hosted server](/guides/self-hosted-server/), connect an empty bucket, and restore
into it. Your real library is not involved.

No command undoes a restore. If one went into a new account by mistake, start over with
another account. Before you restore into a library in use, make a backup of it and check
with `--preview`.

## Limits

- A backup has at most 400 parts, about 160 MB of records. A larger library is refused with
  `limit_reached`: back up its projects one by one.
- A restore on another server puts files under the names they had. multix can use them
  there, but does not [delete them for good](/guides/media-library/#delete-files-for-good),
  because they are outside the folder of the new account.
- A backup names files you delete for good later, with their prompts. Delete the backup
  as well when nothing of them may remain.
- An AI assistant can list and create backups over MCP. It cannot see the recovery key,
  restore or delete.
- To save a whole self-hosted server with its accounts, keys and usage, copy
  [its data directory](/guides/self-hosted-server/#backup-and-restore) instead.

## Read a backup without multix

The format is `multix.library-backup/v1`: each part is JSON, encrypted with AES-256-GCM
under a key derived from the recovery key with HKDF-SHA-256. With the key, this script
prints everything in a downloaded backup:

```js title="read-backup.mjs"
// node read-backup.mjs <folder> <file with the recovery key>
import { createDecipheriv, hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [folder, keyFile] = process.argv.slice(2);
const read = (name) => readFileSync(join(folder, name));
const { format, id, salt, manifest } = JSON.parse(read("backup.json"));
const secret = Buffer.from(readFileSync(keyFile, "utf8").trim().split("_")[1], "hex");
const key = hkdfSync("sha256", secret, Buffer.from(salt, "base64"), `${format} backup`, 32);

function open(name, bytes) {
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from([format, id, name].join("\n")));
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(decipher.update(bytes.subarray(12, -16), null, "utf8") + decipher.final("utf8"));
}

const { parts } = open("backup.json", Buffer.from(manifest, "base64"));
for (const { name } of parts) console.log(JSON.stringify(open(name, read(name))));
```

## Access

`library:read` lists and downloads backups. `library:write` creates the key, makes,
restores and deletes backups. The [REST API](/guides/rest-api/#endpoints) has the same
operations under `/library/backups` and `/library/restores`.
