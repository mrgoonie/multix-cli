/**
 * The library in a directory: `<id>.json` is the entry, `<id>.md` a readable
 * copy of it. Files are written through a handle on purpose: the run history
 * lists what a command made (and library sync may upload it), and a private
 * prompt library is not such an output.
 */

import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "../../core/errors.js";
import { parseEntry } from "../../prompts/normalize.js";
import type { PromptEntry } from "../../prompts/types.js";

export const DEFAULT_PROMPT_DIR = "prompts";
const FILE_RE = /^prm_[0-9a-f]{32}\.json$/;

async function write(target: string, content: string): Promise<void> {
  const temp = `${target}.${process.pid}.tmp`;
  const handle = await fs.promises.open(temp, "w", 0o600);
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
  await fs.promises.rename(temp, target);
}

/** A fence longer than any run of backticks inside. */
function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

export function entryMarkdown({ id, examples, recipe }: PromptEntry): string {
  const { source, facets } = recipe;
  const facts = [
    ["Id", id],
    ["Kind", `${recipe.kind} / ${recipe.modality}`],
    ["Styles", facets.styles.join(", ")],
    ["Use cases", facets.use_cases.join(", ")],
    ["Techniques", facets.techniques.join(", ")],
    ["Moods", facets.moods.join(", ")],
    ["Tags", recipe.tags.join(", ")],
    ["Source", [source.type, source.author, source.url].filter(Boolean).join(" · ")],
    ["Examples", examples.join(" ")],
  ].filter(([, value]) => value);
  const lines = [
    `# ${recipe.title.replace(/\s+/g, " ")}`,
    "",
    recipe.summary,
    "",
    ...facts.map(([name, value]) => `- ${name}: ${value}`),
  ];
  const style = Object.entries(recipe.style);
  if (style.length > 0) {
    lines.push("", "## Style", "");
    lines.push(...style.map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join(", ") : v}`));
  }
  if (recipe.variables.length > 0) {
    lines.push("", "## Variables", "");
    lines.push(
      ...recipe.variables.map(
        (v) => `- \`{${v.name}}\` ${v.description}${v.default ? ` (default: ${v.default})` : ""}`,
      ),
    );
  }
  for (const p of recipe.prompts) {
    lines.push("", `## Prompt: ${p.target}`, "", fenced(p.prompt));
    if (p.negative) lines.push("", "Negative:", "", fenced(p.negative));
    if (p.params) {
      lines.push("", ...Object.entries(p.params).map(([k, v]) => `- ${k}: ${v}`));
    }
  }
  if (recipe.source_prompt) {
    lines.push("", "## Prompt published by the source (unverified)", "");
    lines.push(fenced(recipe.source_prompt));
  }
  return `${lines.join("\n")}\n`;
}

export class LocalLibrary {
  readonly dir: string;

  constructor(dir = DEFAULT_PROMPT_DIR) {
    this.dir = path.resolve(dir);
  }

  pathOf(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  private files(): string[] {
    try {
      return fs.readdirSync(this.dir).filter((name) => FILE_RE.test(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private read(name: string): PromptEntry {
    const entry = parseEntry(JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8")));
    // The file name decides which files an edit or a removal touches.
    if (`${entry.id}.json` !== name) throw new ValidationError("The id does not match the file");
    return entry;
  }

  /** Every readable entry; files that are not one are reported, not fatal. */
  all(onBad: (name: string) => void = () => {}): PromptEntry[] {
    return this.files().flatMap((name) => {
      try {
        return [this.read(name)];
      } catch {
        onBad(name);
        return [];
      }
    });
  }

  /** By full id or a unique prefix of it. */
  get(id: string): PromptEntry {
    const wanted = id.startsWith("prm_") ? id : `prm_${id}`;
    const found = wanted.length >= 8 ? this.files().filter((name) => name.startsWith(wanted)) : [];
    if (found.length > 1) throw new ValidationError(`"${id}" matches ${found.length} entries`);
    if (!found[0]) throw new ValidationError(`No prompt "${id}" in ${this.dir}`);
    return this.read(found[0]);
  }

  async put(entry: PromptEntry): Promise<string> {
    await fs.promises.mkdir(this.dir, { recursive: true });
    const file = this.pathOf(entry.id);
    await write(file, `${JSON.stringify(entry, null, 2)}\n`);
    await write(file.replace(/json$/, "md"), entryMarkdown(entry));
    return file;
  }

  async remove(id: string): Promise<string> {
    const entry = this.get(id);
    const file = this.pathOf(entry.id);
    await fs.promises.rm(file.replace(/json$/, "md"), { force: true });
    await fs.promises.rm(file);
    return entry.id;
  }
}
