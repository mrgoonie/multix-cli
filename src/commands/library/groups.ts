/** `multix library projects|collections`: what files are gathered in. No file is ever deleted here. */

import type { Command } from "commander";
import { ValidationError } from "../../core/errors.js";
import type { LibraryCollection } from "../../media-library/remote-library.js";
import { type FilterOptions, addFilterOptions, filterFields } from "./filter-options.js";
import { type ServerOptions, URL_OPTION, connect, print } from "./library-client.js";

async function listProjects(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").projects();
  const lines = answer.projects.map((p) => `${p.name}  ${p.files} file(s)  ${p.id}`);
  print(answer, lines.length ? lines : ["No projects yet."]);
}

async function createProject(name: string, opts: ServerOptions): Promise<void> {
  const project = await connect(opts, "library:write").createProject(name);
  print(project, [`Created: ${project.name}  ${project.id}`]);
}

async function renameProject(id: string, name: string, opts: ServerOptions): Promise<void> {
  const project = await connect(opts, "library:write").renameProject(id, name);
  print(project, [`Renamed: ${project.name}  ${project.id}`]);
}

async function deleteProject(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:write").deleteProject(id);
  print(answer, [`Removed: ${answer.project.name}. Its files are still in the library.`]);
}

const collectionLine = (c: LibraryCollection) =>
  `${c.name}  ${c.files === null ? "smart" : `${c.files} file(s)${c.filter ? ", smart" : ""}`}  ${c.id}${c.filter_problem ? "  (its filter names a folder or project that was removed)" : ""}`;

async function listCollections(opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:read").collections();
  print(
    answer,
    answer.collections.length ? answer.collections.map(collectionLine) : ["No collections yet."],
  );
}

async function showCollection(id: string, opts: ServerOptions): Promise<void> {
  const collection = await connect(opts, "library:read").collection(id);
  print(collection, [
    collectionLine(collection),
    ...(collection.filter_versions ?? []).map(
      (v) => `  filter ${v.version}, ${v.created_at.slice(0, 10)}: ${JSON.stringify(v.filter)}`,
    ),
  ]);
}

async function createCollection(
  name: string,
  opts: ServerOptions & FilterOptions & { smart?: boolean },
): Promise<void> {
  const filter = filterFields(opts);
  const filtered = Object.keys(filter).length > 0;
  if (opts.smart !== true && filtered) {
    throw new ValidationError("Filters need --smart: files that match then join by themselves");
  }
  if (opts.smart && !filtered) {
    throw new ValidationError("--smart needs at least one filter, such as --review approved");
  }
  const collection = await connect(opts, "library:write").createCollection(
    name,
    opts.smart ? filter : undefined,
  );
  print(collection, [`Created: ${collectionLine(collection)}`]);
}

async function updateCollection(
  id: string,
  opts: ServerOptions & FilterOptions & { name?: string },
): Promise<void> {
  const filter = filterFields(opts);
  const collection = await connect(opts, "library:write").updateCollection(id, {
    name: opts.name,
    filter: Object.keys(filter).length > 0 ? filter : undefined,
  });
  print(collection, [`Changed: ${collectionLine(collection)}`]);
}

async function deleteCollection(id: string, opts: ServerOptions): Promise<void> {
  const answer = await connect(opts, "library:write").deleteCollection(id);
  print(answer, [`Removed: ${answer.collection.name}. Its files are still in the library.`]);
}

export function registerGroupCommands(library: Command): void {
  const projects = library.command("projects").description("Projects of the library");
  projects
    .command("list", { isDefault: true })
    .description("Show the projects")
    .option(...URL_OPTION)
    .action(listProjects);
  projects
    .command("create <name>")
    .description("Create a project (a new --project label creates its project by itself)")
    .option(...URL_OPTION)
    .action(createProject);
  projects
    .command("rename <id> <name>")
    .description("Rename a project; later files with the old label still join it")
    .option(...URL_OPTION)
    .action(renameProject);
  projects
    .command("delete <id>")
    .description("Remove a project; its files stay in the library")
    .option(...URL_OPTION)
    .action(deleteProject);

  const collections = library.command("collections").description("Collections of the library");
  collections
    .command("list", { isDefault: true })
    .description("Show the collections")
    .option(...URL_OPTION)
    .action(listCollections);
  collections
    .command("show <id>")
    .description("Show one collection, its number of files and earlier filters")
    .option(...URL_OPTION)
    .action(showCollection);
  addFilterOptions(
    collections
      .command("create <name>")
      .description(
        "Create a collection; add files with: multix library edit <ids...> --add-to <id>",
      )
      .option(...URL_OPTION)
      .option("--smart", "Files that match the filters below join by themselves"),
  ).action(createCollection);
  addFilterOptions(
    collections
      .command("update <id>")
      .description("Rename a collection, or replace the filters of a smart one")
      .option(...URL_OPTION)
      .option("--name <name>", "New name"),
  ).action(updateCollection);
  collections
    .command("delete <id>")
    .description("Remove a collection; its files stay in the library")
    .option(...URL_OPTION)
    .action(deleteCollection);
}
