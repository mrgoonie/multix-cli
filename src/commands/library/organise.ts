/**
 * `multix library edit|tags|folders`: label and sort files in the library.
 * The stored files are never changed, moved or deleted.
 */

import type { Command } from "commander";
import { ValidationError } from "../../core/errors.js";
import type { AssetChanges, LibraryFolder } from "../../media-library/remote-library.js";
import { type ServerOptions, URL_OPTION, connect, print } from "./library-client.js";

interface EditOptions extends ServerOptions {
  name?: string;
  description?: string;
  favorite?: boolean;
  rating?: string;
  color?: string;
  review?: string;
  folder?: string;
  tags?: string;
  addTags?: string;
  removeTags?: string;
  project?: string;
  alias?: string;
  fileVersion?: string;
  addTo?: string;
  removeFrom?: string;
}

const list = (value: string | undefined): string[] | undefined =>
  value === undefined ? undefined : value.split(",").filter((tag) => tag.trim() !== "");

async function edit(ids: string[], opts: EditOptions): Promise<void> {
  if (opts.rating !== undefined && !/^[0-5]$/.test(opts.rating)) {
    throw new ValidationError("--rating must be 0 to 5; 0 removes the rating");
  }
  if (opts.fileVersion !== undefined && !/^[1-9]\d*$/.test(opts.fileVersion)) {
    throw new ValidationError("--file-version must be the number of a version, at least 1");
  }
  const changes: AssetChanges = {
    name: opts.name,
    description: opts.description,
    favorite: opts.favorite,
    rating: opts.rating === undefined ? undefined : Number(opts.rating),
    color: opts.color,
    review: opts.review,
    folder_id: opts.folder,
    tags: list(opts.tags),
    add_tags: list(opts.addTags),
    remove_tags: list(opts.removeTags),
    project_id: opts.project,
    alias: opts.alias,
    version: opts.fileVersion === undefined ? undefined : Number(opts.fileVersion),
    add_to_collections: list(opts.addTo),
    remove_from_collections: list(opts.removeFrom),
  };
  const report = await connect(opts, "library:write").edit(ids, changes);
  print(report, [
    ...report.results.map((r) =>
      r.ok ? `${r.id}  ${r.asset?.name}` : `${r.id}  not changed: ${r.error?.message}`,
    ),
    `${report.changed} file(s) changed${report.failed ? `, ${report.failed} not changed` : ""}.`,
  ]);
  if (report.failed > 0) process.exitCode = 1;
}

async function tags(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").tags();
  print(
    answer,
    answer.tags.length ? answer.tags.map((t) => `${t.tag}  ${t.files}`) : ["No tags yet."],
  );
}

/** Folders as an indented tree. */
function tree(folders: LibraryFolder[], parent: string | null = null, depth = 0): string[] {
  return folders
    .filter((folder) => folder.parent_id === parent)
    .flatMap((folder) => [
      `${"  ".repeat(depth)}${folder.name}  ${folder.files} file(s)  ${folder.id}`,
      ...tree(folders, folder.id, depth + 1),
    ]);
}

async function listFolders(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").folders();
  print(answer, answer.folders.length ? tree(answer.folders) : ["No folders yet."]);
}

async function createFolder(name: string, opts: ServerOptions & { in?: string }): Promise<void> {
  const folder = await connect(opts, "library:write").createFolder(name, opts.in);
  print(folder, [`Created: ${folder.name}  ${folder.id}`]);
}

async function renameFolder(id: string, name: string, opts: ServerOptions): Promise<void> {
  const folder = await connect(opts, "library:write").renameFolder(id, name);
  print(folder, [`Renamed: ${folder.name}  ${folder.id}`]);
}

async function moveFolder(id: string, opts: ServerOptions & { in?: string }): Promise<void> {
  const folder = await connect(opts, "library:write").moveFolder(id, opts.in ?? null);
  print(folder, [`Moved: ${folder.name}  ${folder.id}`]);
}

async function deleteFolder(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:write").deleteFolder(id);
  print(answer, [`Removed: ${answer.folder.name}. What was in it moved one level up.`]);
}

export function registerOrganiseCommands(library: Command): void {
  library
    .command("edit <ids...>")
    .description("Rename, rate, tag or sort files; the stored files stay as they are")
    .option(...URL_OPTION)
    .option("--name <name>", "New name (one file only)")
    .option("--description <text>", "What the file shows; an empty text removes it")
    .option("--favorite", "Add to favorites")
    .option("--no-favorite", "Remove from favorites")
    .option("--rating <0-5>", "Rating; 0 removes it")
    .option("--color <color>", "red, orange, yellow, green, blue, purple, gray or none")
    .option("--review <state>", "needs_review, approved, rejected or none")
    .option("--folder <id>", "Folder to put them in; none: out of their folder")
    .option("--tags <a,b>", "Replace all tags")
    .option("--add-tags <a,b>", "Add tags")
    .option("--remove-tags <a,b>", "Remove tags")
    .option("--project <id>", "Project they belong to; none: in no project")
    .option(
      "--alias <name>",
      "Name for @project/alias references (one file in a project); none: remove it",
    )
    .option("--file-version <n>", "Make this version the current one (one file only)")
    .option("--add-to <ids>", "Collections to put them in, separated by commas")
    .option("--remove-from <ids>", "Collections to take them out of")
    .action(edit);
  library
    .command("tags")
    .description("List the tags in use")
    .option(...URL_OPTION)
    .action(tags);

  const folders = library.command("folders").description("Folders of the library");
  folders
    .command("list", { isDefault: true })
    .description("Show the folders")
    .option(...URL_OPTION)
    .action(listFolders);
  folders
    .command("create <name>")
    .description("Create a folder")
    .option(...URL_OPTION)
    .option("--in <id>", "Folder to create it in")
    .action(createFolder);
  folders
    .command("rename <id> <name>")
    .description("Rename a folder")
    .option(...URL_OPTION)
    .action(renameFolder);
  folders
    .command("move <id>")
    .description("Move a folder with everything in it; its id stays the same")
    .option(...URL_OPTION)
    .option("--in <id>", "Folder to move it into (default: the top level)")
    .action(moveFolder);
  folders
    .command("delete <id>")
    .description("Remove a folder; its files and folders move one level up")
    .option(...URL_OPTION)
    .action(deleteFolder);
}
