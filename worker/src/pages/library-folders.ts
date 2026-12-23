/** The folder tree of the library page: plain links, with small forms to manage folders. */

import { escapeHtml } from "../http-responses.js";
import type { FolderView } from "../library/library-organiser.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import type { Option } from "./library-detail.js";
import { LIBRARY_PATH, type LibraryQuery, libraryHref, queryText } from "./library-query.js";
import { count } from "./usage-format.js";
import { hidden, selectOptions } from "./usage-shell.js";

/** Folders in tree order, each named with its parents: `Campaigns / Summer`. Without `except` and what is in it. */
export function folderOptions(folders: FolderView[], except?: string): Option[] {
  const walk = (parent: string | null, before: string): Option[] =>
    folders
      .filter((folder) => folder.parent_id === parent && folder.id !== except)
      .flatMap((folder) => {
        const path = `${before}${folder.name}`;
        return [[folder.id, path] as const, ...walk(folder.id, `${path} / `)];
      });
  return walk(null, "");
}

export interface FolderTreeContext {
  query: LibraryQuery;
  folders: FolderView[];
  csrf: string;
  m: LibraryMessages;
}

export function folderTree({ query, folders, csrf, m }: FolderTreeContext): string {
  const current = query.filter.folder_id;
  const { project, collection_id } = query.filter;
  /** Without an id: every file, so out of the project and the collection as well. */
  const link = (id: string | undefined, name: string, files?: number) => {
    const wider = id ? {} : { project: undefined, collection_id: undefined };
    const href = libraryHref(query, {
      filter: { ...query.filter, ...wider, folder_id: id },
      cursor: undefined,
      file: undefined,
      editing: undefined,
    });
    const open = id === current && (id || !(project || collection_id));
    const here = open ? ' aria-current="page"' : "";
    const number =
      files === undefined ? "" : `<small class="muted">${escapeHtml(count(files))}</small>`;
    return `<a href="${escapeHtml(href)}"${here}><span>${escapeHtml(name)}</span>${number}</a>`;
  };
  const branch = (parent: string | null): string => {
    const inside = folders.filter((folder) => folder.parent_id === parent);
    if (inside.length === 0) return "";
    return `<ul>${inside
      .map((folder) => `<li>${link(folder.id, folder.name, folder.files)}${branch(folder.id)}</li>`)
      .join("")}</ul>`;
  };
  const form = (intent: string, body: string, button: string, style = "secondary") =>
    `<form method="post" action="${LIBRARY_PATH}/folders" class="lib-fields">${hidden("csrf", csrf)}${hidden("back", queryText({ ...query, cursor: undefined, file: undefined }))}${hidden("intent", intent)}${body}<button class="btn small ${style}">${escapeHtml(button)}</button></form>`;
  const nameInput = (value = "") =>
    `<label>${escapeHtml(m.folderName)}<input type="text" name="name" value="${escapeHtml(value)}" maxlength="80" required></label>`;
  const selected = folders.find((folder) => folder.id === current);
  const change = selected
    ? `<details><summary>${escapeHtml(m.changePlace(selected.name))}</summary>${form("update", `${hidden("folder_id", selected.id)}${nameInput(selected.name)}<label>${escapeHtml(m.folderPlace)}<select name="parent_id">${selectOptions([["none", m.topLevel], ...folderOptions(folders, selected.id)], selected.parent_id ?? "none")}</select></label>`, m.save)}<p class="muted"><small>${escapeHtml(m.deleteFolderHelp)}</small></p>${form("delete", hidden("folder_id", selected.id), m.deleteFolder, "danger")}</details>`
    : "";
  const parent = selected ? hidden("parent_id", selected.id) : "";
  return `<h2>${escapeHtml(m.folders)}</h2><ul class="lib-roots"><li>${link(undefined, m.allFiles)}</li><li>${link("none", m.noFolder)}</li></ul>${branch(null)}
<details><summary>${escapeHtml(selected ? m.newFolderIn(selected.name) : m.newFolder)}</summary>${form("create", `${parent}${nameInput()}`, m.createFolder)}</details>${change}`;
}
