/** Video analyses as every client reads and writes them. */

import { ValidationError } from "../../../src/core/errors.js";
import { MEDIA_REF_PREFIX } from "../../../src/media-library/media-reference.js";
import {
  type Analysis,
  VERDICTS,
  type Verdict,
  parseAnalysis,
} from "../../../src/video-analysis/analysis-document.js";
import {
  type Evidence,
  detailLevel,
  selectFootage,
  summarize,
} from "../../../src/video-qa/selection.js";
import { KEY, parseQaRun, validateAction } from "../../../src/video-qa/validation.js";
import type { AccountLibraryStub } from "./account-library.js";
import { bad, flag, isEmpty, oneOf, text, wholeNumber } from "./input-checks.js";
import { LibraryError } from "./library-errors.js";
import type { Asset } from "./library-types.js";

export const DEFAULT_SEGMENT_PAGE = 50;
export const MAX_SEGMENT_PAGE = 200;
const MAX_OFFSET = 1_000_000;

export interface SegmentSearchInput {
  q?: unknown;
  /** One verdict or several, as a list or separated by commas. */
  verdict?: unknown;
  min_seconds?: unknown;
  provider?: unknown;
  model?: unknown;
  project?: unknown;
  /** Only ranges of this file. */
  id?: unknown;
  cursor?: unknown;
  limit?: unknown;
}

function verdicts(value: unknown): Verdict[] | undefined {
  if (isEmpty(value)) return undefined;
  const names = (Array.isArray(value) ? value : String(value).split(","))
    .map((name) => String(name).trim())
    .filter(Boolean);
  for (const name of names) {
    if (!VERDICTS.includes(name as Verdict)) bad(`verdict must be of: ${VERDICTS.join(", ")}`);
  }
  return names as Verdict[];
}

function seconds(value: unknown): number | undefined {
  if (isEmpty(value)) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 86_400) bad("min_seconds must be a number of seconds");
  return n;
}

function checked(value: unknown): Analysis {
  try {
    return parseAnalysis(value);
  } catch (error) {
    if (error instanceof ValidationError) bad(error.message);
    throw error;
  }
}

function checkedInput<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof ValidationError) bad(error.message);
    throw error;
  }
}

// A storage failure must not expose SQL errors or appear as an empty result.
async function stored<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch {
    throw new LibraryError("unavailable", "The video analysis store is unavailable. Retry later.");
  }
}

export class LibraryAnalyses {
  constructor(
    private readonly index: AccountLibraryStub,
    /** The file an id or reference names, in the version it or the second argument names. */
    private readonly find: (id: unknown, version?: unknown) => Promise<Asset>,
  ) {}

  async saveQa(id: unknown, raw: unknown, version?: unknown) {
    const file = await this.find(id, version);
    if (file.kind !== "video") bad("QA needs a video");
    const run = checkedInput(() => parseQaRun(raw));
    if (!file.sha256)
      bad(
        "Missing source digest. Run video judge on the pinned version or upload the original with a checksum",
      );
    if (file.sha256 !== run.sha256) bad("QA does not match this version");
    if (!(await stored(this.index.saveQa(file.id, file.version, run))))
      throw new LibraryError("not_found", "Video not found");
    return { id: file.id, version: file.version, key: run.key };
  }

  async history(id: unknown, input: Record<string, unknown>) {
    const file = await this.find(id, input.version);
    const key = text(input.key, "key", 64);
    if (key && !KEY.test(key)) bad("Invalid QA key");
    const limit = wholeNumber(input.limit ?? 5, "limit", 1, 20);
    const detail = checkedInput(() => detailLevel(input.detail));
    const runs = await stored(this.index.qaRuns(file.id, file.version, limit, key));
    return {
      id: file.id,
      version: file.version,
      ref: `${MEDIA_REF_PREFIX}${file.id}@${file.version}`,
      runs: runs.map((r) => summarize(r, detail)),
    };
  }

  async selectQa(input: Record<string, unknown>) {
    const op = oneOf(input.op, "op", ["rank", "salvage", "search"] as const) ?? "rank";
    const action = isEmpty(input.action)
      ? undefined
      : checkedInput(() => validateAction(input.action));
    if (op === "search" && !action)
      bad("Verified search requires an action previously checked with judge");
    const preset = text(input.preset, "preset", 48);
    const project = text(input.project, "project", 128);
    const limit = wholeNumber(input.limit ?? 20, "limit", 1, 20);
    const offset = wholeNumber(input.cursor ?? 0, "cursor", 0, MAX_OFFSET);
    const options = {
      top: wholeNumber(input.top ?? 20, "top", 1, 200),
      min_seconds: seconds(input.min_seconds),
      handle_frames: isEmpty(input.handle_frames)
        ? undefined
        : wholeNumber(input.handle_frames, "handle_frames", 0, 120),
      verified: !!action,
      planner: flag(input.planner ?? false, "planner"),
    };
    let files: Evidence[];
    let more = false;
    if (input.id) {
      const file = await this.find(input.id, input.version);
      const key = text(input.key, "key", 64);
      if (key && !KEY.test(key)) bad("Invalid QA key");
      const [run] = await stored(
        this.index.qaRuns(file.id, file.version, 1, key, { action, preset }),
      );
      files = run
        ? [{ ref: `${MEDIA_REF_PREFIX}${file.id}@${file.version}`, name: file.name, run }]
        : [];
    } else {
      if (input.key || input.version) bad("Supply a video id for a specific QA run or version");
      const found = await stored(
        this.index.queryQa({ action, preset, project, limit: limit + 1, offset }),
      );
      more = found.length > limit;
      files = found.slice(0, limit).map((f) => ({
        ref: `${MEDIA_REF_PREFIX}${f.assetId}@${f.version}`,
        name: f.name,
        run: f.run,
      }));
    }
    return {
      ...selectFootage(files, op, options),
      next_cursor: more ? String(offset + limit) : null,
    };
  }

  /** Keep the analysis of a video; the one this version had is replaced. */
  async save(id: unknown, body: unknown, version?: unknown) {
    const file = await this.find(id, version);
    if (file.kind !== "video") bad("Only a video can have an analysis");
    const analysis = checked(body);
    if (!(await stored(this.index.saveAnalysis(file.id, file.version, analysis)))) {
      throw new LibraryError("not_found", "File not found");
    }
    return { id: file.id, version: file.version, segments: analysis.segments.length };
  }

  async get(id: unknown, version?: unknown) {
    const file = await this.find(id, version);
    const analysis = await stored(this.index.analysis(file.id, file.version));
    if (!analysis) throw new LibraryError("not_found", "This version has no analysis");
    return {
      id: file.id,
      version: file.version,
      ref: `${MEDIA_REF_PREFIX}${file.id}@${file.version}`,
      name: file.name,
      ...analysis,
    };
  }

  /** Time ranges across the library, to find footage that can be cut out and used again. */
  async search(input: SegmentSearchInput) {
    const limit = isEmpty(input.limit)
      ? DEFAULT_SEGMENT_PAGE
      : wholeNumber(input.limit, "limit", 1, MAX_SEGMENT_PAGE);
    const offset = isEmpty(input.cursor) ? 0 : wholeNumber(input.cursor, "cursor", 0, MAX_OFFSET);
    const found = await stored(
      this.index.segments({
        q: text(input.q, "q", 200),
        verdicts: verdicts(input.verdict),
        minSeconds: seconds(input.min_seconds),
        provider: text(input.provider, "provider", 128),
        model: text(input.model, "model", 128),
        project: text(input.project, "project", 128),
        assetId: isEmpty(input.id) ? undefined : (await this.find(input.id)).id,
        // One more tells whether there is a next page.
        limit: limit + 1,
        offset,
      }),
    );
    return {
      segments: found.slice(0, limit).map((f) => ({
        asset_id: f.assetId,
        version: f.version,
        ref: `${MEDIA_REF_PREFIX}${f.assetId}@${f.version}`,
        name: f.name,
        project: f.projectName,
        provider: f.provider,
        model: f.model,
        position: f.position,
        ...f.segment,
      })),
      next_cursor: found.length > limit ? String(offset + limit) : null,
    };
  }
}
