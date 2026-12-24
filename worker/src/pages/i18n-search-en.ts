/** English strings of the pages that find files by meaning; i18n-search-vi.ts has the same entries. */

import type { SearchFallback } from "../library/ai-search.js";

const fallback: Record<SearchFallback, string> = {
  off: "Search by meaning is off, so this looked for the words only.",
  not_prepared: "No file is prepared for search by meaning yet, so this looked for the words only.",
  no_ledger: "This server keeps no usage records, so this looked for the words only.",
  no_key: "There is no saved key for the provider, so this looked for the words only.",
  key_refused: "The provider refused your key, so this looked for the words only.",
  account_blocked: "This account is blocked, so this looked for the words only.",
  price_unknown: "Nobody knows what this model costs, so this looked for the words only.",
  budget: "This did not fit in a budget, so this looked for the words only.",
  rate_limited: "The provider asked to wait, so this looked for the words only.",
  unreachable: "The provider did not answer, so this looked for the words only.",
};

export const SEARCH_EN = {
  title: "Search by meaning",
  link: "Search by meaning",
  lede: "Describe what you are looking for in your own words, in any language.",
  back: "Back to the library",
  query: "What are you looking for?",
  example: "a calm evening by the sea",
  go: "Search",
  sendsTo: (host: string) =>
    `What you type is sent to ${host} and costs a tiny part of a cent, within your monthly limit.`,
  offTitle: "Search by meaning is off",
  offHelp: "Until you turn it on, this looks for your words only, and nothing is sent.",
  turnOn: "Turn it on",
  coverage: (prepared: string, files: string) =>
    `${prepared} of ${files} files can be found by meaning.`,
  prepare: "Prepare files",
  fallback,
  results: "Results",
  resultsHelp: "The best first. Check that it is the file you mean before you use it.",
  allWords: "has all your words",
  close: "close in meaning",
  none: "No file fits.",
  // Files like another one.
  similarLink: "Similar files",
  similarTitle: (name: string) => `Files like ${name}`,
  similarLede: "Found within your library; nothing is sent.",
  copies: "The same content",
  copiesHelp: "These files have the very same content.",
  similar: "Similar",
  similarHelp: "A guess from what is known about the files, the most similar first.",
  noSimilar: "There is no other file to compare with.",
  problems: {
    off: "Similar files need search by meaning, which is off.",
    not_prepared: "This file is not prepared for search by meaning yet.",
  },
  // On the settings page.
  allow: "Allow search by meaning",
  allowHelp:
    "Sends the details you allow as text, never the picture, when you prepare files, and what you type when you search. Turning it or AI descriptions off, or allowing less text, deletes what was prepared.",
  model: "Model for search",
  modelHelp: "with another one, files have to be prepared again.",
  what: "What to do",
  works: { describe: "Write descriptions and tags", embed: "Prepare for search by meaning" },
};

export type SearchMessages = typeof SEARCH_EN;
