/** Projects and collections of the library page: links to list them, and small forms to manage them. */

import { escapeHtml } from "../http-responses.js";
import type { CollectionView, FolderView, ProjectView } from "../library/library-organiser.js";
import type { FilterInput } from "../library/organise-input.js";
import type { LibraryMessages } from "./i18n-library-en.js";
import { type Lang, messagesFor } from "./i18n.js";
import { folderOptions } from "./library-folders.js";
import { LIBRARY_PATH, type LibraryQuery, libraryHref, queryText } from "./library-query.js";
import { SHARES_PATH, shareForm } from "./library-shares.js";
import { CLEANUP_PATH, TRASH_PATH } from "./library-trash.js";
import { count } from "./usage-format.js";
import { hidden } from "./usage-shell.js";

/** Everything files can be sorted into. */
export interface LibraryPlaces {
  folders: FolderView[];
  projects: ProjectView[];
  collections: CollectionView[];
}

export interface PlacesContext extends LibraryPlaces {
  query: LibraryQuery;
  csrf: string;
  m: LibraryMessages;
  lang: Lang;
  /** The bucket has a public address; null without a bucket. */
  originalsPublic: boolean | null;
}

/** The project a filter names, by id or by name. */
export const projectOf = (projects: ProjectView[], value: string | undefined) =>
  projects.find(({ id, name }) => id === value || name.toLowerCase() === value?.toLowerCase());

/** A form that manages a project or a collection and comes back to `query`. */
function placeForm(
  ctx: PlacesContext,
  place: "projects" | "collections",
  intent: string,
  body: string,
  button: string,
  query: LibraryQuery = ctx.query,
): string {
  const style = intent === "delete" ? "danger" : "secondary";
  const back = queryText({ ...query, cursor: undefined, file: undefined });
  return `<form method="post" action="${LIBRARY_PATH}/${place}" class="lib-fields">${hidden("csrf", ctx.csrf)}${hidden("back", back)}${hidden("intent", intent)}${body}<button class="btn small ${style}">${escapeHtml(button)}</button></form>`;
}
const nameInput = (label: string, value = "") =>
  `<label>${escapeHtml(label)}<input type="text" name="name" value="${escapeHtml(value)}" maxlength="80" required></label>`;

function placeLink(
  { query }: PlacesContext,
  filter: LibraryQuery["filter"],
  here: boolean,
  name: string,
  note: string,
): string {
  const href = libraryHref(query, {
    filter: { ...query.filter, ...filter },
    cursor: undefined,
    file: undefined,
    editing: undefined,
  });
  return `<li><a href="${escapeHtml(href)}"${here ? ' aria-current="page"' : ""}><span>${escapeHtml(name)}</span><small class="muted">${escapeHtml(note)}</small></a></li>`;
}

export function projectList(ctx: PlacesContext): string {
  const { projects, query, m } = ctx;
  const wanted = query.filter.project;
  const current = projectOf(projects, wanted);
  const links = projects.map((project) => {
    const here = project === current;
    // Selecting the current one again takes the filter away.
    const filter = { project: here ? undefined : project.id };
    return placeLink(ctx, filter, here, project.name, count(project.files));
  });
  if (projects.length > 0) {
    const here = wanted === "none";
    links.push(placeLink(ctx, { project: here ? undefined : "none" }, here, m.noProject, ""));
  }
  const change = current
    ? `<details><summary>${escapeHtml(m.changePlace(current.name))}</summary>${placeForm(ctx, "projects", "rename", `${hidden("project_id", current.id)}${nameInput(m.projectName, current.name)}`, m.rename)}<p class="muted"><small>${escapeHtml(m.deleteProjectHelp)}</small></p>${placeForm(ctx, "projects", "delete", hidden("project_id", current.id), m.deleteProject)}</details>`
    : "";
  return `<h2>${escapeHtml(m.projects)}</h2><ul>${links.join("")}</ul>
<details><summary>${escapeHtml(m.newProject)}</summary>${placeForm(ctx, "projects", "create", nameInput(m.projectName), m.createProject)}</details>${change}`;
}

export function collectionList(ctx: PlacesContext): string {
  const { collections, query, m } = ctx;
  const current = collections.find(({ id }) => id === query.filter.collection_id);
  const links = collections.map((collection) => {
    const here = collection === current;
    const filter = { collection_id: here ? undefined : collection.id };
    const note = collection.files === null ? m.smart : count(collection.files);
    return placeLink(ctx, filter, here, collection.name, note);
  });
  const change = current
    ? `<details><summary>${escapeHtml(m.changePlace(current.name))}</summary>${placeForm(ctx, "collections", "rename", `${hidden("collection_id", current.id)}${nameInput(m.collectionName, current.name)}`, m.rename)}<p class="muted"><small>${escapeHtml(m.deleteCollectionHelp)}</small></p>${placeForm(ctx, "collections", "delete", hidden("collection_id", current.id), m.deleteCollection)}</details>`
    : "";
  return `<h2>${escapeHtml(m.collections)}</h2><ul>${links.join("")}</ul>
<details><summary>${escapeHtml(m.newCollection)}</summary><p class="muted"><small>${escapeHtml(m.newCollectionHelp)}</small></p>${placeForm(ctx, "collections", "create", nameInput(m.collectionName), m.createCollection)}</details>${change}${current && ctx.originalsPublic !== null ? shareForm({ collection: current, title: current.name }, ctx) : ""}
<h2>${escapeHtml(messagesFor(ctx.lang).share.title)}</h2><ul><li><a href="${SHARES_PATH}">${escapeHtml(messagesFor(ctx.lang).share.manage)}</a></li></ul>
<h2>${escapeHtml(messagesFor(ctx.lang).trash.section)}</h2><ul><li><a href="${TRASH_PATH}">${escapeHtml(messagesFor(ctx.lang).trash.title)}</a></li><li><a href="${CLEANUP_PATH}">${escapeHtml(messagesFor(ctx.lang).trash.cleanupLink)}</a></li></ul>`;
}

/** A filter in words: `Type: Images · Review: Approved`. */
function filterText(filter: FilterInput, places: LibraryPlaces, m: LibraryMessages): string {
  const label = m.filterNames;
  const named: Partial<Record<string, Record<string, string>>> = {
    kind: m.kinds,
    source: m.sources,
    color: m.colors,
    review: { ...m.reviews, none: m.notReviewed },
    favorite: { true: m.yes, false: m.no },
    cost: m.knowledge,
    used: m.knowledge,
    folder_id: { none: m.noFolder, ...Object.fromEntries(folderOptions(places.folders)) },
    project: {
      none: m.noProject,
      ...Object.fromEntries(places.projects.map((p) => [p.id, p.name])),
    },
  };
  return Object.entries(filter)
    .map(([name, value]) => {
      const text = Array.isArray(value) ? value.join(", ") : String(value);
      return `${label[name as keyof typeof label] ?? name}: ${named[name]?.[text] ?? text}`;
    })
    .join(" · ");
}

/** A stored filter as the page's own filters. */
function asQuery(filter: FilterInput): LibraryQuery["filter"] {
  return Object.fromEntries(Object.entries(filter).map(([name, value]) => [name, String(value)]));
}

/**
 * About smart collections, above the files: what the open one collects, a form
 * to change its filters, or a form to keep the filters in use as a new one.
 */
export function smartPanel(ctx: PlacesContext): string {
  const { collections, query, m } = ctx;
  const { collection_id: open, ...filter } = query.filter;
  const editing = collections.find(({ id }) => id === query.editing);
  if (editing) {
    const cancel = libraryHref({ filter: { collection_id: editing.id }, view: query.view });
    const ready = Object.keys(filter).length > 0;
    const save = ready
      ? placeForm(ctx, "collections", "filter", hidden("collection_id", editing.id), m.saveFilters)
      : "";
    return `<div class="lib-smart"><p>${escapeHtml(m.editingFilters(editing.name))}</p><div class="row">${save}<a class="btn secondary small" href="${escapeHtml(cancel)}">${escapeHtml(m.cancel)}</a></div></div>`;
  }
  const collection = collections.find(({ id }) => id === open);
  if (collection?.filter) {
    const change = libraryHref({
      filter: asQuery(collection.filter),
      view: query.view,
      editing: collection.id,
    });
    const problem = collection.filter_problem
      ? `<p class="unknown">${escapeHtml(m.filterProblem)}</p>`
      : "";
    return `<div class="lib-smart"><p>${escapeHtml(m.smartHelp)} <strong>${escapeHtml(filterText(collection.filter, ctx, m))}</strong></p>${problem}<a class="btn secondary small" href="${escapeHtml(change)}">${escapeHtml(m.changeFilters)}</a></div>`;
  }
  if (open || Object.keys(filter).length === 0) return "";
  return `<details class="lib-smart"><summary>${escapeHtml(m.keepFilters)}</summary><p class="muted"><small>${escapeHtml(m.keepFiltersHelp)}</small></p>${placeForm(ctx, "collections", "create-smart", nameInput(m.collectionName), m.createCollection)}</details>`;
}
