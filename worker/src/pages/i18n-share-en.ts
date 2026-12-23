/** English strings about public links: the page visitors see and the dashboard's part. */

import type { ShareState } from "../library/share-types.js";

export const SHARE_EN = {
  /** What visitors see. */
  visit: {
    count: (n: number) => (n === 1 ? "1 file" : `${n} files`),
    download: "Download",
    downloadName: (name: string) => `Download ${name}`,
    unavailable: "This file cannot be opened right now.",
    empty: "There are no files here at the moment.",
    previous: "Newer files",
    next: "Older files",
    lockedTitle: "Password needed",
    lockedBody: "Whoever sent you this link can tell you the password.",
    password: "Password",
    unlock: "Open",
    wrong: "That is not the password. Try again.",
    busy: (minutes: number) =>
      `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    goneTitle: "This link does not work",
    goneBody: "It may have expired or been turned off. Ask whoever sent it to you for a new one.",
  },
  title: "Public links",
  lede: "Everyone who has a link can open its files, without signing in, until it ends or you turn it off.",
  manage: "Public links",
  share: "Share with a link",
  shareCollection: (name: string) => `Share ${name} with a link`,
  heading: "Title visitors see",
  expires: "Works for",
  expiry: [
    ["86400", "1 day"],
    ["604800", "7 days"],
    ["2592000", "30 days"],
    ["31536000", "1 year"],
    ["", "Until I turn it off"],
  ] as [string, string][],
  password: "Password (optional)",
  passwordHelp: (min: number) => `At least ${min} characters. Send it separately from the link.`,
  liveFile: "Always show the current version",
  liveCollection: "Also show files I add later",
  create: "Create link",
  seen: "Visitors see the files, their names and sizes. They never see prompts, costs, tags or your bucket.",
  originalsPublic:
    "Your bucket also has a public address. Whoever knows the address of a file there can open it without this link, even after you turn the link off.",
  createdTitle: "Your link is ready",
  createdBody: "Copy it now: for your safety it is not shown again.",
  link: "Public link",
  none: "You have no public links. Open a file or a collection in your library to share it.",
  toLibrary: "Back to the library",
  states: { active: "Works", expired: "Expired", revoked: "Turned off" } as Record<
    ShareState,
    string
  >,
  oneFile: "File",
  collection: "Collection",
  files: (n: string) => (n === "1" ? "1 file" : `${n} files`),
  follows: "Always up to date",
  hasPassword: "With password",
  until: (time: string) => `Until ${time}`,
  noEnd: "No end date",
  made: (time: string) => `Created ${time}`,
  revoke: "Turn off",
  revokeName: (title: string) => `Turn off the link ${title}`,
};

export type ShareMessages = typeof SHARE_EN;
