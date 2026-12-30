/** English strings of the AI descriptions page; i18n-ai-vi.ts has the same entries. */

import type {
  AiAction,
  AiContent,
  AiItemState,
  AiJobReason,
  AiJobState,
  AiSkip,
} from "../library/ai-types.js";
import type { AiBlocker } from "../library/library-ai.js";

const content: Record<AiContent, string> = {
  details: "Name, type, length, project and your tags",
  prompt: "The prompt the file was made with",
  image: "The picture itself, for images",
};
const skipped: Record<AiSkip, (n: string) => string> = {
  done: (n) => `${n} done already by this model`,
  queued: (n) => `${n} already waiting in a job`,
  uncertain: (n) => `${n} sent before without an answer`,
  described_by_you: (n) => `${n} described by you`,
  excluded: (n) => `${n} in a project you keep out`,
  nothing_to_send: (n) => `${n} with nothing to send under these settings`,
  not_readable: (n) => `${n} that cannot be read from your bucket`,
  changed: (n) => `${n} changed since`,
  not_found: (n) => `${n} no longer in your library`,
};
const blocked: Record<AiBlocker, string> = {
  off: "AI descriptions are off. Turn them on above first.",
  search_off: "Search by meaning is off. Turn it on above first.",
  no_ledger: "This server keeps no usage records, so it cannot keep a budget.",
  no_key: "There is no saved key for this provider. Add one under Provider keys.",
  nothing_to_do: "There is no file to send.",
  price_unknown: "Nobody knows what this model costs. Choose another one.",
  over_monthly_budget: "This could cost more than is left this month.",
};
const states: Record<AiJobState, string> = {
  running: "Running",
  paused: "Paused",
  done: "Finished",
  canceled: "Canceled",
};
const reasons: Record<AiJobReason, string> = {
  you: "You stopped it.",
  turned_off: "AI descriptions were turned off.",
  settings_changed: "Your settings no longer allow what it was started with.",
  budget: "The next file did not fit in a budget.",
  unknown_price: "The price of this model is not known any more.",
  no_key: "There is no saved key for this provider.",
  key_refused: "The provider refused your key.",
  rate_limited: "The provider asked to wait. It goes on by itself.",
  unreachable: "Something it needs did not answer. It goes on by itself.",
  account_blocked: "This account is blocked.",
  no_ledger: "This server keeps no usage records.",
};
const items: Record<AiItemState, (n: string) => string> = {
  queued: (n) => `${n} waiting`,
  sending: (n) => `${n} being sent`,
  done: (n) => `${n} done`,
  failed: (n) => `${n} failed`,
  uncertain: (n) => `${n} without an answer (may have been charged)`,
  skipped: (n) => `${n} left out`,
  canceled: (n) => `${n} canceled`,
};
const actions: Record<AiAction, string> = {
  pause: "Pause",
  resume: "Go on",
  cancel: "Cancel",
  retry: "Try the rest again",
};

export const AI_EN = {
  title: "AI descriptions and search",
  link: "AI descriptions",
  lede: "An AI model can write a short description and tags for your files, so you find them by what they show, and can let you search by meaning. It is off until you turn it on.",
  back: "Back to the library",
  settings: "What you allow",
  settingsHelp: (host: string) =>
    `Files are sent only when you start a job, to ${host}, with the key you saved. Turning this off stops jobs under way.`,
  enabled: "Allow AI descriptions",
  model: "Model",
  noImages: "text only",
  content: "What may be sent",
  contents: content,
  language: "Write in",
  languages: { en: "English", vi: "Vietnamese" },
  budget: "Most per month, in USD",
  batch: "Most files per job",
  excluded: "Never send files of",
  save: "Save",
  noKey: "There is no saved key for this provider yet.",
  addKey: "Add a key",
  month: (spent: string, limit: string) => `${spent} of ${limit} used this month.`,
  monthUnknown: "This server keeps no usage records, so jobs cannot start.",
  describe: "Send files to the model",
  describeHelp: "Look first: a preview is free, and nothing is sent until you start.",
  oneFile: (name: string) => `Only this file: ${name}`,
  allFiles: "Choose from all files",
  kind: "Type",
  anyKind: "All types",
  project: "Project",
  anyProject: "All projects",
  limit: "Newest files, at most",
  again: "Also files this model has done already; they cost again",
  preview: "Preview",
  previewTitle: "Before you start",
  sends: (files: string, images: string, host: string) =>
    `Files to send to ${host}: ${files}, of which with their picture: ${images}.`,
  more: "More files match than one job takes; run another one afterwards.",
  estimate: (expected: string, highest: string) =>
    `Expected cost: about ${expected}. It cannot be more than ${highest}.`,
  rate: (day: string) => `Price list of ${day}`,
  sample: (name: string) => `Exactly what is sent for ${name}`,
  withPicture: "and the picture",
  skipped,
  blocked,
  maxUsd: "Stop at, in USD",
  start: "Start",
  jobs: "Jobs",
  noJobs: "No jobs yet.",
  states,
  reasons,
  items,
  actions,
  promptJob: "prompt library",
  upTo: (usd: string) => `up to ${usd}`,
  reload: "Jobs go on by themselves. Reload this page to see how far they are.",
  clear: "Take back what AI wrote",
  clearHelp:
    "Removes every description and tag a model wrote, and what was prepared for search by meaning. What you wrote or edited stays, and so do the costs.",
  clearButton: "Remove AI descriptions and tags",
  // On a file.
  description: "Description",
  descriptionHelp: "What you write here is never replaced by a model.",
  byModel: (model: string) => `Written by ${model}. It can be wrong; change it to make it yours.`,
  olderVersion: "It was written for another version of this file.",
  aiTags: (tags: string) => `Written by AI: ${tags}. Take out what is wrong.`,
  describeFile: "Describe with AI",
};

export type AiMessages = typeof AI_EN;
