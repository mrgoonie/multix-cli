/**
 * multix fish dictionaries list|get|versions|create|publish — Fish Audio
 * pronunciation dictionaries, managed through the public API. Reads are free.
 * `create` makes an empty dictionary; `publish` sends a complete, immutable
 * rule list as a new version and needs --expected-latest (the version id you
 * believe is current, or `none` for the first): if someone published in the
 * meantime Fish answers 409, which is reported as a conflict and never
 * re-sent. Use a published version in TTS with `fish tts --dictionary id@version`.
 * Docs: https://docs.fish.audio/developer-guide/core-features/fine-grained-control/pronunciation-dictionaries
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { run } from "../../../agent/run-state.js";
import { ValidationError } from "../../../core/errors.js";
import { requireFishKey } from "../client.js";
import {
  type FishDictionary,
  type FishDictionaryVersion,
  type FishPage,
  MAX_DICTIONARY_PAGE_SIZE,
  createFishDictionary,
  fishDictionaryId,
  getFishDictionary,
  getFishDictionaryVersion,
  listFishDictionaries,
  listFishDictionaryVersions,
  publishFishDictionaryVersion,
  versionRulesFromJson,
} from "../dictionaries-client.js";

/** 5000 rules of at most 256 + 1024 characters fit well inside this. */
const MAX_RULES_FILE_BYTES = 16 * 1024 * 1024;

function dictLine(d: FishDictionary): string {
  const latest = d.latest_version_id
    ? `latest ${d.latest_version_id}, ${d.item_count} rules`
    : "not published yet";
  return `${d.id}  ${d.name || "(unnamed)"}  (${latest})`;
}

function versionLine(v: FishDictionaryVersion): string {
  const n = v.version_number === null ? "" : `V${v.version_number}  `;
  const diff = `+${v.added_count} -${v.removed_count} ~${v.changed_count}`;
  return `${v.id}  ${n}${v.item_count} rules (${diff})${v.description ? `  ${v.description}` : ""}${v.created_at ? `  ${v.created_at}` : ""}`;
}

function pageSize(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_DICTIONARY_PAGE_SIZE) {
    throw new ValidationError(
      `--page-size must be a whole number from 1 to ${MAX_DICTIONARY_PAGE_SIZE}`,
    );
  }
  return n;
}

function printPage<T>(p: FishPage<T>, line: (item: T) => string, empty: string): void {
  if (run.json) {
    console.log(JSON.stringify(p));
    return;
  }
  if (p.items.length === 0) console.log(empty);
  for (const item of p.items) console.log(line(item));
  if (p.has_more && p.next_cursor) console.log(`... more with --cursor ${p.next_cursor}`);
}

function readRulesFile(file: string) {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new ValidationError(`--rules-file not found: ${file}`);
  }
  if (fs.statSync(resolved).size > MAX_RULES_FILE_BYTES) {
    throw new ValidationError(`--rules-file is larger than ${MAX_RULES_FILE_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, "utf8").replace(/^﻿/, ""));
  } catch {
    throw new ValidationError("--rules-file must be JSON");
  }
  return versionRulesFromJson(parsed);
}

export function registerFishDictionariesCommand(parent: Command): void {
  const dicts = parent
    .command("dictionaries")
    .description("Create, read and publish Fish Audio pronunciation dictionaries");

  dicts
    .command("list")
    .description("List your team's pronunciation dictionaries, newest updated first")
    .option("--page-size <n>", `Results per page, 1 to ${MAX_DICTIONARY_PAGE_SIZE}`, "30")
    .option("--cursor <cursor>", "Cursor for the next page (from the previous page)")
    .action(async (opts: { pageSize: string; cursor?: string }) => {
      const p = await listFishDictionaries({
        apiKey: requireFishKey(),
        pageSize: pageSize(opts.pageSize),
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      });
      printPage(p, dictLine, "No pronunciation dictionaries yet.");
    });

  dicts
    .command("get <id>")
    .description("Show a dictionary, or one published version with its rules (--version-id)")
    .option("--version-id <version-id>", "Show this published version and its rules")
    .action(async (id: string, opts: { versionId?: string }) => {
      const apiKey = requireFishKey();
      if (opts.versionId) {
        const v = await getFishDictionaryVersion({ apiKey, id, version: opts.versionId });
        if (run.json) {
          console.log(JSON.stringify(v));
          return;
        }
        console.log(versionLine(v));
        for (const r of v.items ?? []) {
          console.log(
            `  ${r.key} -> ${r.value}  (${r.type ?? "phoneme"}${r.case_sensitive ? ", case-sensitive" : ""})`,
          );
        }
        return;
      }
      const d = await getFishDictionary({ apiKey, id });
      console.log(run.json ? JSON.stringify(d) : dictLine(d));
    });

  dicts
    .command("versions <id>")
    .description("List a dictionary's published versions, newest first")
    .option("--page-size <n>", `Results per page, 1 to ${MAX_DICTIONARY_PAGE_SIZE}`, "30")
    .option("--cursor <cursor>", "Cursor for the next page (from the previous page)")
    .action(async (id: string, opts: { pageSize: string; cursor?: string }) => {
      const p = await listFishDictionaryVersions({
        apiKey: requireFishKey(),
        id,
        pageSize: pageSize(opts.pageSize),
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      });
      printPage(p, versionLine, "No published versions yet.");
    });

  dicts
    .command("create")
    .description("Create an empty pronunciation dictionary (publish rules with `publish`)")
    .requiredOption("--name <name>", "Display name, 1 to 128 characters")
    .option("--description <text>", "Description, up to 1024 characters")
    .action(async (opts: { name: string; description?: string }) => {
      const d = await createFishDictionary({
        apiKey: requireFishKey(),
        name: opts.name,
        ...(opts.description !== undefined ? { description: opts.description } : {}),
      });
      run.data = { created: d.id };
      console.log(run.json ? JSON.stringify(d) : `Created dictionary ${dictLine(d)}`);
    });

  dicts
    .command("publish <id>")
    .description(
      "Publish a new immutable version with the complete rule list; refused with a conflict if --expected-latest is stale",
    )
    .requiredOption(
      "--rules-file <path>",
      'JSON rules: [{"key","value","type"?: "phoneme"|"alias","case_sensitive"?}] or {"items": [...]}; every rule the version should hold',
    )
    .requiredOption(
      "--expected-latest <version-id>",
      "The latest version id you based the rules on (latest_version_id from `get`), or none for the first version",
    )
    .option("--description <text>", "Version note, up to 1024 characters")
    .action(
      async (
        rawId: string,
        opts: { rulesFile: string; expectedLatest: string; description?: string },
      ) => {
        const id = fishDictionaryId(rawId);
        const expected =
          opts.expectedLatest.trim().toLowerCase() === "none"
            ? null
            : fishDictionaryId(opts.expectedLatest, "dictionary version");
        const rules = readRulesFile(opts.rulesFile);
        run.data = { dictionary: id, expected_latest_version_id: expected, rules: rules.length };
        const v = await publishFishDictionaryVersion({
          apiKey: requireFishKey(),
          id,
          expectedLatestVersionId: expected,
          rules,
          ...(opts.description !== undefined ? { description: opts.description } : {}),
        });
        const { items: _items, ...summary } = v;
        const result = { ...summary, tts_reference: `${id}@${v.id}` };
        run.data = result;
        console.log(
          run.json
            ? JSON.stringify(result)
            : `Published ${versionLine(v)}\nUse it with: multix fish tts --dictionary ${id}@${v.id}`,
        );
      },
    );
}
