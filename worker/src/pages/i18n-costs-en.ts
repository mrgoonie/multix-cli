/** English strings about what the files of the library cost and take up. */

import type { CostGap } from "../library/cost-allocation.js";
import type { AlertMetric, CostGroup, CostWork, UnusedDoubt } from "../library/cost-types.js";

export const COSTS_EN = {
  title: "What your files cost",
  link: "Costs",
  lede: "Each run is paid once. Its cost is split between the files it made, however often you use them later.",
  back: "Back to the library",
  from: "From",
  to: "To (UTC)",
  by: "Show by",
  apply: "Show",
  groups: {
    project: "Project",
    asset: "File",
    media_type: "Kind of file",
    provider: "Provider",
    model: "Model",
  } as Record<CostGroup, string>,
  spent: "Spent",
  spentNothing: "No runs in this period",
  notKnown: "Not known",
  about: (usd: string) => `about ${usd}`,
  estimated: (usd: string) => `${usd} of it is estimated`,
  billed: "as the providers reported it",
  unknownRuns: "Runs of unknown cost",
  unknownRunsSub: "Not in the amounts, so you may have spent more",
  plus: (runs: string) => `+ ${runs} unknown`,
  space: "Space used",
  spaceMonth: (usd: string) => `about ${usd} a month`,
  spaceCheap: "less than $0.01 a month",
  spaceUnknown: "price not known",
  spaceHelp:
    "Storage is an estimate of its own and not part of what you spent. Free allowances and requests are not counted.",
  partial: (files: string) =>
    `This is not everything: the runs of ${files} file(s) are not in your usage records.`,
  cutOff: "This is not everything: there are too many runs. Choose a shorter period.",
  uploads: (files: string) =>
    `${files} file(s) were added without a run, so they cost nothing here.`,
  cost: "Cost",
  runs: "Runs",
  none: "None",
  rest: (groups: string) => `${groups} more`,
  gaps: {
    not_in_library: "Results that are not in the library",
    no_output: "Runs that made no file",
  } as Record<CostGap, string>,
  empty: "Nothing was made or stored in this period.",
  workTitle: "What it was spent on",
  work: {
    generation: "Making",
    editing: "Editing",
    enrichment: "Describing and transcribing",
    other: "Other runs",
  } as Record<CostWork, string>,
  prices: "Where the prices come from",
  priceKinds: { settled: "Reported or billed", estimated: "Estimated" },
  priceSources: { provider: "The provider", bill: "A bill you entered" } as Record<string, string>,
  priceDate: (date: string) => `prices of ${date}`,
  alerts: "Alerts",
  alertsHelp:
    "An alert tells you here and in Activity when a limit is passed. It never stops a run: use a budget for that.",
  budgets: "Set a budget",
  alertStates: { crossed: "Passed", ok: "OK", not_known: "Not known" },
  alertLine: (value: string, limit: string) => `${value} of ${limit}`,
  alertDays: (days: number) => `last ${days} days`,
  noAlerts: "No alerts yet.",
  newAlert: "New alert",
  name: "Name",
  metric: "What to watch",
  metrics: {
    spend_usd: "Money spent (USD)",
    unknown_runs: "Runs of unknown cost",
    storage_bytes: "Space used (GB)",
    storage_usd: "Price of the space a month (USD)",
    unused_bytes: "Space of unused files (GB)",
  } as Record<AlertMetric, string>,
  threshold: "Limit",
  days: "Days",
  project: "Project",
  allProjects: "All",
  create: "Create alert",
  remove: "Delete",
  unused: (days: number) => `Not used for ${days} days`,
  unusedHelp: "Not opened, downloaded or used in a run. Nothing is deleted by itself.",
  unusedSum: (files: string, size: string) => `${files} file(s), ${size}`,
  noUnused: "No file is known to be unused.",
  lastUsed: (day: string) => `last used ${day}`,
  neverUsed: (day: string) => `not used since ${day}`,
  doubts: {
    too_new: (n: string) => `${n} file(s) are not here long enough to tell.`,
    not_watched: (n: string, since: string) =>
      `${n} file(s) cannot be told yet: uses are recorded since ${since}.`,
    public: (n: string) =>
      `${n} file(s) cannot be told: your bucket is public, so anyone can open them without us knowing.`,
    disconnected: (n: string) => `${n} file(s) are in a bucket that is not connected.`,
  } as Record<UnusedDoubt, (n: string, since: string) => string>,
  rate: "Price of storage",
  rateHelp: (bucket: string) =>
    `What a GB costs per month in ${bucket}. Leave it empty for the provider's list price, where we know it.`,
  rateNow: {
    set: (usd: string) => `Used now: ${usd}, as you entered it.`,
    list_price: (usd: string, day: string) => `Used now: ${usd}, the list price of ${day}.`,
    unknown: () => "Not known, so there is no estimate.",
  },
  rateLabel: "USD per GB and month",
  save: "Save",
  fileCost: "What it cost",
  fileTotal: "To make it",
  fileOwn: (files: number) =>
    files > 1 ? `Its part of a run that made ${files} files` : "Its run",
  fileSources: (files: number) => `The ${files} file(s) it was made from`,
  fileEnrichment: "Describing it afterwards",
  fileShared:
    "Files made from the same source each contain its cost, so do not add these amounts up.",
  fileLost: (runs: number) => `${runs} run(s) are not in your usage records.`,
};

export type CostMessages = typeof COSTS_EN;
