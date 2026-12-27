/** Offline human review of saved workflow outputs. Only the review/ directory is for reviewers. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ValidationError } from "../../core/errors.js";
import { MAX_FRAMES } from "./media-frames.js";
import { composeSheet } from "./media-sheet.js";
import { assertLocalPath } from "./media-source.js";

const text = z
  .string()
  .min(1)
  .refine((s) => s.trim().length > 0);
const count = z.number().int().positive();
const amount = z.number().finite().nonnegative();
const attempt = z
  .object({
    prompt: text,
    resolution: text,
    provider: text,
    model: text,
    version: text,
    attempt: count,
    seed: z.union([z.number().int().safe(), text]).nullish(),
    elapsed_ms: amount,
    actual_usd: amount.nullish().default(null),
    file: text.optional(),
    error: text.optional(),
  })
  .strict();
const manifest = z
  .object({
    attempts: z
      .array(attempt.refine((a) => !!a.file !== !!a.error, "Set exactly one of file or error"))
      .min(1)
      .max(MAX_FRAMES),
  })
  .strict();
const key = z.object({
  schema: z.literal("multix.media-blind/v1"),
  seed: text,
  attempts: z
    .array(attempt.extend({ id: text.nullable(), sha256: text.nullable() }))
    .min(1)
    .max(MAX_FRAMES),
});
const rating = count.max(5);
const scores = z
  .object({
    review_id: text,
    scores: z
      .array(
        z
          .object({
            id: text,
            composition: rating,
            prompt_adherence: rating,
            identity: rating,
            texture: rating,
            accepted: z.boolean(),
          })
          .strict(),
      )
      .max(MAX_FRAMES),
  })
  .strict();

function read<T extends z.ZodTypeAny>(file: string, schema: T): z.output<T> {
  assertLocalPath(file);
  let data: unknown;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 4 * 1024 * 1024) throw new Error();
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new ValidationError("Expected a local JSON file up to 4 MiB");
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ValidationError(`Invalid ${issue?.path.join(".") || "JSON"}: ${issue?.message}`);
  }
  return parsed.data;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Attempt = z.output<typeof attempt>;
const comparison = (a: Attempt) => [a.prompt, a.resolution];
const variant = (a: Attempt) => [...comparison(a), a.provider, a.model, a.version];

function groups<T>(list: T[], by: (a: T) => string[]) {
  const rows = new Map<string, T[]>();
  for (const item of list) {
    const id = JSON.stringify(by(item));
    const group = rows.get(id);
    if (group) group.push(item);
    else rows.set(id, [item]);
  }
  return [...rows.values()];
}

export async function prepareBlind(
  file: string,
  destination: string,
  seed: string,
  signal?: AbortSignal,
) {
  const { attempts } = read(file, manifest);
  if (!seed.trim()) throw new ValidationError("Provide a non-empty shuffle seed");
  if (groups(attempts, (a) => [...variant(a), String(a.attempt)]).length !== attempts.length)
    throw new ValidationError("Duplicate attempt number within one model and comparison");
  assertLocalPath(destination);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  if (fs.lstatSync(destination, { throwIfNoEntry: false }))
    throw new ValidationError("Use a new --output-dir so earlier scores stay intact");
  fs.mkdirSync(destination, { mode: 0o700 });
  const outDir = fs.realpathSync.native(destination);
  const review = path.join(outDir, "review");
  const rows: z.output<typeof key>["attempts"] = [];
  const ids: string[] = [];
  try {
    fs.mkdirSync(review);
    for (const [i, group] of groups(attempts, comparison).entries()) {
      const successful = group.filter((a) => !!a.file);
      for (const a of group) if (a.error) rows.push({ ...a, id: null, sha256: null });
      if (!successful.length) continue;
      // Sort by seeded pseudorandom bytes, independent of path and model names.
      const ordered = successful
        .map((a, j) => ({ a, order: digest([seed, i, j]) }))
        .sort((a, b) => (a.order < b.order ? -1 : 1));
      const paths = ordered.map(({ a }) => {
        const image = a.file as string;
        assertLocalPath(image);
        // Let composeSheet resolve symlinks before any ".." components.
        return path.isAbsolute(image) ? image : `${path.dirname(file)}${path.sep}${image}`;
      });
      const columns = Math.ceil(Math.sqrt(paths.length));
      const stage = fs.mkdtempSync(path.join(outDir, ".private-"));
      const { tiles } = await composeSheet(paths, {
        outDir: stage,
        columns,
        rows: Math.ceil(paths.length / columns),
        numbered: true,
        tileWidth: 512,
        tileHeight: 512,
        signal,
        timeoutMs: 300_000,
      });
      fs.renameSync(path.join(stage, "review.png"), path.join(review, `${i + 1}.png`));
      fs.rmSync(stage, { recursive: true });
      for (const [j, { a }] of ordered.entries()) {
        const id = `${i + 1}.${j + 1}`;
        ids.push(id);
        rows.push({ ...a, id, sha256: tiles[j]?.sha256 ?? null });
      }
    }
    const answers = key.parse({ schema: "multix.media-blind/v1", seed, attempts: rows });
    const template = {
      review_id: digest(answers),
      scores: ids.map((id) => ({
        id,
        composition: null,
        prompt_adherence: null,
        identity: null,
        texture: null,
        accepted: null,
      })),
    };
    fs.writeFileSync(path.join(outDir, "answer-key.json"), JSON.stringify(answers, null, 2), {
      mode: 0o600,
      flag: "wx",
    });
    fs.writeFileSync(path.join(review, "scores.json"), JSON.stringify(template, null, 2), {
      flag: "wx",
    });
    return { images: ids.length, review: "review/", answer_key: "answer-key.json" };
  } catch (error) {
    fs.rmSync(outDir, { recursive: true, force: true });
    throw error;
  }
}

const usd = (n: number) => Number(n.toFixed(8));

export function revealBlind(keyFile: string, scoresFile: string) {
  const sheet = read(scoresFile, scores);
  const answers = read(keyFile, key);
  const byId = new Map(sheet.scores.map((s) => [s.id, s]));
  const ids = answers.attempts.flatMap((a) => (a.id ? [a.id] : []));
  if (
    sheet.review_id !== digest(answers) ||
    byId.size !== sheet.scores.length ||
    byId.size !== ids.length ||
    !ids.every((id) => byId.has(id))
  ) {
    throw new ValidationError(
      "Score each numbered image exactly once using the matching review template",
    );
  }
  const attempts = answers.attempts.map((a) => ({ ...a, score: a.id ? byId.get(a.id) : null }));
  const results = groups(attempts, variant).map((rows) => {
    const { prompt, resolution, provider, model, version } = rows[0] as Attempt;
    const accepted = rows.filter((a) => a.score?.accepted).length;
    const paid = rows.flatMap((a) => (a.actual_usd == null ? [] : [a.actual_usd]));
    const unknown = rows.length - paid.length;
    const known = usd(paid.reduce((a, b) => a + b, 0));
    return {
      prompt,
      resolution,
      provider,
      model,
      version,
      attempted: rows.length,
      accepted,
      failures: rows.filter((a) => a.error).length,
      known_usd: paid.length ? known : null,
      unknown_costs: unknown,
      total_usd: unknown ? null : known,
      per_accepted_usd: accepted && !unknown ? usd(known / accepted) : null,
    };
  });
  return { results, attempts };
}
