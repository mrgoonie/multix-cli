/** English strings of the backups page; i18n-backups-vi.ts has the same entries. */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Such as "3 hours". */
function age(seconds: number): string {
  if (seconds < 5400) return plural(Math.max(1, Math.round(seconds / 60)), "minute");
  if (seconds < 172_800) return plural(Math.round(seconds / 3600), "hour");
  return plural(Math.round(seconds / 86_400), "day");
}

export const BACKUPS_EN = {
  title: "Backups of your library",
  link: "Backups",
  lede: "An encrypted copy of what your library knows: projects, folders, versions, tags, aliases and how files were made.",
  back: "Back to the library",
  age,
  newest: (old: string) => `The newest backup is ${old} old. Later changes are not in it.`,
  none: "No backup yet.",
  noKey: "Backups are encrypted with a recovery key. Create it once, before the first backup.",
  createKey: "Create recovery key",
  newKey: "Your recovery key",
  newKeyHelp:
    "Save it now, away from this server, such as in a password manager. It is shown only this once, and without it nobody can read your backups.",
  haveKey: "I have a key from another server",
  otherKey: "Use another key",
  otherKeyHelp:
    "New backups use the new key. Earlier ones still need the key they were made with, so keep it.",
  replaceNew: "Replace with a new key",
  key: "Recovery key",
  useKey: "Use this key",
  scope: "What to back up",
  everything: "The whole library",
  create: "Back up now",
  filesHelp:
    "Your media files are not in a backup. They stay in your bucket, so keep a copy of them too:",
  saveBoth: "Save a backup and its files on your computer",
  list: "Backups in your bucket",
  made: "Made",
  size: "Size",
  state: "State",
  actions: "Actions",
  complete: "Complete",
  incomplete: "Cut off",
  restoreThis: "Restore",
  remove: "Delete",
  more: "There are more backups than this page can list.",
  restore: "Restore a backup",
  restoreHelp:
    "Adds what is not in your library and changes nothing that is. You can repeat it safely.",
  backup: "Backup",
  savedKey: "Empty: the key saved here",
  where: "Its media files are",
  places: {
    "": "in the same bucket as now",
    connected: "copied, or will be, to the bucket connected now",
    keep: "still in their old bucket; leave them there",
  },
  elsewhere: "The backup was copied from another server",
  id: "Name of the backup (bkp_…)",
  path: "Its folder in this bucket",
  fromComputer: "From a folder on your computer, use this command:",
  check: "Only check it",
  start: "Restore",
  checked: "This backup can be restored",
  checkedLine: (files: string, size: string, old: string) =>
    `${files} files (${size}), ${old} old. Every part of it was read.`,
  checkedPlaces: {
    same: "in the connected bucket",
    connected: "will be looked for in the connected bucket",
    keep: "stay where they are",
    unknown: "choose where they are now before you restore",
  },
  restores: "Last restores",
  noRestores: "Nothing was restored here yet.",
  states: { checking: "Looking for files", complete: "Complete", partial: "Incomplete" },
  fromBackup: (old: string) => `From a backup that was ${old} old`,
  took: (time: string) => `took ${time}`,
  records: (added: number, there: number) => `${added} records added, ${there} already there`,
  files: {
    waiting: "still to look for",
    ok: "verified",
    size_only: "with the right size",
    missing: "missing",
    different: "different",
    disconnected: "in a bucket that is not connected",
  },
  renamed: (n: number) => `${plural(n, "name")} changed, because it was taken`,
  aliases: (n: number) => `${plural(n, "alias", "aliases")} left out, because another file has it`,
  conflicts: (n: number) =>
    `${plural(n, "version")} not restored, because your library has another file there`,
  sendMissing: "To send missing files from your computer, repeat the restore there:",
  again: "Look again",
};
export type BackupMessages = typeof BACKUPS_EN;
