/** The file filters of `multix library list`, which smart collections are made of as well. */

import type { Command } from "commander";

export interface FilterOptions {
  search?: string;
  kind?: string;
  source?: string;
  provider?: string;
  model?: string;
  project?: string;
  favorite?: boolean;
  minRating?: string;
  color?: string;
  review?: string;
  tags?: string;
  folder?: string;
  cost?: string;
  minCost?: string;
  maxCost?: string;
  used?: string;
  from?: string;
  to?: string;
  job?: string;
}

export const addFilterOptions = (command: Command): Command =>
  addPlaceOptions(
    command.option(
      "-q, --search <words>",
      "Words in the file name, tags, description, model, command or project",
    ),
  );

/** Every filter but the words to search for. */
export function addPlaceOptions(command: Command): Command {
  return command
    .option("--kind <kind>", "image, video, audio, document, model (3D) or other")
    .option("--source <source>", "generated, synced or uploaded")
    .option("--provider <name>", "Provider that made the file")
    .option("--model <name>", "Model that made the file")
    .option("--project <project>", "Project id or name; none: in no project")
    .option("--favorite", "Only favorites")
    .option("--min-rating <1-5>", "This rating or higher")
    .option("--color <color>", "red, orange, yellow, green, blue, purple or gray")
    .option("--review <state>", "needs_review, approved, rejected or none")
    .option("--tags <a,b>", "Files with all of these tags")
    .option("--folder <id>", "Files directly in this folder; none: in no folder")
    .option("--cost <state>", "known or unknown: the cost of the run that made the file")
    .option("--min-cost <usd>", "Known cost of the run, at least")
    .option("--max-cost <usd>", "Known cost of the run, at most")
    .option("--used <state>", "known: opened or downloaded; unknown: no use on record")
    .option("--from <date>", "Created on or after this UTC date, such as 2026-01-31")
    .option("--to <date>", "Created on or before this UTC date")
    .option("--job <id>", "Files of one server job");
}

/** The options in the words of the API, without the ones that were not given. */
export function filterFields(opts: FilterOptions): Record<string, string> {
  const fields: Record<string, string | undefined> = {
    q: opts.search,
    kind: opts.kind,
    source: opts.source,
    provider: opts.provider,
    model: opts.model,
    project: opts.project,
    favorite: opts.favorite ? "true" : undefined,
    min_rating: opts.minRating,
    color: opts.color,
    review: opts.review,
    tags: opts.tags,
    folder_id: opts.folder,
    cost: opts.cost,
    min_cost_usd: opts.minCost,
    max_cost_usd: opts.maxCost,
    used: opts.used,
    from: opts.from,
    to: opts.to,
    job_id: opts.job,
  };
  return Object.fromEntries(
    Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}
