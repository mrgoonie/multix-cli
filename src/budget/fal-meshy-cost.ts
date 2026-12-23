/**
 * Pre-flight price of the fal Meshy 7.5 endpoints, for `fal run <model>` and
 * the `fal 3d` presets (runtime-neutral, no network). fal bills a base model
 * plus a fixed amount per option, so the request body gives the exact price. A
 * field the endpoint's schema does not have, a value it does not list, or an
 * option fal's price list does not cover leaves the price unknown.
 */

import { MESHY_V75_OPTIONS } from "../providers/fal/meshy-v75-options.js";
import type { CostEstimate } from "./cost-estimate.js";
import { MAX_PRICE_AGE_DAYS } from "./pricing-catalog.js";

/** USD per option, from the "Pricing" section of each endpoint's page (the same on all three). */
const PRICE = {
  base: 0.8,
  texture: { "2k": 0.4, "4k": 0.4, "8k": 0.6 } as Record<string, number>,
  ultra_geometry: 0.2,
  low_poly: 0.4,
  rigging: 0.2,
  animation: 0.12,
} as const;
const LAST_CHECKED = "2026-12-23";

const ENDPOINTS = {
  "meshy/v7.5/image-to-3d": { options: MESHY_V75_OPTIONS.image, media: "image_url" },
  "meshy/v7.5/multi-image-to-3d": { options: MESHY_V75_OPTIONS.multiImage, media: "image_urls" },
  "meshy/v7.5/text-to-3d": { options: MESHY_V75_OPTIONS.text, media: "prompt" },
} as const;
type Endpoint = keyof typeof ENDPOINTS;

export function isMeshyV75(model: string | undefined): model is Endpoint {
  return model !== undefined && Object.hasOwn(ENDPOINTS, model);
}

interface Line {
  label: string;
  usd: number;
  /** fal does not bill it when the model cannot produce it. */
  maybe?: boolean;
}

class Unpriced {
  constructor(
    readonly reason: "missing_input" | "no_price" | "unsupported",
    readonly detail: string,
  ) {}
}

function priceLines(model: Endpoint, input: Record<string, unknown>): Line[] | Unpriced {
  const { options, media } = ENDPOINTS[model];
  const unknown = Object.keys(input).filter((k) => k !== media && !Object.hasOwn(options, k));
  if (unknown.length > 0) {
    return new Unpriced(
      "unsupported",
      `${model} does not list ${unknown.join(", ")}, so its price is unknown; remove ${unknown.length > 1 ? "them" : "it"} or see multix models --model ${model}`,
    );
  }
  for (const [name, spec] of Object.entries(options)) {
    const value = input[name];
    if (value === undefined) continue;
    // Only a nullable field (no default) may be null; anything else is not the documented request.
    if (value === null && spec.default === undefined) continue;
    const valid =
      spec.type === "boolean"
        ? typeof value === "boolean"
        : !spec.values || spec.values.includes(value as string | number);
    if (!valid) {
      const allowed = spec.type === "boolean" ? "true or false" : spec.values?.join(", ");
      return new Unpriced(
        "unsupported",
        `${name}=${JSON.stringify(value)} cannot be priced; ${model} lists ${allowed}`,
      );
    }
  }
  const preview = input.mode === "preview";
  const rigging = input.enable_rigging === true;
  const animation = input.enable_animation === true;
  if (preview && (rigging || animation)) {
    return new Unpriced(
      "unsupported",
      "enable_rigging and enable_animation need mode full, not preview",
    );
  }
  if (animation && !rigging) {
    return new Unpriced("missing_input", "enable_animation needs enable_rigging: true");
  }
  const lines: Line[] = [{ label: "base model", usd: PRICE.base }];
  if (!preview && input.should_texture !== false) {
    const textureModel = input.texture_model ?? "meshy-7";
    if (textureModel !== "meshy-7") {
      return new Unpriced(
        "no_price",
        `fal lists no price for texture_model ${String(textureModel)}; omit texture_model or use meshy-7`,
      );
    }
    const size = String(input.texture_resolution ?? "2k");
    lines.push({ label: `${size} textures`, usd: PRICE.texture[size] as number });
  }
  const geometry = input.geometry_resolution;
  if (geometry === "2k" || geometry === "4k") {
    lines.push({ label: `Ultra geometry (${geometry})`, usd: PRICE.ultra_geometry });
  }
  if (input.add_low_poly === true) {
    lines.push({ label: "low-poly model", usd: PRICE.low_poly, maybe: true });
  }
  if (rigging) lines.push({ label: "auto-rigging", usd: PRICE.rigging });
  if (animation) lines.push({ label: "one animation", usd: PRICE.animation });
  return lines;
}

export interface FalMeshyEstimateInput {
  command: string;
  model: string;
  /** The request body (`--input`), or undefined when it could not be read. */
  input?: Record<string, unknown>;
  at?: Date;
}

const total = (lines: Line[]) => Math.round(lines.reduce((sum, l) => sum + l.usd, 0) * 1e6) / 1e6;

/** Price a run; another model, or an option fal lists no price for, is "unknown", never $0. */
export function estimateFalMeshyCost(e: FalMeshyEstimateInput): CostEstimate {
  const at = e.at ?? new Date();
  const shared = {
    currency: "USD" as const,
    provider: "fal",
    model: e.model,
    text: { characters: 0, nfc_characters: 0, utf8_bytes: 0, utf16_units: 0 },
    at: at.toISOString(),
  };
  const unpriced = (reason: string, detail: string): CostEstimate => ({
    ...shared,
    status: "unknown",
    reason,
    detail: `Cannot price ${e.command}: ${detail}`,
    low_usd: null,
    expected_usd: null,
    high_usd: null,
    upper_bound: "none",
    units: {},
    assumptions: [],
  });
  if (!isMeshyV75(e.model)) {
    return unpriced(
      "no_price",
      `multix has no verified price for ${e.model || "(no model)"}; priced models: ${[...(e.command === "fal run" ? ["Kling 4.5 Preview", "Kling v3", "Seedance 2.5", "Tripo H3.1"] : []), ...Object.keys(ENDPOINTS)].join(", ")}`,
    );
  }
  if (!e.input) {
    return unpriced(
      "missing_input",
      "--input could not be read as a JSON object here, and its options set the price",
    );
  }
  if ((at.getTime() - Date.parse(LAST_CHECKED)) / 86_400_000 > MAX_PRICE_AGE_DAYS) {
    return unpriced(
      "stale",
      `the price was last checked ${LAST_CHECKED}, over ${MAX_PRICE_AGE_DAYS} days ago`,
    );
  }
  const lines = priceLines(e.model, e.input);
  if (lines instanceof Unpriced) return unpriced(lines.reason, lines.detail);
  const high = total(lines);
  return {
    ...shared,
    status: "estimated",
    low_usd: total(lines.filter((l) => !l.maybe)),
    expected_usd: high,
    high_usd: high,
    upper_bound: "proven",
    units: { requests: { low: 1, expected: 1, high: 1 } },
    rate: {
      id: `fal/${e.model}@api`,
      tier: "api",
      components: [{ meter: "requests", usd: high, per: 1 }],
      last_checked: LAST_CHECKED,
      source: `https://fal.ai/models/${e.model}`,
    },
    assumptions: [
      `fal's list price for this configuration: ${lines.map((l) => `${l.label} $${l.usd.toFixed(2)}`).join(" + ")}.`,
      ...(lines.some((l) => l.maybe)
        ? [
            "The low end leaves out the low-poly model: fal does not bill it when Meshy cannot make it.",
          ]
        : []),
    ],
  };
}
