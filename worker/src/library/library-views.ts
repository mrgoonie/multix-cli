/** The shape every client sees of a file, and the ids it is named by. */

import {
  type MediaReference,
  aliasReference,
  parseMediaReference,
} from "../../../src/media-library/media-reference.js";
import { LibraryError } from "./library-errors.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import { ASSET_ID_RE, type Asset, MEDIA_REF_PREFIX } from "./library-types.js";

const iso = (time: number): string => new Date(time).toISOString();

export function assetView(asset: Asset, storage: ConnectedStorage | null) {
  const connected = storage?.binding.id === asset.bindingId;
  return {
    id: asset.id,
    ref: `${MEDIA_REF_PREFIX}${asset.id}`,
    name: asset.name,
    /** Its name when it was added, if it was renamed since; the stored object never moves. */
    original_name: asset.originalName,
    kind: asset.kind,
    mime: asset.mime,
    bytes: asset.bytes,
    sha256: asset.sha256,
    duration_s: asset.durationS,
    source: asset.source,
    version: asset.version,
    created_at: iso(asset.createdAt),
    indexed_at: iso(asset.indexedAt),
    /** `ready`, `disconnected` (kept in another bucket) or `missing` (deleted from the bucket). */
    status: !connected ? "disconnected" : asset.missingAt !== null ? "missing" : "ready",
    /** The bucket is also served at a public URL, so access checks here do not protect the file; null when unknown. */
    public: connected ? Boolean(storage?.settings.publicBaseUrl) : null,
    favorite: asset.favorite,
    rating: asset.rating,
    color: asset.color,
    /** null: nobody reviewed it. */
    review: asset.review,
    tags: asset.tags,
    /** Those of the tags that an AI model added; adding one yourself makes it yours. */
    ai_tags: asset.aiTags,
    /** What the file shows; `source` says whether a person or an AI model wrote it. */
    description: asset.description && {
      text: asset.description.text,
      source: asset.description.source,
      /** The version it was written for. */
      version: asset.description.version,
      provider: asset.description.provider,
      model: asset.description.model,
      run_id: asset.description.runId,
      created_at: iso(asset.description.createdAt),
    },
    folder_id: asset.folderId,
    project_id: asset.projectId,
    /** The project it is in now; `origin.project` is the label it came with. */
    project: asset.projectName,
    /** Its name in `alias_ref`, which commands take in place of `ref`. Renaming it or the project changes both. */
    alias: asset.alias,
    alias_ref:
      asset.alias && asset.projectName ? aliasReference(asset.projectName, asset.alias) : null,
    /** Collections it was put in; smart collections are not listed. */
    collection_ids: asset.collectionIds,
    /** Last opened, downloaded or read by a run through multix. null: no use is known, which does not mean unused. */
    last_used_at: asset.lastUsedAt === null ? null : iso(asset.lastUsedAt),
    origin: {
      job_id: asset.jobId,
      /** Pass it to `runs/{id}`; the job id for a server job. */
      run_id: asset.runId,
      command: asset.command,
      provider: asset.provider,
      model: asset.model,
      project: asset.project,
      /** USD for the whole run, which may have made other files too. null: unknown, not free. */
      run_cost_usd: asset.costUsd,
      run_cost_estimated: asset.costEstimated,
    },
  };
}

export type AssetView = ReturnType<typeof assetView>;

/** What an id or any reference names; null for anything else. */
export function parseAssetRef(value: unknown): MediaReference | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (ASSET_ID_RE.test(raw)) return { type: "asset", id: raw, version: null };
  return parseMediaReference(raw);
}

/** Asset id from an id or a `multix://media/<id>` reference; null for anything else. */
export function parseAssetId(value: unknown): string | null {
  const reference = parseAssetRef(value);
  return reference?.type === "asset" ? reference.id : null;
}

export function assetIdOf(value: unknown): string {
  const id = parseAssetId(value);
  if (!id) throw new LibraryError("not_found", "File not found");
  return id;
}
