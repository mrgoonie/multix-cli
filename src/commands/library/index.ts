/**
 * `multix library`: files in the media library of an account on a multix
 * server. `upload` sends files you name; `sync` (off unless turned on) sends
 * the outputs of local runs.
 */

import { realpath } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { historyEnabled, parseSince } from "../../agent/history-store.js";
import { run } from "../../agent/run-state.js";
import { ValidationError } from "../../core/errors.js";
import { type LocalFile, describeFile, uploadLocalFile } from "../../media-library/file-upload.js";
import {
  requireApiKey,
  skipReason,
  syncCandidates,
  syncOutputs,
} from "../../media-library/output-sync.js";
import { RemoteLibrary } from "../../media-library/remote-library.js";
import {
  type SyncProfile,
  readProfiles,
  updateProfile,
} from "../../media-library/sync-profiles.js";
import { resolveRemoteUrl, validateProject } from "../agent/history-sync.js";

const URL_OPTION = [
  "--url <origin>",
  "Server origin (default: MULTIX_REMOTE_URL or https://multix.zuey.me)",
] as const;
const PROJECT_OPTION = [
  "--project <label>",
  "Project label stored with the files (1-64 of A-Z a-z 0-9 . _ -)",
] as const;

interface ServerOptions {
  url?: string;
}

function print(value: unknown, lines: string[]): void {
  if (run.json) console.log(JSON.stringify(value));
  else for (const line of lines) console.log(line);
}

const megabytes = (bytes: number): string =>
  bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

function connect(opts: ServerOptions, scope: "library:read" | "library:write"): RemoteLibrary {
  const url = resolveRemoteUrl(opts.url);
  return new RemoteLibrary(url, requireApiKey(url, scope));
}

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
      "Media library of your account on a multix server: upload files and sync local outputs. Key: MULTIX_API_KEY",
    );

  library
    .command("upload <files...>")
    .description("Send files to your bucket and add them to the library (at most 500 MB each)")
    .option(...URL_OPTION)
    .option(...PROJECT_OPTION)
    .option("--dry-run", "Check the files and show what would be sent without sending anything")
    .action(upload);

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
