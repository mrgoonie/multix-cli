/**
 * Works out which files a job would send, what exactly, and what that can
 * cost, without sending or queueing anything. A job is started from the same
 * code, so it never holds a file that a preview would have left out.
 */

import type { TokenPrice } from "../../../src/budget/text-model-prices.js";
import { describePrice, describePrompt, fileText, promptOf, sendsImage } from "./ai-request.js";
import type { AiStore } from "./ai-store.js";
import {
  type AiPlan,
  type AiPlanRequest,
  type AiSample,
  type AiSettings,
  type AiSkip,
  type AiWork,
  settingsFor,
} from "./ai-types.js";
import type { EmbeddingStore } from "./embedding-store.js";
import { embeddingPrice, embeddingText, identityOf, promptEmbeddingText } from "./embedding.js";
import type { LibraryIndex } from "./library-index.js";
import type { Asset, AssetFilter } from "./library-types.js";
import type { RecordedRequest } from "./lineage-types.js";
import type { PromptRow, PromptStore } from "./prompt-store.js";

/** Files looked at for one job when most are done already. */
const MAX_SCANNED = 5_000;
const PAGE = 200;

/** What leaves for one file. */
export interface AiParcel {
  id: string;
  /** Of a prompt: its updated_at. */
  version: number;
  name: string;
  kind: AiSample["kind"];
  /** Null for an entry of the prompt library. */
  asset: Asset | null;
  /** The whole text, instructions included. */
  text: string;
  image: boolean;
  price: TokenPrice;
}

export interface PlannedFiles {
  plan: AiPlan;
  files: { id: string; version: number }[];
}

export class AiPlanner {
  constructor(
    private readonly index: LibraryIndex,
    private readonly store: AiStore,
    private readonly embeddings: EmbeddingStore,
    /** What finds the files of a filter; null when its collection does not exist. */
    private readonly filtersOf: (filter: AssetFilter) => AssetFilter[] | null,
    private readonly prompts: PromptStore,
  ) {}

  /** What would be sent for a queued item now, or why nothing is. */
  current(
    work: AiWork,
    item: { assetId: string; version: number },
    prompts: boolean,
    settings: Parameters<AiPlanner["parcel"]>[2],
    at: Date,
  ): AiParcel | AiSkip {
    if (prompts) {
      const row = this.prompts.get(item.assetId);
      if (!row) return "not_found";
      if (row.updated_at !== item.version) return "changed";
      return this.promptParcel(row, settings, at);
    }
    const asset = this.index.getVersion(item.assetId, item.version);
    if (!asset) return "not_found";
    if (this.index.get(item.assetId)?.version !== item.version) return "changed";
    return this.parcel(work, asset, settings, at);
  }

  private promptParcel(
    row: PromptRow,
    { provider, model, content }: Parameters<AiPlanner["parcel"]>[2],
    at: Date,
  ): AiParcel | AiSkip {
    const recipe = JSON.parse(row.recipe_json);
    const text = promptEmbeddingText(recipe, content, provider);
    if (!text) return "nothing_to_send";
    const price = embeddingPrice(provider, model, text, at);
    const { id, updated_at: version } = row;
    return {
      id,
      version,
      name: recipe.title,
      kind: "prompt",
      asset: null,
      text,
      image: false,
      price,
    };
  }

  /** What would be sent for a file under these settings, or why nothing is. */
  parcel(
    work: AiWork,
    asset: Asset,
    settings: Pick<AiSettings, "provider" | "model" | "content" | "language" | "excludedProjects">,
    at: Date,
  ): AiParcel | AiSkip {
    if (asset.projectId && settings.excludedProjects.includes(asset.projectId)) return "excluded";
    const prompt = this.promptFor(asset);
    if (work === "embed") {
      const { provider, model, content } = settings;
      const text = embeddingText(asset, prompt, content, provider);
      if (!text) return "nothing_to_send";
      const price = embeddingPrice(provider, model, text, at);
      return { ...subject(asset), text, image: false, price };
    }
    const file = fileText(asset, prompt, settings.content);
    const image = sendsImage(asset, settings);
    if (!file && !image) return "nothing_to_send";
    const text = describePrompt(settings.language, file, image);
    const price = describePrice(settings.provider, settings.model, text, image, at);
    return { ...subject(asset), text, image, price };
  }

  private promptFor(asset: Asset): string | null {
    if (!asset.runId) return null;
    const row = this.index.sql.exec<{ request_json: string | null }>(
      "SELECT request_json FROM runs WHERE id = ?",
      asset.runId,
    )[0];
    return promptOf(row?.request_json ? (JSON.parse(row.request_json) as RecordedRequest) : null);
  }

  /** Null when the collection to take files from does not exist. */
  plan(request: AiPlanRequest, all: AiSettings): PlannedFiles | null {
    const settings = settingsFor(all, request.work);
    const limit = Math.min(request.limit ?? settings.batchSize, settings.batchSize);
    const at = new Date(this.index.now());
    const parcels: AiParcel[] = [];
    const skipped: AiPlan["skipped"] = {};
    let more = false;
    const take = (id: string, found?: PromptRow): void => {
      const asset = found ? null : this.index.get(id);
      const parcel = found
        ? this.wantedPrompt(found, request, settings, at)
        : asset
          ? this.wanted(asset, request, settings, at)
          : "not_found";
      if (typeof parcel === "string") skipped[parcel] = (skipped[parcel] ?? 0) + 1;
      else if (parcels.length < limit) parcels.push(parcel);
      else more = true;
    };
    if (request.prompts) {
      for (let offset = 0; !more; offset += PAGE) {
        const { rows } = this.prompts.search({ limit: PAGE, offset });
        for (const row of rows) if (!more) take(row.id, row);
        if (rows.length < PAGE) break;
      }
    } else if (request.ids) {
      for (const id of new Set(request.ids)) take(id);
    } else {
      const filters = this.filtersOf(request.filter ?? {});
      if (!filters) return null;
      for (let offset = 0; !more; offset += PAGE) {
        const page = this.index.members(filters, PAGE, offset);
        for (const { id } of page) if (!more) take(id);
        if (page.length < PAGE) break;
        if (offset + PAGE >= MAX_SCANNED) more = true;
      }
    }
    return {
      plan: { ...totals(parcels), skipped, more },
      files: parcels.map(({ id, version }) => ({ id, version })),
    };
  }

  private wantedPrompt(
    row: PromptRow,
    { again }: AiPlanRequest,
    settings: AiSettings,
    at: Date,
  ): AiParcel | AiSkip {
    const parcel = this.promptParcel(row, settings, at);
    if (typeof parcel === "string") return parcel;
    const known = this.store.progress("embed", row.id, row.updated_at, settings);
    if (known === "queued" || (known === "uncertain" && !again)) return known;
    const identity = identityOf(settings.provider, settings.model);
    const current = this.embeddings.isPromptCurrent(row.id, identity, parcel.text);
    return current && !again ? "done" : parcel;
  }

  private wanted(
    asset: Asset,
    { work, again }: AiPlanRequest,
    settings: AiSettings,
    at: Date,
  ): AiParcel | AiSkip {
    const parcel = this.parcel(work, asset, settings, at);
    if (typeof parcel === "string") return parcel;
    const known = this.store.progress(work, asset.id, asset.version, settings);
    if (known === "queued" || (known === "uncertain" && !again)) return known;
    if (work === "embed") {
      const { provider, model } = settings;
      const identity = identityOf(provider, model);
      // By its text, so a file is done again after its name, tags or description changed.
      const current = this.embeddings.isCurrent(asset.id, asset.version, identity, parcel.text);
      return current && !again ? "done" : parcel;
    }
    if (known && !again) return known;
    if (asset.missingAt !== null && parcel.image) return "not_readable";
    if (again || !asset.description) return parcel;
    const { source, version, provider, model } = asset.description;
    if (source === "user") return "described_by_you";
    // Also when another server asked for it, before a backup was restored here.
    const same = version === asset.version && provider === settings.provider;
    return same && model === settings.model ? "done" : parcel;
  }
}

const subject = (asset: Asset) => ({
  id: asset.id,
  version: asset.version,
  name: asset.name,
  kind: asset.kind,
  asset,
});

function totals(parcels: AiParcel[]): Omit<AiPlan, "skipped" | "more"> {
  const [first] = parcels;
  let expected: number | null = 0;
  let highest: number | null = 0;
  let rate: AiPlan["rate"] = null;
  let priceProblem: string | null = null;
  for (const { price } of parcels) {
    if (price.ok) {
      const { id, source, last_checked: checked } = price.rate;
      rate = { id, source, checked };
      if (expected !== null) expected += price.expectedUsd;
      if (highest !== null) highest += price.highestUsd;
    } else {
      priceProblem = price.detail;
      expected = null;
      highest = null;
    }
  }
  return {
    files: parcels.length,
    images: parcels.filter(({ image }) => image).length,
    sample: first
      ? {
          assetId: first.id,
          version: first.version,
          name: first.name,
          kind: first.kind,
          text: first.text,
          image: first.image,
        }
      : null,
    expectedUsd: expected,
    highestUsd: highest,
    rate,
    priceProblem,
  };
}
