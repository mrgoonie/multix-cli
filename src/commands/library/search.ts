/**
 * `multix library search` and `library similar`: files by what they are about.
 * `search` sends its text to the AI provider the owner turned on for it;
 * without that, the server answers with a search by words. `library list -q`
 * and `similar` send nothing.
 */

import type { Command } from "commander";
import { type FilterOptions, addPlaceOptions, filterFields } from "./filter-options.js";
import { type ServerOptions, URL_OPTION, assetLine, connect, print } from "./library-client.js";

interface SearchOptions extends ServerOptions, FilterOptions {
  collection?: string;
  limit?: string;
}

const percent = (score: number | null): string =>
  score === null ? "" : `  (closeness ${score.toFixed(2)})`;

async function search(query: string[], opts: SearchOptions): Promise<void> {
  const answer = await connect(opts, "library:ai").ai.search({
    ...filterFields(opts),
    q: query.join(" "),
    collection_id: opts.collection,
    limit: opts.limit,
  });
  const { fallback, results } = answer;
  print(answer, [
    ...(fallback
      ? [
          `Searched by words, not by meaning: ${fallback.reason.replaceAll("_", " ")}${fallback.detail ? ` (${fallback.detail})` : ""}.`,
        ]
      : []),
    ...(results.length
      ? results.map(({ asset, score }) => `${assetLine(asset)}${percent(score)}`)
      : ["No files."]),
    ...(!fallback && answer.not_compared
      ? [
          `${answer.not_compared} file(s) could not be compared: multix library ai start --work embed`,
        ]
      : []),
  ]);
}

async function similar(id: string, opts: ServerOptions & { limit?: string }): Promise<void> {
  const answer = await connect(opts, "library:read").similar(id, opts.limit);
  const problems: Record<string, string> = {
    off: "Similar files need search by meaning, which is off: multix library ai settings",
    not_prepared: `This file is not prepared yet: multix library ai preview ${answer.id} --work embed`,
  };
  print(answer, [
    ...(answer.copies.length
      ? ["The same content:", ...answer.copies.map((asset) => `  ${assetLine(asset)}`)]
      : []),
    ...(answer.problem
      ? [problems[answer.problem] ?? answer.problem]
      : answer.similar.length
        ? [
            "Similar, best first (a guess):",
            ...answer.similar.map(({ asset, score }) => `  ${assetLine(asset)}${percent(score)}`),
          ]
        : ["No similar files."]),
  ]);
}

export function registerSearchCommands(library: Command): void {
  addPlaceOptions(
    library
      .command("search <text...>")
      .description(
        "Find files by meaning, in any language; sends the text to your AI provider and needs an API key with the library:ai scope. Off until you turn it on: library ai settings",
      )
      .option(...URL_OPTION)
      .option("--collection <id>", "Files of this collection"),
  )
    .option("--limit <n>", "The most files, 1-50 (default 10)")
    .action(search);
  library
    .command("similar <id>")
    .description("Show files like this one, and files with the very same content; sends nothing")
    .option(...URL_OPTION)
    .option("--limit <n>", "The most similar files, 1-50 (default 10)")
    .action(similar);
}
