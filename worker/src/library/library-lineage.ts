/** Where files come from and what became of them, as every client reads it. */

import type { AccountLibraryStub } from "./account-library.js";
import { bad, isEmpty, wholeNumber } from "./input-checks.js";
import { LibraryError } from "./library-errors.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import type { Asset } from "./library-types.js";
import { assetView } from "./library-views.js";
import { DEFAULT_LINEAGE_DEPTH, MAX_LINEAGE_DEPTH, MAX_USES } from "./lineage-reader.js";
import { RUN_ID_RE, type RunDetails } from "./lineage-types.js";
import { lineageRunView, runView } from "./lineage-views.js";

const DEFAULT_USES = 50;

export class LibraryLineage {
  constructor(
    private readonly index: AccountLibraryStub,
    private readonly storage: () => Promise<ConnectedStorage | null>,
    /** The file an id or reference names, in the version it or the second argument names. */
    private readonly find: (id: unknown, version?: unknown) => Promise<Asset>,
  ) {}

  /** A version of a file and the run that made it; null for a file nobody knows the origin of. */
  async origin(id: unknown, version?: unknown): Promise<{ file: Asset; run: RunDetails | null }> {
    const file = await this.find(id, version);
    return { file, run: file.runId ? await this.index.run(file.runId) : null };
  }

  async versions(id: unknown) {
    const file = await this.find(id);
    const [versions, storage] = await Promise.all([this.index.versions(file.id), this.storage()]);
    const current = await this.index.get(file.id);
    return {
      id: file.id,
      current_version: current?.version ?? file.version,
      versions: versions.map((version) => assetView(version, storage)),
    };
  }

  /** The runs that made a version of a file and its inputs, and the runs that went on with it. */
  async graph(id: unknown, input: { version?: unknown; depth?: unknown } = {}) {
    const depth = isEmpty(input.depth)
      ? DEFAULT_LINEAGE_DEPTH
      : wholeNumber(input.depth, "depth", 1, MAX_LINEAGE_DEPTH);
    const { id: fileId, version } = await this.find(id, input.version);
    const [graph, storage] = await Promise.all([
      this.index.lineage(fileId, version, depth),
      this.storage(),
    ]);
    if (!graph) throw new LibraryError("not_found", "File not found");
    return {
      file: assetView(graph.file, storage),
      runs: graph.runs.map(lineageRunView),
      truncated: graph.truncated,
    };
  }

  /** Runs that read a file, newest first; only one version of it when that is asked for. */
  async uses(id: unknown, input: { version?: unknown; limit?: unknown } = {}) {
    const limit = isEmpty(input.limit)
      ? DEFAULT_USES
      : wholeNumber(input.limit, "limit", 1, MAX_USES);
    const file = await this.find(id, input.version);
    const version = isEmpty(input.version) ? null : file.version;
    const runs = await this.index.uses(file.id, version, limit);
    return {
      id: file.id,
      version,
      /** Last opened, downloaded or read by a run; null: no use is known. */
      last_used_at: file.lastUsedAt === null ? null : new Date(file.lastUsedAt).toISOString(),
      runs: runs.map(runView),
      limited: runs.length === limit,
    };
  }

  async run(id: unknown) {
    const run = typeof id === "string" && RUN_ID_RE.test(id) ? await this.index.run(id) : null;
    if (!run) throw new LibraryError("run_not_found", "Run not found");
    return runView(run);
  }

  /** Two files, or two versions of one, side by side with what differs in how they were made. */
  async compare(input: { a?: unknown; b?: unknown }) {
    if (isEmpty(input.a) || isEmpty(input.b))
      bad("a and b must each name a file or a version of one");
    const [a, b, storage] = await Promise.all([
      this.origin(input.a),
      this.origin(input.b),
      this.storage(),
    ]);
    const side = ({ file, run }: typeof a) => ({
      asset: assetView(file, storage),
      run: run && runView(run),
    });
    const { sha256 } = a.file;
    return {
      a: side(a),
      b: side(b),
      /** null: not known, because a file has no checksum. */
      same_content: sha256 && b.file.sha256 ? sha256 === b.file.sha256 : null,
      differences: differences(comparable(a), comparable(b)),
    };
  }
}

/** What is compared, by name; undefined: not known. */
function comparable({ file, run }: { file: Asset; run: RunDetails | null }) {
  const facts: Record<string, unknown> = {
    command: file.command,
    provider: file.provider,
    model: file.model,
    kind: file.kind,
    mime: file.mime,
    bytes: file.bytes,
    duration_s: file.durationS,
    run_cost_usd: file.costUsd,
  };
  const { request, inputs } = run ?? {};
  for (const [name, value] of Object.entries({ ...request?.applied, ...request?.options })) {
    facts[`options.${name}`] = value;
  }
  for (const [i, value] of (request?.args ?? []).entries()) facts[`args.${i}`] = value;
  for (const { position, input, file: read, source, url } of inputs ?? []) {
    const value = read ? `${read.name} (version ${read.version})` : source ? source.name : url;
    facts[`inputs.${position}.${input}`] = read ? { file: read.assetId, name: value } : value;
  }
  return facts;
}

function differences(a: Record<string, unknown>, b: Record<string, unknown>) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((field) => JSON.stringify(a[field] ?? null) !== JSON.stringify(b[field] ?? null))
    .map((field) => ({ field, a: a[field] ?? null, b: b[field] ?? null }));
}
