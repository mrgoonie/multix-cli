/**
 * `multix library`: files in the media library of an account on a multix
 * server. `status`, `list`, `get` and `download` answer with the server's own
 * ids, cursors and error codes; organise.ts has the commands that
 * label and sort, lineage.ts those about how files were made, costs.ts those
 * about costs, shares.ts those for public links, trash.ts those for the trash
 * and cleanups, backups.ts those about backups, ai.ts
 * those for descriptions by AI models. `upload` sends files you name;
 * `sync` (off unless turned on) sends the outputs of local runs.
 */

import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { historyEnabled, parseSince } from "../../agent/history-store.js";
import { run } from "../../agent/run-state.js";
import { ProviderError, ValidationError } from "../../core/errors.js";
import { downloadToFile, maxDownloadBytes } from "../../core/http-client.js";
import { resolveOutputDir } from "../../core/output-dir.js";
import { type LocalFile, describeFile, uploadLocalFile } from "../../media-library/file-upload.js";
import { skipReason, syncCandidates, syncOutputs } from "../../media-library/output-sync.js";
import type { LibraryAction, LibraryAsset } from "../../media-library/remote-library.js";
import {
  type SyncProfile,
  readProfiles,
  updateProfile,
} from "../../media-library/sync-profiles.js";
import { resolveRemoteUrl, validateProject } from "../agent/history-sync.js";
import { registerAiCommands } from "./ai.js";
import { registerBackupCommands } from "./backups.js";
import { registerCostCommands } from "./costs.js";
import { type FilterOptions, addFilterOptions, filterFields } from "./filter-options.js";
import { checkGivenValues } from "./given-values.js";
import { registerGroupCommands } from "./groups.js";
import { type ServerOptions, URL_OPTION, connect, megabytes, print } from "./library-client.js";
import { registerLineageCommands } from "./lineage.js";
import { registerOrganiseCommands } from "./organise.js";
import { registerShareCommands } from "./shares.js";
import { registerTrashCommands } from "./trash.js";

const PROJECT_OPTION = [
  "--project <label>",
  "Project label stored with the files (1-64 of A-Z a-z 0-9 . _ -)",
] as const;

const VERSION_OPTION = [
  "--file-version <n>",
  "This version of the file instead of the current one",
] as const;

/** A file the user named; a link to one counts, unlike in a sync. */
async function namedFile(file: string): Promise<LocalFile> {
  try {
    return { ...(await describeFile(await realpath(file))), path: file, name: path.basename(file) };
  } catch (error) {
    const { code, errno } = error as NodeJS.ErrnoException;
    if (typeof errno !== "number") throw error;
    throw new ValidationError(
      code === "ENOENT" ? `File not found: ${file}` : `Cannot read ${file} (${code})`,
    );
  }
}

async function upload(
  paths: string[],
  opts: ServerOptions & { project?: string; dryRun?: boolean },
): Promise<void> {
  const project = validateProject(opts.project);
  // Check every file before the first one is sent.
  const files = [];
  for (const file of paths) files.push(await namedFile(file));
  if (opts.dryRun) {
    const list = files.map(({ path, name, bytes, sha256 }) => ({ path, name, bytes, sha256 }));
    print({ dry_run: true, files: list }, [
      ...list.map((f) => `${f.path}  ${megabytes(f.bytes)}`),
      `Dry run: ${list.length} file(s) would be sent to ${resolveRemoteUrl(opts.url)}.`,
    ]);
    return;
  }
  const library = connect(opts, "library:write");
  const uploaded = [];
  for (const file of files) {
    const { asset, sent } = await uploadLocalFile(library, file, { source: "uploaded", project });
    uploaded.push({ path: file.path, sent, asset });
    if (!run.json) console.log(`${asset.ref}  ${file.path}${sent ? "" : " (already there)"}`);
  }
  if (run.json) console.log(JSON.stringify({ dry_run: false, files: uploaded }));
}

async function status(opts: ServerOptions): Promise<void> {
  const library = connect(opts, "library:read");
  const answer = await library.status();
  const { storage, assets, indexing } = answer;
  print(answer, [
    storage.configured
      ? `${assets.total} file(s) in the library of ${library.url}; bucket ${storage.bucket}.`
      : `No bucket is connected yet. Add one at ${library.url}/dashboard`,
    ...(indexing.pending_jobs ? [`${indexing.pending_jobs} job(s) still being added.`] : []),
  ]);
}

const assetLine = (a: LibraryAsset): string =>
  `${a.id}  ${a.created_at.slice(0, 16).replace("T", " ")}  ${a.kind}  ${megabytes(a.bytes)}  ${a.name}${a.status === "ready" ? "" : `  (${a.status})`}`;

interface ListOptions extends ServerOptions, FilterOptions {
  collection?: string;
  limit?: string;
  cursor?: string;
}

async function list(opts: ListOptions): Promise<void> {
  const page = await connect(opts, "library:read").list({
    ...filterFields(opts),
    collection_id: opts.collection,
    limit: opts.limit,
    cursor: opts.cursor,
  });
  print(page, [
    ...(page.assets.length ? page.assets.map(assetLine) : ["No files."]),
    ...(page.next_cursor ? [`More: add --cursor ${page.next_cursor}`] : []),
  ]);
}

async function get(id: string, opts: ServerOptions & { fileVersion?: string }): Promise<void> {
  const asset = await connect(opts, "library:read").asset(id, opts.fileVersion);
  print(asset, [JSON.stringify(asset, null, 2)]);
}

async function resolve(ref: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").resolve(ref);
  print(answer, [`${answer.pinned_ref}  ${answer.asset.kind}  ${answer.asset.name}`]);
}

async function actions(id: string, opts: ServerOptions & { task?: string }): Promise<void> {
  const answer = await connect(opts, "library:read").actions(id, opts.task);
  const line = (a: LibraryAction) =>
    `${a.command}  ${a.input}${a.required ? " (required)" : ""}${a.has_keys ? "" : "  (no key saved)"}`;
  print(answer, answer.actions.length ? answer.actions.map(line) : ["No command takes this file."]);
}

/** Its name in the output directory, with a part of its id when that name is taken. */
function freePath(asset: LibraryAsset): string {
  // The name comes from the server: only its last part, so the file stays in that directory.
  const { name, ext } = path.parse(asset.name);
  const file = path.join(resolveOutputDir(), `${name}${ext}`);
  return existsSync(file) ? path.join(path.dirname(file), `${name}-${asset.id}${ext}`) : file;
}

async function download(
  id: string,
  opts: ServerOptions & {
    output?: string;
    link?: boolean;
    expires?: string;
    fileVersion?: string;
  },
): Promise<void> {
  const library = connect(opts, "library:read");
  const link = await library.link(id, opts.expires, opts.fileVersion);
  if (opts.link) {
    print(link, [link.url]);
    return;
  }
  const { asset } = link;
  const file = opts.output ?? freePath(asset);
  const { bytes } = await downloadToFile(link.url, { dest: file, maxBytes: maxDownloadBytes() });
  if (bytes !== asset.bytes) {
    throw new ProviderError(
      `${file} has ${bytes} bytes instead of ${asset.bytes}; download it again`,
      "multix",
    );
  }
  print({ asset, path: file }, [`Saved: ${file}`]);
}

function profileView(profile: SyncProfile) {
  const waiting = syncCandidates(profile);
  const ready = waiting.filter((c) => skipReason(c) === undefined);
  const settled = Object.values(profile.files);
  return {
    server: profile.server,
    account: profile.login,
    enabled: profile.enabled,
    since: profile.since,
    project: profile.project ?? null,
    synced: settled.filter((id) => id !== null).length,
    skipped: settled.filter((id) => id === null).length + waiting.length - ready.length,
    waiting: ready.length,
    last_sync_at: profile.last_sync_at ?? null,
    last_error: profile.last_error ?? null,
  };
}

function statusLines(view: ReturnType<typeof profileView>): string[] {
  return [
    `Sync is ${view.enabled ? "on" : "off"} for ${view.account} on ${view.server}, for runs since ${view.since}.`,
    `${view.synced} file(s) sent, ${view.waiting} waiting, ${view.skipped} skipped (gone, changed, empty, too large or recorded without a checksum).`,
    ...(view.last_error ? [`Last problem: ${view.last_error}`] : []),
  ];
}

async function syncOn(opts: ServerOptions & { since?: string; project?: string }): Promise<void> {
  if (!historyEnabled()) {
    throw new ValidationError(
      "Sync takes its files from the run history, and MULTIX_HISTORY turns that off. Unset it first.",
    );
  }
  const project = validateProject(opts.project);
  let since = Date.now();
  if (opts.since) {
    try {
      since = parseSince(opts.since);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : String(error));
    }
  }
  const library = connect(opts, "library:write");
  const account = await library.account();
  if (!account.api_key_scopes?.includes("library:write")) {
    throw new ValidationError(
      `This API key may not add files. Create one with the library:write scope at ${library.url}/dashboard`,
    );
  }
  const key = { server: library.url, account: account.id };
  const profile = updateProfile(key, (current) => ({
    ...key,
    login: account.login,
    enabled: true,
    // Files made while sync was off are only sent when asked for with --since.
    since:
      current?.enabled && opts.since === undefined ? current.since : new Date(since).toISOString(),
    ...((project ?? current?.project) ? { project: project ?? current?.project } : {}),
    files: current?.files ?? {},
  }));
  const view = profileView(profile);
  print(view, [
    ...statusLines(view),
    "From now on, files made by multix commands here are sent after each run. Turn it off with: multix library sync off",
  ]);
}

function syncOff(opts: ServerOptions): void {
  const server = resolveRemoteUrl(opts.url);
  const views = readProfiles()
    .filter((p) => p.server === server)
    .map((p) => updateProfile(p, (now) => ({ ...(now ?? p), enabled: false })))
    .map(profileView);
  print({ server, profiles: views }, [
    views.length > 0
      ? `Sync is off for ${server}. Files already sent stay in the library.`
      : `Sync was not on for ${server}.`,
  ]);
}

function syncStatus(): void {
  const views = readProfiles().map(profileView);
  print(
    { profiles: views },
    views.length > 0 ? views.flatMap(statusLines) : ["Sync is off. Nothing is sent."],
  );
}

async function syncRun(opts: ServerOptions & { dryRun?: boolean }): Promise<void> {
  const report = await syncOutputs(resolveRemoteUrl(opts.url), {
    dryRun: opts.dryRun,
    onFile: (file) => console.error(`Sending ${file}`),
  });
  print(report, [
    ...report.files.map((f) => `${f.path}  ${megabytes(f.bytes)}`),
    ...report.skipped.map((s) => `${s.path}  skipped: ${s.reason.replaceAll("_", " ")}`),
    `${report.dry_run ? "Dry run: would send" : "Sent"} ${report.files.length} file(s) to ${report.account} on ${report.server}.`,
  ]);
}

export function registerLibraryCommands(program: Command): void {
  const library = program
    .command("library")
    .description(
      "Media library of your account on a multix server: find, download, upload files and sync local outputs. Key: MULTIX_API_KEY",
    )
    .hook("preAction", (_library, action) => checkGivenValues(action));

  library
    .command("status", { isDefault: true })
    .description("Show whether a bucket is connected, how many files there are, and limits")
    .option(...URL_OPTION)
    .action(status);
  addFilterOptions(
    library
      .command("list")
      .description("List or search files, newest first")
      .option(...URL_OPTION)
      .option("--collection <id>", "Files of this collection"),
  )
    .option("--limit <n>", "Files per page, 1-100 (default 50)")
    .option("--cursor <cursor>", "next_cursor of the previous page")
    .action(list);
  library
    .command("get <id>")
    .description("Show one file by id (med_…) or reference (multix://media/med_…, @project/alias)")
    .option(...URL_OPTION)
    .option(...VERSION_OPTION)
    .action(get);
  library
    .command("resolve <ref>")
    .description(
      "Show which file and version a reference names now, and the reference that pins it",
    )
    .option(...URL_OPTION)
    .action(resolve);
  library
    .command("actions <id>")
    .description("List the commands that take this file as an input")
    .option(...URL_OPTION)
    .option("--task <task>", "Only commands for this task, e.g. image-to-video")
    .action(actions);
  library
    .command("download <id>")
    .description("Save a file from the library, or print a fresh link to it")
    .option(...URL_OPTION)
    .option(...VERSION_OPTION)
    .option("--output <path>", "Where to save it (default: its name in the output directory)")
    .option("--link", "Print a link instead; anyone who has it can open the file until it expires")
    .option("--expires <seconds>", "With --link: how long it works, 60-604800 (default 3600)")
    .action(download);

  library
    .command("upload <files...>")
    .description("Send files to your bucket and add them to the library (at most 500 MB each)")
    .option(...URL_OPTION)
    .option(...PROJECT_OPTION)
    .option("--dry-run", "Check the files and show what would be sent without sending anything")
    .action(upload);

  registerOrganiseCommands(library);
  registerGroupCommands(library);
  registerLineageCommands(library);
  registerCostCommands(library);
  registerBackupCommands(library);
  registerAiCommands(library);
  registerShareCommands(library);
  registerTrashCommands(library);

  const sync = library
    .command("sync")
    .description(
      "Send the files multix commands make on this machine to the library (off by default)",
    );
  sync
    .command("on")
    .description("Turn sync on for the account of MULTIX_API_KEY, for runs from now on")
    .option(...URL_OPTION)
    .option("--since <age>", "Include earlier runs: 12h, 7d or an ISO date")
    .option(...PROJECT_OPTION)
    .action(syncOn);
  sync
    .command("off")
    .description("Turn sync off; files already sent stay in the library")
    .option(...URL_OPTION)
    .action(syncOff);
  sync
    .command("status", { isDefault: true })
    .description("Show whether sync is on and what is waiting (sends nothing)")
    .action(syncStatus);
  sync
    .command("run")
    .description("Send what is waiting now")
    .option(...URL_OPTION)
    .option("--dry-run", "List the files that would be sent without sending anything")
    .action(syncRun);
}
