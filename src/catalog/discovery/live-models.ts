/**
 * Discovery snapshots as the per-task catalogs `multix models --live` merges
 * (mergeModelViews), for the providers and tasks its own readers do not
 * cover. Runtime-neutral.
 */

import type { DiscoveredModel, Task } from "../../capabilities/capability-types.js";
import { verifiedModels } from "../../capabilities/model-registry.js";
import type { CatalogResult } from "../../capabilities/model-views.js";
import type { ProviderListing } from "./discovery-service.js";
import type { ListedModel } from "./discovery-types.js";

/** Tasks a provider category settles (see categories.ts). */
export const DISCOVERY_TASKS: readonly Task[] = [
  "image",
  "image-edit",
  "video",
  "image-to-video",
  "video-edit",
  "speech",
  "transcription",
  "3d",
];

function statusText(m: ListedModel): string | undefined {
  if (m.retires_at) return `retires ${m.retires_at.slice(0, 10)}`;
  return m.status === "unknown" ? undefined : m.status;
}

export function listingCatalog(listing: ProviderListing, task: Task): CatalogResult {
  const { provider } = listing.adapter;
  const { source, snapshot } = listing;
  // A verified model the provider files under another task is still listed: it must not read as removed.
  const verified = new Set(verifiedModels({ task, provider }).map((c) => c.model));
  const models = (snapshot?.items ?? [])
    .filter((m) => !snapshot?.unconfirmed?.[m.id])
    .filter((m) => m.tasks.includes(task) || verified.has(m.model))
    .map((m): DiscoveredModel => {
      const status = statusText(m);
      return {
        provider,
        model: m.model,
        task,
        ...(m.name ? { name: m.name } : {}),
        ...(status ? { status } : {}),
        ...(m.released_at
          ? { released_at: m.released_at, released_source: "provider_listing" as const }
          : {}),
      };
    });
  return {
    source: {
      provider,
      task,
      state: source.state,
      url: source.url,
      ...(source.fetched_at ? { fetched_at: source.fetched_at } : {}),
      ...(source.partial ? { truncated: true } : {}),
      ...(source.error ? { error: source.error } : {}),
    },
    models,
  };
}
