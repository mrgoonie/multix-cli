/** `multix library backups …`: encrypted copies of the library, and restoring them on this or another server. */

import { type FileHandle, open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { text as readAll } from "node:stream/consumers";
import type { Command } from "commander";
import { ValidationError } from "../../core/errors.js";
import { resolveOutputDir } from "../../core/output-dir.js";
import {
  isBackupFolder,
  saveBackup,
  saveMediaFiles,
  sendBackup,
  sendMissingFiles,
} from "../../media-library/backup-folder.js";
import type {
  BackupContents,
  Restore,
  RestoreInput,
  StorageChoice,
} from "../../media-library/remote-backups.js";
import type { RemoteLibrary } from "../../media-library/remote-library.js";
import { type ServerOptions, URL_OPTION, connect, print } from "./library-client.js";

const POLL_MS = 2000;
/** Give up waiting when no file was looked up for this long; the server goes on by itself. */
const STUCK_MS = 5 * 60_000;

const size = (bytes: number): string =>
  bytes < 1_000_000
    ? `${Math.ceil(bytes / 1000)} kB`
    : bytes < 1e9
      ? `${(bytes / 1e6).toFixed(1)} MB`
      : `${(bytes / 1e9).toFixed(2)} GB`;

function duration(seconds: number): string {
  if (seconds < 120) return `${Math.round(seconds)} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} minutes`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)} hours`;
  return `${Math.round(seconds / 86_400)} days`;
}

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
const progress = (verb: string) => ({
  onFile: (name: string) => console.error(`${verb} ${name}`),
});

const contentLine = (b: BackupContents): string =>
  `${b.project ? `project ${b.project.name}: ` : ""}${plural(b.counts.assets ?? 0, "file")} in ${plural(b.files, "version")} (${size(b.file_bytes)}), ${duration(b.age_seconds)} old`;

/** A key is a secret: it comes from a file or stdin, never from the command line, which others can see. */
async function keyFrom(file: string | undefined): Promise<string | undefined> {
  if (!file) return undefined;
  const key = file === "-" ? await readAll(process.stdin) : await readFile(file, "utf8");
  if (!key.trim()) throw new ValidationError("The recovery key file is empty");
  return key.trim();
}

const KEY_FILE_OPTION = [
  "--recovery-key-file <path>",
  "File with the recovery key, - for stdin (default: the key saved on the server)",
] as const;

async function list(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").backups.list();
  const { backups, recovery_key: key, latest_age_seconds: age } = answer;
  print(answer, [
    age === null ? "No complete backup yet." : `The newest backup is ${duration(age)} old.`,
    ...(key.configured ? [] : ["No recovery key yet. Create it with: multix library backups key"]),
    ...backups.map(
      (b) => `${b.id}  ${b.created_at}  ${size(b.bytes)}${b.complete ? "" : "  INCOMPLETE"}`,
    ),
  ]);
}

async function key(
  opts: ServerOptions & { recoveryKeyFile?: string; replace?: boolean; saveTo?: string },
): Promise<void> {
  const library = connect(opts, "library:write");
  const given = await keyFrom(opts.recoveryKeyFile);
  if (given && opts.saveTo) throw new ValidationError("--save-to is only for a new key");
  // Opened first: a key that could not be written down would be lost.
  let file: FileHandle | undefined;
  if (opts.saveTo) {
    file = await open(opts.saveTo, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
      throw new ValidationError(`Cannot create ${opts.saveTo} (${error.code})`);
    });
  }
  try {
    const answer = await library.backups.setRecoveryKey({
      recovery_key: given,
      replace: opts.replace,
    });
    if (file) await file.writeFile(`${answer.recovery_key}\n`);
    print(
      {
        key_id: answer.key_id,
        recovery_key: file ? null : answer.recovery_key,
        saved_to: opts.saveTo,
      },
      given
        ? [`Backups use this key now (${answer.key_id}).`]
        : [
            file
              ? `The recovery key is in ${opts.saveTo}.`
              : `Recovery key: ${answer.recovery_key}`,
            "Keep it away from this server, such as in a password manager. It cannot be shown again, and without it no backup can be read.",
          ],
    );
  } catch (error) {
    if (opts.saveTo) await rm(opts.saveTo, { force: true });
    throw error;
  } finally {
    await file?.close();
  }
}

async function create(opts: ServerOptions & { project?: string }): Promise<void> {
  const backup = await connect(opts, "library:write").backups.create(opts.project);
  const { pending_jobs: jobs, pending_uploads: uploads } = backup.not_included;
  print(backup, [
    `${backup.id}: ${contentLine(backup)}`,
    `Written to ${backup.folder}/ in ${backup.seconds.toFixed(1)} s (${size(backup.bytes)}, encrypted).`,
    ...(jobs + uploads
      ? [`Not in it, because they were under way: ${jobs} job(s), ${uploads} upload(s).`]
      : []),
    "The media files are not part of it. Keep a copy of both with: multix library backups download <id> --files",
  ]);
}

async function download(
  id: string,
  opts: ServerOptions & { output?: string; files?: boolean },
): Promise<void> {
  const library = connect(opts, "library:read");
  const folder = opts.output ?? path.join(resolveOutputDir(), path.basename(id));
  const saved = await saveBackup(library, id, folder, progress("Saving"));
  const media = opts.files
    ? await saveMediaFiles(library, id, folder, progress("Saving"))
    : undefined;
  const lost = media ? media.gone.length + media.elsewhere : 0;
  print({ id, path: folder, backup: saved, media: media ?? null, complete: lost === 0 }, [
    `Saved: ${folder} (${size(saved.bytes)}, encrypted)`,
    ...(media
      ? [
          `Media files: ${media.copied} saved, ${media.already_there} already there, ${media.gone.length} gone or changed, ${media.elsewhere} in a bucket that is not connected.`,
        ]
      : ["The media files are not in it; add --files to save them too."]),
  ]);
  if (lost > 0) process.exitCode = 1;
}

function storageMap(values: string[] | undefined): RestoreInput["storage_map"] {
  if (!values?.length) return undefined;
  const map: Record<string, StorageChoice> = {};
  for (const value of values) {
    const [, from = "*", choice] = /^(?:(sb_[0-9a-f]{32})=)?(connected|keep)$/.exec(value) ?? [];
    if (!choice) throw new ValidationError("--map takes connected, keep or <storage id>=connected");
    map[from] = choice as StorageChoice;
  }
  return map;
}

async function checked(library: RemoteLibrary, first: Restore): Promise<Restore> {
  let restore = first;
  let waiting = restore.files.waiting;
  let since = Date.now();
  while (restore.state === "checking" && Date.now() - since < STUCK_MS) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    restore = await library.backups.restored(restore.id);
    if (restore.files.waiting === waiting) continue;
    waiting = restore.files.waiting;
    since = Date.now();
    console.error(`${waiting} file(s) left to look up`);
  }
  return restore;
}

function restoreLines(r: Restore): string[] {
  const { report, files, snapshot } = r;
  const rows = Object.values(report.tables);
  const sum = (of: "added" | "unchanged" | "kept") => rows.reduce((n, row) => n + row[of], 0);
  const states = {
    checking: "restored; its files are still being looked up",
    complete: "restored, everything is there",
    partial: "restored in part",
  };
  return [
    `${r.backup_id}: ${states[r.state]}`,
    `  The backup was ${duration(snapshot.age_seconds)} old (${snapshot.created_at}); later changes are not in it.`,
    `  Records: ${sum("added")} added, ${sum("unchanged")} there already, ${sum("kept")} kept as they are here`,
    `  Files: ${files.ok} verified, ${files.size_only} with the right size (no checksum to compare), ${files.missing} missing, ${files.different} different, ${files.disconnected} in a bucket that is not connected`,
    ...report.renamed.map((n) => `  Name taken, now "${n.to}": ${n.from}`),
    ...report.aliases_dropped.map((a) => `  Alias taken: ${a.alias} of ${a.asset_id}`),
    ...(report.conflict_count
      ? [`  ${plural(report.conflict_count, "version")} not restored: other content is here`]
      : []),
    ...(r.recovery_seconds === null ? [] : [`  Recovery took ${duration(r.recovery_seconds)}.`]),
    ...(r.error ? [`  ${r.error}`] : []),
    `  ${r.id}`,
  ];
}

const failWhenPartial = (r: Restore): void => {
  if (r.state !== "complete") process.exitCode = 1;
};

async function restore(
  source: string,
  opts: ServerOptions & {
    map?: string[];
    path?: string;
    recoveryKeyFile?: string;
    preview?: boolean;
  },
): Promise<void> {
  const library = connect(opts, "library:write");
  const storage_map = storageMap(opts.map);
  const recovery_key = await keyFrom(opts.recoveryKeyFile);
  const folder = isBackupFolder(source) ? source : undefined;
  if (folder && opts.path) throw new ValidationError("--path is for a backup in the bucket");
  const backup_id = folder ? await sendBackup(library, folder, progress("Sending")) : source;
  const input: RestoreInput = { backup_id, path: opts.path, recovery_key, storage_map };
  if (opts.preview) {
    const found = await library.backups.check(input);
    print(found, [
      `${found.id}: ${contentLine(found)}; every file of the backup is right.`,
      ...found.storage.map(
        (s) =>
          `  ${s.id}  ${s.bucket} (${s.endpoint}), ${plural(s.files, "file")}: ${s.action === "unknown" ? "say where they are now with --map" : s.action}`,
      ),
      "Nothing was restored.",
    ]);
    return;
  }
  let result = await checked(library, await library.backups.restore(input));
  if (folder && result.files.missing > 0) {
    const { sent } = await sendMissingFiles(library, result.id, folder, progress("Sending"));
    if (sent > 0) result = await checked(library, await library.backups.recheck(result.id));
  }
  print(result, restoreLines(result));
  failWhenPartial(result);
}

async function restores(
  id: string | undefined,
  opts: ServerOptions & { check?: boolean },
): Promise<void> {
  const library = connect(opts, opts.check ? "library:write" : "library:read");
  if (!id) {
    if (opts.check) throw new ValidationError("--check needs the id of a restore");
    const answer = await library.backups.restores();
    const lines = answer.restores.flatMap(restoreLines);
    print(answer, lines.length ? lines : ["Nothing was restored here yet."]);
    return;
  }
  const result = opts.check
    ? await checked(library, await library.backups.recheck(id))
    : await library.backups.restored(id);
  print(result, restoreLines(result));
  failWhenPartial(result);
}

async function remove(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:write").backups.remove(id);
  print(answer, [`Deleted ${answer.id}. No media file was touched.`]);
}

export function registerBackupCommands(library: Command): void {
  const backups = library
    .command("backups")
    .description("Encrypted backups of the library, and restoring them on this or another server");
  backups
    .command("list", { isDefault: true })
    .description("List the backups in the connected bucket and the age of the newest")
    .option(...URL_OPTION)
    .action(list);
  backups
    .command("key")
    .description("Create the recovery key once, or enter the key of another server")
    .option(...URL_OPTION)
    .option("--save-to <path>", "Write a new key to this new file instead of showing it")
    .option(
      "--recovery-key-file <path>",
      "Use the key in this file, - for stdin, instead of a new one",
    )
    .option("--replace", "Replace the key in use; earlier backups still need the old one")
    .action(key);
  backups
    .command("create")
    .description("Back up the library's records, or those of one project, to the bucket")
    .option(...URL_OPTION)
    .option("--project <id>", "Only this project (prj_…)")
    .action(create);
  backups
    .command("download <id>")
    .description("Save a backup to a folder; run it again to continue")
    .option(...URL_OPTION)
    .option("--output <dir>", "Folder (default: the backup's id in the output directory)")
    .option("--files", "Save the media files it is about as well (not encrypted)")
    .action(download);
  backups
    .command("restore <backup>")
    .description("Restore a backup from a folder, or by its id from the bucket; safe to repeat")
    .option(...URL_OPTION)
    .option(
      "--map <where...>",
      "Made with another bucket: connected (the files are or will be in this one), keep (leave them where they are), or <storage id>=connected|keep",
    )
    .option("--path <folder>", "Folder of the bucket the backup was copied to")
    .option(...KEY_FILE_OPTION)
    .option("--preview", "Only read and verify the backup")
    .action(restore);
  backups
    .command("restores [id]")
    .description("Show the last restores, or one")
    .option(...URL_OPTION)
    .option("--check", "With an id: look for its missing files again")
    .action(restores);
  backups
    .command("delete <id>")
    .description("Delete a backup from the bucket; no media file is deleted")
    .option(...URL_OPTION)
    .action(remove);
}
