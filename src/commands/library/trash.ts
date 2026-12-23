/**
 * `multix library trash`, `cleanup`, `duplicates`, `check` and `policies`.
 * Only `trash purge` deletes anything for good, and only with the plan that
 * the same command printed as a preview.
 */

import type { Command } from "commander";
import { ValidationError } from "../../core/errors.js";
import type {
  FileReferences,
  LibraryCheck,
  LibraryPolicy,
  TrashedFile,
} from "../../media-library/remote-trash.js";
import { type ServerOptions, URL_OPTION, connect, megabytes, print } from "./library-client.js";

const DEFAULT_SCOPE = "default";

/** For a command to run next. */
const sameServer = ({ url }: ServerOptions): string => (url ? ` --url ${url}` : "");

const day = (time: string): string => time.slice(0, 10);

/** What else has to do with a file; empty when nothing has. */
function referenceText(r: FileReferences | null): string {
  if (!r) return "";
  const parts = [
    r.public_links.length > 0 ? `${r.public_links.length} public link(s)` : "",
    r.collections.length > 0 ? `${r.collections.length} collection(s)` : "",
    r.used_by_runs > 0 ? `used by ${r.used_by_runs} run(s)` : "",
    r.in_use ? "a job or workflow may still use it" : "",
    r.versions > 1 ? `${r.versions} versions` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `  [${parts.join(", ")}]` : "";
}

const trashedLine = (file: TrashedFile): string =>
  `${file.asset.name}  ${megabytes(file.bytes)}  in the trash since ${day(file.trashed_at)}, kept until ${day(file.kept_until)}${file.purge_failed ? "  not deleted completely: try again, or restore it" : ""}  ${file.asset.id}`;

async function listTrash(opts: ServerOptions & { cursor?: string; limit?: string }) {
  const answer = await connect(opts, "library:read").trash.list(opts);
  const { files, total } = answer;
  print(answer, [
    ...files.map(trashedLine),
    ...(answer.next_cursor ? [`More: --cursor ${answer.next_cursor}`] : []),
    total.files === 0
      ? "The trash is empty."
      : `${total.files} file(s), ${megabytes(total.bytes)}. Nothing is deleted by itself.`,
  ]);
}

async function addToTrash(files: string[], opts: ServerOptions & { dryRun?: boolean }) {
  const answer = await connect(opts, "library:write").trash.add(files, opts.dryRun ?? false);
  const count = answer.results.length - answer.failed;
  print(answer, [
    ...answer.results.map((r) =>
      r.ok
        ? `${r.asset?.name}${referenceText(r.references)}  ${r.id}`
        : `${r.id}  ${r.error?.message}`,
    ),
    answer.dry_run
      ? `${count} file(s), ${megabytes(answer.bytes)}. Nothing was moved (dry run).`
      : `${count} file(s) moved to the trash. Restore them at any time with: multix library trash restore <file>`,
  ]);
  if (answer.failed > 0) process.exitCode = 1;
}

async function restore(files: string[], opts: ServerOptions) {
  const answer = await connect(opts, "library:write").trash.restore(files);
  print(answer, [
    ...answer.results.map((r) =>
      r.ok
        ? `${r.asset?.name}  restored${r.alias_dropped ? " without its alias, which another file has now" : ""}  ${r.id}`
        : `${r.id}  ${r.error?.message}`,
    ),
    `${answer.restored} file(s) restored.`,
  ]);
  if (answer.failed > 0) process.exitCode = 1;
}

async function purge(
  files: string[],
  opts: ServerOptions & { plan?: string; skipWait?: boolean },
): Promise<void> {
  const skipWait = opts.skipWait ?? false;
  const answer = await connect(opts, "library:purge").trash.purge(files, {
    skipWait,
    plan: opts.plan,
  });
  const lines = answer.results.map((r) => {
    const name = r.file?.asset.name ?? r.id;
    const why = r.blockers.map((b) => b.message).join("; ");
    return r.state === "blocked"
      ? `${name}  blocked: ${why}  ${r.id}`
      : `${name}  ${r.state}${r.file ? `  ${megabytes(r.file.bytes)}` : ""}${referenceText(r.references)}  ${r.id}`;
  });
  if (!answer.preview) {
    lines.push(`${answer.purged} file(s) deleted for good, ${megabytes(answer.bytes)} freed.`);
    if (answer.failed > 0) {
      lines.push(
        `${answer.failed} file(s) are still in the trash because the bucket did not answer: preview again and repeat.`,
      );
    }
  } else if (answer.plan) {
    lines.push(
      `Preview: this deletes ${megabytes(answer.bytes)} from your bucket for good. Nothing can bring the files back. To do it within the hour:`,
      `  multix library trash purge ${files.join(" ")}${skipWait ? " --skip-wait" : ""}${sameServer(opts)} --plan ${answer.plan}`,
    );
  } else lines.push("Nothing was deleted, and nothing can be until that is resolved.");
  print(answer, lines);
  if (answer.failed > 0 || answer.blocked > 0) process.exitCode = 1;
}

async function cleanup(opts: ServerOptions & { project?: string; plan?: string }) {
  const { project, plan } = opts;
  const answer = await connect(opts, "library:write").trash.cleanup({ project, plan });
  const { kept } = answer;
  const staying = [
    kept.shared > 0 ? `${kept.shared} shown by a public link` : "",
    kept.in_use > 0 ? `${kept.in_use} in use` : "",
    kept.used_by_runs > 0 ? `${kept.used_by_runs} used by a run` : "",
    kept.storage_disconnected > 0 ? `${kept.storage_disconnected} in another bucket` : "",
  ].filter(Boolean);
  const lines = answer.files.map(
    ({ asset, reason, bytes }) => `${asset.name}  ${reason}  ${megabytes(bytes)}  ${asset.id}`,
  );
  if (staying.length > 0) lines.push(`Staying: ${staying.join(", ")}.`);
  if (!answer.preview) lines.push(`${answer.trashed} file(s) moved to the trash.`);
  else if (answer.plan) {
    lines.push(
      `Preview: ${answer.files.length} file(s), ${megabytes(answer.bytes)}. To move them to the trash within the hour:`,
      `  multix library cleanup${project ? ` --project ${project}` : ""}${sameServer(opts)} --plan ${answer.plan}`,
    );
  } else {
    lines.push(
      "Nothing to clean up. `multix library policies` shows what counts as a draft; by default nothing does.",
    );
  }
  if (answer.more) lines.push("There are more: run the command again afterwards.");
  print(answer, lines);
}

async function duplicates(opts: ServerOptions & { page?: string }) {
  const answer = await connect(opts, "library:read").trash.duplicates(opts.page);
  const lines = answer.groups.flatMap((group) => [
    `${group.copies} copies of ${megabytes(group.bytes)}, ${megabytes(group.extra_bytes)} more than one needs`,
    ...group.files.map((file) => `  ${file.name}  ${day(file.created_at)}  ${file.id}`),
  ]);
  if (lines.length === 0) lines.push("No files with the same content.");
  if (answer.next_page) lines.push(`More: --page ${answer.next_page}`);
  if (answer.unchecked > 0) {
    lines.push(`${answer.unchecked} file(s) have no known checksum and were not compared.`);
  }
  print(answer, lines);
}

const checkLine = (check: LibraryCheck): string =>
  `Check ${check.state}${check.error ? ` (${check.error})` : ""}: ${check.present} file(s) present, ${check.missing} missing, ${check.found_again} back, ${check.changed} changed, ${check.unknown_objects} unknown object(s)`;

async function check(opts: ServerOptions & { start?: boolean }) {
  if (opts.start) {
    const started = await connect(opts, "library:write").trash.startCheck();
    return print(started, [
      "Comparing the library with your bucket in the background. `multix library check` shows the result.",
    ]);
  }
  const answer = await connect(opts, "library:read").trash.check();
  const { missing } = answer;
  print(answer, [
    answer.check
      ? checkLine(answer.check)
      : "Never checked. Start with: multix library check --start",
    ...missing.files.map((file) => `${file.name}  missing  ${file.id}`),
    `${missing.total} file(s) are known to be missing from the bucket.`,
  ]);
}

const policyLine = (policy: LibraryPolicy): string =>
  `${policy.project ?? policy.scope}  trash: ${policy.trash_days} day(s), drafts: ${policy.draft_days === null ? "never" : `after ${policy.draft_days} day(s)`}${policy.inherited ? "  (not set, default)" : ""}${policy.project ? `  ${policy.scope}` : ""}`;

async function listPolicies(opts: ServerOptions) {
  const answer = await connect(opts, "library:read").trash.policies();
  print(answer, answer.policies.map(policyLine));
}

function days(value: string, option: string): number {
  if (!/^[1-9]\d{0,5}$/.test(value)) {
    throw new ValidationError(`${option} must be a whole number of days from 1`);
  }
  return Number(value);
}

async function setPolicy(
  scope: string,
  opts: ServerOptions & { trashDays?: string; draftDays?: string },
): Promise<void> {
  const { trashDays, draftDays } = opts;
  if (trashDays === undefined && draftDays === undefined) {
    throw new ValidationError("Give --trash-days, --draft-days or both");
  }
  const policy = await connect(opts, "library:write").trash.setPolicy(scope, {
    trash_days: trashDays === undefined ? undefined : days(trashDays, "--trash-days"),
    draft_days:
      draftDays === undefined
        ? undefined
        : draftDays === "never"
          ? null
          : days(draftDays, "--draft-days"),
  });
  print(policy, [policyLine(policy)]);
}

async function resetPolicy(scope: string, opts: ServerOptions) {
  const policy = await connect(opts, "library:write").trash.resetPolicy(scope);
  print(policy, [policyLine(policy)]);
}

export function registerTrashCommands(library: Command): void {
  const trash = library
    .command("trash")
    .description("Files put aside: list, add, restore, or delete them for good");
  trash
    .command("list", { isDefault: true })
    .description("Show the trash, newest first")
    .option(...URL_OPTION)
    .option("--limit <n>", "Files per page")
    .option("--cursor <cursor>", "next_cursor of the previous page")
    .action(listTrash);
  trash
    .command("add <files...>")
    .description(
      "Move files (id or multix://media/ reference) to the trash; they stay in your bucket",
    )
    .option(...URL_OPTION)
    .option("--dry-run", "Only show what refers to them")
    .action(addToTrash);
  trash
    .command("restore <files...>")
    .description("Take files out of the trash again, under the same id")
    .option(...URL_OPTION)
    .action(restore);
  trash
    .command("purge <files...>")
    .description(
      "Delete files of the trash from your bucket for good; without --plan only a preview. Needs an API key with the library:purge scope",
    )
    .option(...URL_OPTION)
    .option("--plan <plan>", "The plan the preview printed: delete exactly those files")
    .option("--skip-wait", "Also files that have not been in the trash as long as the rules say")
    .action(purge);
  library
    .command("cleanup")
    .description("Find drafts by your rules; with --plan, move them to the trash")
    .option(...URL_OPTION)
    .option(
      "--project <id>",
      `Only this project, or "${DEFAULT_SCOPE}" for files without rules of their own`,
    )
    .option("--plan <plan>", "The plan the preview printed: move exactly those files")
    .action(cleanup);
  library
    .command("duplicates")
    .description("Files with the same content, by checksum")
    .option(...URL_OPTION)
    .option("--page <n>", "Page of the result")
    .action(duplicates);
  library
    .command("check")
    .description("Files your bucket no longer has")
    .option(...URL_OPTION)
    .option("--start", "Compare the library with the bucket now, in the background")
    .action(check);
  const policies = library
    .command("policies")
    .description("How long files stay in the trash and what counts as a draft");
  policies
    .command("list", { isDefault: true })
    .description("Show the rules")
    .option(...URL_OPTION)
    .action(listPolicies);
  policies
    .command("set <scope>")
    .description(`Change the rules of a project (id), or "${DEFAULT_SCOPE}" for all others`)
    .option(...URL_OPTION)
    .option("--trash-days <n>", "Days in the trash before a purge needs no --skip-wait")
    .option("--draft-days <n>", "Days without use after which unmarked files are drafts, or never")
    .action(setPolicy);
  policies
    .command("reset <scope>")
    .description("Remove the rules of a project, or reset the default")
    .option(...URL_OPTION)
    .action(resetPolicy);
}
