/**
 * OpenRouter's video model listing (https://openrouter.ai/api/v1/videos/models),
 * read for the catalogue page. Its prices are `pricing_skus`: one figure per
 * SKU, in USD unless the SKU name says cents (`cents_per_…`). The SKU name is
 * kept as the label so qualifiers (resolution, input or output, audio) stay
 * visible; the unit is derived only from words the SKU name states, and stays
 * null when it states none.
 *
 * Runtime-neutral (no node:* imports): the caller passes fetch.
 */

import type { Task } from "../capabilities/capability-types.js";
import { type FetchFn, catalogText, releaseDate } from "../capabilities/model-discovery.js";
import type { ListedPrice, LiveListing, LiveSource } from "./live-listings.js";

export const OPENROUTER_VIDEO_URL = "https://openrouter.ai/api/v1/videos/models";
const TIMEOUT_MS = 15_000;

/** Billing unit a SKU name states, or null when it states none. */
export function videoSkuUnit(sku: string): string | null {
  const k = sku.toLowerCase();
  if (k.includes("megapixel")) return "megapixel-second";
  if (k.includes("second")) return "second";
  if (k.includes("token")) return "video token";
  if (k.includes("image")) return "image";
  if (k.includes("generation")) return "generation";
  return null;
}

/** Positive SKU prices in USD (cents SKUs divided by 100). */
export function videoSkuPrices(skus: unknown): ListedPrice[] {
  if (!skus || typeof skus !== "object") return [];
  const out: ListedPrice[] = [];
  for (const [key, raw] of Object.entries(skus as Record<string, unknown>)) {
    const label = catalogText(key);
    if (!label) continue;
    const value =
      typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
    if (!Number.isFinite(value) || value <= 0) continue;
    const usd = /(^|_)cents_per_/.test(label) ? value / 100 : value;
    out.push({ label, usd, unit: videoSkuUnit(label) });
  }
  return out;
}

interface OpenRouterVideoModel {
  id?: unknown;
  name?: unknown;
  created?: unknown;
  pricing_skus?: unknown;
  input_modalities?: unknown;
  supported_frame_images?: unknown;
}

/** True when the model takes an image (frame or reference) as input. */
function takesImage(m: OpenRouterVideoModel): boolean {
  if (Array.isArray(m.supported_frame_images) && m.supported_frame_images.length) return true;
  return (
    Array.isArray(m.input_modalities) &&
    m.input_modalities.some((x) => (x as { type?: unknown })?.type === "image")
  );
}

/** Read the video listing. A failure becomes an "unavailable" source, never a throw. */
export async function readOpenRouterVideo(
  fetchFn: FetchFn,
  at: string,
): Promise<{ listings: LiveListing[]; sources: LiveSource[] }> {
  const listings: LiveListing[] = [];
  try {
    const res = await fetchFn(OPENROUTER_VIDEO_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status} from openrouter.ai`);
    const body = (await res.json()) as { data?: OpenRouterVideoModel[] };
    if (!Array.isArray(body.data)) throw new Error("OpenRouter video listing has no data list");
    for (const m of body.data) {
      const id = catalogText(m.id);
      if (!id) continue;
      const name = catalogText(m.name);
      const prices = videoSkuPrices(m.pricing_skus);
      const released = releaseDate(m.created);
      const tasks: Task[] = takesImage(m) ? ["video", "image-to-video"] : ["video"];
      for (const task of tasks) {
        listings.push({
          provider: "openrouter",
          model: id,
          task,
          ...(name ? { name } : {}),
          ...(released ? { released_at: released } : {}),
          prices,
        });
      }
    }
    return {
      listings,
      sources: [
        {
          provider: "openrouter",
          url: OPENROUTER_VIDEO_URL,
          state: "fresh",
          fetched_at: at,
          count: body.data.length,
        },
      ],
    };
  } catch (e) {
    return {
      listings: [],
      sources: [
        {
          provider: "openrouter",
          url: OPENROUTER_VIDEO_URL,
          state: "unavailable",
          fetched_at: at,
          count: 0,
          detail: e instanceof Error ? e.message : String(e),
        },
      ],
    };
  }
}
