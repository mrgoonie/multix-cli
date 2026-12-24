/**
 * References to files of a media library, the same text on every client:
 *
 *   multix://media/<id>          the file, in the version it has now
 *   multix://media/<id>@<n>      exactly that version
 *   @project/alias[@<n>]         the file with this alias in this project
 *   @prj_<id>/alias[@<n>]        the same, naming the project by id
 *
 * They are read only where a command takes a media file, never in prompts or
 * other text. Runtime-neutral: the server and the CLI both use it.
 */

export const MEDIA_REF_PREFIX = "multix://media/";
export const ALIAS_MAX_CHARS = 64;

const MEDIA_REF_RE = /^multix:\/\/media\/(med_[0-9a-f]{32})(?:@([1-9]\d{0,8}))?$/;
const ALIAS_REF_RE = /^@([^\s/@:]{1,128})\/([^\s/@:]{1,128})(?:@([1-9]\d{0,8}))?$/;

/** `version` null: the one the file has when the reference is resolved. */
export type MediaReference =
  | { type: "asset"; id: string; version: number | null }
  | { type: "alias"; project: string; alias: string; version: number | null };

/** Whether a value is meant as a reference, well-formed or not. */
export const looksLikeReference = (value: string): boolean =>
  value.startsWith("multix:") || value.startsWith("@");

/**
 * How projects and aliases are written in a reference: lower case, no
 * diacritics, anything but letters, digits, `_` and `.` turned into `-`. "Hero Shot" and
 * "hero-shot" are one handle. Empty when nothing is left.
 */
export function handleOf(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
}

export function parseMediaReference(value: string): MediaReference | null {
  const asset = MEDIA_REF_RE.exec(value);
  if (asset) {
    return { type: "asset", id: asset[1] as string, version: asset[2] ? Number(asset[2]) : null };
  }
  const named = ALIAS_REF_RE.exec(value);
  if (!named) return null;
  const [, project = "", rawAlias = "", version] = named;
  const alias = handleOf(rawAlias);
  if (!alias) return null;
  return { type: "alias", project, alias, version: version ? Number(version) : null };
}

/** The reference that always names this version of the file. */
export const pinnedReference = (id: string, version: number): string =>
  `${MEDIA_REF_PREFIX}${id}@${version}`;

export const aliasReference = (projectName: string, alias: string): string =>
  `@${handleOf(projectName)}/${alias}`;
