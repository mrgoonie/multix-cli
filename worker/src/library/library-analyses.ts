/** Video analyses as every client reads and writes them. */

import { ValidationError } from "../../../src/core/errors.js";
import { MEDIA_REF_PREFIX } from "../../../src/media-library/media-reference.js";
import {
  type Analysis,
  VERDICTS,
  type Verdict,
  parseAnalysis,
} from "../../../src/video-analysis/analysis-document.js";
import type { AccountLibraryStub } from "./account-library.js";
import { bad, isEmpty, text, wholeNumber } from "./input-checks.js";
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
