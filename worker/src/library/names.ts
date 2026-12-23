/** Ids and names of the things files are sorted into: folders, projects and collections. */

export const newId = (prefix: string): string =>
  `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;

/** Names that differ only in case are the same name; accents count. */
export const nameKey = (name: string): string => name.normalize("NFC").toLowerCase();
