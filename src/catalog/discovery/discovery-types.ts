/**
 * Versioned contract of provider discovery (`multix.discovery/v1`): what a
 * provider's own listing says it serves now, apart from what multix verified.
 * A discovered model never becomes a verified capability, a default or a rate
 * card by being listed; `run` says what multix can do with it and why.
 * Runtime-neutral: the CLI, the MCP server, the REST API and /models share it.
 */

import type { Modality, Task } from "../../capabilities/capability-types.js";
import type { FetchFn } from "../../capabilities/model-discovery.js";
import type { ListedPrice } from "../live-listings.js";
import type { JsonSchema } from "./json-schema.js";
import type { SchemaDiff } from "./schema-diff.js";
import type { SnapshotRead, SnapshotState } from "./snapshot.js";

export const DISCOVERY_SCHEMA = "multix.discovery/v1";

export type ModelStatus = "active" | "deprecated" | "unknown";

/** One model as a provider lists it. Stored in the provider's snapshot. */
export interface ListedModel {
  /** `<provider>:<model>`. */
  id: string;
  provider: string;
  model: string;
  name?: string;
  /** The provider's own category, lower-case; absent when it states none. */
  category?: string;
  /** multix tasks the category stands for; empty when it does not settle one. */
  tasks: Task[];
  input_modalities: Modality[];
  output_modalities: Modality[];
  status: ModelStatus;
  /** When the provider says it will stop serving the model. */
  retires_at?: string;
  /** The provider's named replacement. */
  replacement?: string;
  released_at?: string;
  updated_at?: string;
  /** Provider-listed figures: not verified, never used for budgets or ranking. */
  listed_prices: ListedPrice[];
  /** Where the input schema is read; absent when the provider publishes none. */
  schema_url?: string;
  /** Version of the input schema when the listing itself carries it. */
  schema_version?: string;
  /** Why the schema the listing carries cannot be used to run the model. */
  schema_problem?: string;
}

/** What an adapter reads from a provider's schema document. */
export interface SchemaRead {
  source_url: string;
  input?: JsonSchema;
  output?: JsonSchema;
  /**
   * The documented submit call is the one the multix runner makes. False:
   * the schema may be shown, but nothing is offered to run.
   */
  submit_supported: boolean;
  /** Why the schema or the submit call cannot be used. */
  problem?: string;
}

/** A model's schema as kept in the store. */
export interface SchemaRecord extends SchemaRead {
  id: string;
  fetched_at: string;
  /** Hash of the input contract (descriptions left out); absent without an input schema. */
  version?: string;
  /** The version before this one and what changed, when multix saw it change. */
  previous?: { version: string; replaced_at: string; diff: SchemaDiff };
}

export interface AdapterContext {
  fetch: FetchFn;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface AdapterListing extends SnapshotRead<ListedModel> {
  /** Schemas the listing carries, by model id. */
  schemas?: Record<string, SchemaRead>;
}

/** How one provider's catalogue is read. Reads only: no adapter can submit a job. */
export interface DiscoveryAdapter {
  provider: string;
  list_url: string;
  /** The provider's documentation of that endpoint. */
  docs_url: string;
  auth: "none" | "optional_key" | "key";
  /** Set when the adapter cannot read (its key is missing). */
  blocked?: string;
  schemas: "in_listing" | "per_model";
  /** `multix <runner> <model> --input <json>` sends exactly the input checked here. */
  runner: string;
  /** The runner sends listed defaults for required fields that are not given. */
  fills_required_defaults: boolean;
  list(ctx: AdapterContext): Promise<AdapterListing>;
  /** One model by id, for gaps in the list; null when the provider does not serve it as media. */
  lookup?(model: string, ctx: AdapterContext): Promise<ListedModel | null>;
  schema(model: ListedModel, ctx: AdapterContext): Promise<SchemaRead>;
}

/**
 * - verified: multix checked this model itself (`multix models --model <id>`);
 * - runnable: listed now, and its published schema and submit call are ones multix supports;
 * - schema_unread: a runner exists, but the schema has not been read yet (view schema);
 * - discovery_only: listed, but multix does not offer to run it (see reasons).
 */
export type RunState = "verified" | "runnable" | "schema_unread" | "discovery_only";

export interface RunSupport {
  state: RunState;
  /** Typed multix command of a verified model. */
  command?: string;
  /** Generic runner that takes the provider's own input fields. */
  runner?: string;
  reasons: string[];
}

export interface DiscoveredView extends ListedModel {
  /** In the provider's list now; null when the last read did not confirm it either way. */
  listed: boolean | null;
  price_status: "listed" | "unknown";
  run: RunSupport;
}

/** How one provider was read. The same object on every surface. */
export interface DiscoverySourceView {
  provider: string;
  url: string;
  docs_url: string;
  auth: DiscoveryAdapter["auth"];
  schemas: DiscoveryAdapter["schemas"];
  state: SnapshotState;
  /** The last read was incomplete: models it did not reach are unconfirmed. */
  partial: boolean;
  revision: string | null;
  fetched_at: string | null;
  models: number;
  excluded?: Record<string, number>;
  requests: number | null;
  duration_ms: number | null;
  error?: string;
  retry_at?: string;
}
