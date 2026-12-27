/**
 * Portable models: one model version and tier that several providers serve,
 * with the exact request each provider needs for the same configuration
 * (runtime-neutral). A route is listed only after its provider's input schema
 * was read (`source`, `checked`); every setting that has a provider default is
 * sent explicitly, so two providers never render different settings for one
 * request. A builder returns a reason instead of a body when the provider
 * cannot take the request as given; it never rounds, drops or replaces one.
 *
 * Another tier or version (standard for pro, a turbo or fast variant, an
 * upscaled resolution) is a different portable model and never a route of this one.
 */

import type {
  RouteBody,
  RouteCommand,
  RouteConfig,
  RouteProvider,
  RouteRequest,
  RouteTask,
} from "./route-types.js";

export interface PortableRoute {
  provider: RouteProvider;
  model: string;
  task: RouteTask;
  /** A 3D input mode, or a video route for ordered references only. */
  from?: "image" | "text" | "references";
  /** Accepts a local file through `--file` (the CLI uploads it). */
  uploads: boolean;
  /** Processing regions the provider states for this endpoint. */
  regions?: readonly string[];
  source: string;
  checked: string;
  build: (req: RouteRequest, config: RouteConfig) => RouteBody;
}

export interface PortableModel {
  id: string;
  name: string;
  /** Models of one line at other tiers or versions; shown as "different tier". */
  line: string;
  tasks: readonly RouteTask[];
  duration?: { min: number; max: number; default: number };
  /** Resolutions every route offers; absent when the tier fixes it. */
  resolutions?: { values: readonly string[]; default: string };
  aspect_ratios?: { values: readonly string[]; default: string };
  /** switch: every route can turn sound on or off; none: no route has a switch. */
  audio?: { control: "switch"; default: boolean } | { control: "none" };
  /** Longest prompt every route accepts, when a provider states one. */
  prompt_max?: number;
  routes: readonly PortableRoute[];
}

const CHECKED = "2026-12-23";
const SCHEMA: Record<RouteProvider, (model: string) => string> = {
  fal: (model) => `https://fal.ai/models/${model}/api`,
  atlas: (model) => `https://www.atlascloud.ai/models/${model}`,
  wavespeed: (model) => `https://wavespeed.ai/models/${model}`,
};

const isUrl = (value: string) => /^https?:\/\//i.test(value);
const present = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));

/** Media fields: URLs go in the body, local files become uploads. */
function media(fields: Record<string, string | undefined>): {
  body: Record<string, unknown>;
  files: Record<string, string>;
} {
  const body: Record<string, unknown> = {};
  const files: Record<string, string> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (isUrl(value)) body[name] = value;
    else files[name] = value;
  }
  return { body, files };
}

type Fields = (req: RouteRequest, config: RouteConfig) => Record<string, unknown>;
type MediaFields = (req: RouteRequest) => Record<string, string | undefined>;

function route(
  provider: RouteProvider,
  model: string,
  task: RouteTask,
  fields: Fields,
  mediaFields: MediaFields = () => ({}),
  from?: PortableRoute["from"],
): PortableRoute {
  return {
    provider,
    model,
    task,
    ...(from ? { from } : {}),
    // Atlas Cloud runs take public URLs only.
    uploads: provider !== "atlas",
    source: SCHEMA[provider](model),
    checked: CHECKED,
    build: (req, config) => {
      const m = media(mediaFields(req));
      return {
        input: present({ ...fields(req, config), ...m.body }),
        // Atlas Cloud serves its 3D models from the image endpoint.
        ...(provider === "atlas" ? { endpoint: task === "3d" ? "image" : "video" } : {}),
        ...(Object.keys(m.files).length ? { files: m.files } : {}),
      };
    },
  };
}

const START_END: MediaFields = (r) => ({ start_image_url: r.image, end_image_url: r.end_image });

const seedance25: PortableModel = {
  id: "seedance-2.5",
  name: "ByteDance Seedance 2.5",
  line: "seedance-2",
  tasks: ["video", "image-to-video"],
  duration: { min: 4, max: 30, default: 5 },
  resolutions: { values: ["480p", "720p", "1080p", "4k"], default: "720p" },
  aspect_ratios: { values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], default: "16:9" },
  audio: { control: "switch", default: true },
  routes: [
    route("fal", "bytedance/seedance-2.5/text-to-video", "video", (r, c) => ({
      prompt: r.prompt,
      duration: String(c.duration_s),
      resolution: c.resolution,
      aspect_ratio: c.aspect_ratio,
      generate_audio: c.audio,
      output_format: "mp4",
    })),
    route("atlas", "bytedance/seedance-2.5/text-to-video", "video", (r, c) => ({
      prompt: r.prompt,
      duration: c.duration_s,
      resolution: c.resolution,
      ratio: c.aspect_ratio,
      generate_audio: c.audio,
      watermark: false,
    })),
    route(
      "fal",
      "bytedance/seedance-2.5/image-to-video",
      "image-to-video",
      (r, c) => ({
        prompt: r.prompt,
        duration: String(c.duration_s),
        resolution: c.resolution,
        generate_audio: c.audio,
        output_format: "mp4",
      }),
      (r) => ({ image_url: r.image, end_image_url: r.end_image }),
    ),
    route(
      "atlas",
      "bytedance/seedance-2.5/image-to-video",
      "image-to-video",
      (r, c) => ({
        prompt: r.prompt,
        duration: c.duration_s,
        resolution: c.resolution,
        generate_audio: c.audio,
        watermark: false,
      }),
      (r) => ({ image: r.image, last_image: r.end_image }),
    ),
  ],
};

const klingPreviewReferences: PortableRoute = {
  ...route("fal", "kling/v4.5-preview/reference-to-video", "image-to-video", (r, c) => ({
    prompt: r.prompt,
    image_urls: r.image_urls,
    duration: c.duration_s,
    resolution: c.resolution,
    aspect_ratio: c.aspect_ratio,
  })),
  from: "references",
  uploads: false,
  checked: "2026-12-27",
};

const klingPreview: PortableModel = {
  id: "kling-v4.5-preview",
  name: "Kling 4.5 Preview",
  line: "kling",
  tasks: ["video", "image-to-video"],
  duration: { min: 3, max: 45, default: 5 },
  resolutions: { values: ["480p", "1080p"], default: "1080p" },
  aspect_ratios: { values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], default: "16:9" },
  audio: { control: "none" },
  // 52,000 English characters, or 22,000 of any other.
  prompt_max: 22_000,
  routes: (["fal", "atlas"] as const).flatMap((provider) => {
    const prefix = provider === "fal" ? "kling/v4.5-preview" : "kwaivgi/kling-v4.5-preview";
    return [
      route(provider, `${prefix}/text-to-video`, "video", (r, c) => ({
        prompt: r.prompt,
        duration: c.duration_s,
        resolution: c.resolution,
        aspect_ratio: c.aspect_ratio,
      })),
      route(
        provider,
        `${prefix}/image-to-video`,
        "image-to-video",
        (r, c) => ({ prompt: r.prompt, duration: c.duration_s, resolution: c.resolution }),
        provider === "fal" ? START_END : (r) => ({ image: r.image, last_image: r.end_image }),
      ),
      ...(provider === "fal" ? [klingPreviewReferences] : []),
    ];
  }),
};

function klingV3(tier: "pro" | "standard" | "4k", name: string): PortableModel {
  const fal = `fal-ai/kling-video/v3/${tier}`;
  const atlas = `kwaivgi/kling-v3.0-${tier === "standard" ? "std" : tier}`;
  // fal fills negative_prompt with its own text when it is left out; Atlas sends none.
  const falFields: Fields = (r, c) => ({
    prompt: r.prompt,
    duration: String(c.duration_s),
    aspect_ratio: r.image === undefined ? c.aspect_ratio : undefined,
    generate_audio: c.audio,
    negative_prompt: "",
  });
  const atlasFields: Fields = (r, c) => ({
    prompt: r.prompt,
    duration: c.duration_s,
    aspect_ratio: r.image === undefined ? c.aspect_ratio : undefined,
    sound: c.audio,
  });
  return {
    id: `kling-v3-${tier}`,
    name,
    line: "kling",
    tasks: ["video", "image-to-video"],
    duration: { min: 3, max: 15, default: 5 },
    ...(tier === "4k" ? { resolutions: { values: ["4k"], default: "4k" } } : {}),
    aspect_ratios: { values: ["16:9", "9:16", "1:1"], default: "16:9" },
    audio: { control: "switch", default: true },
    prompt_max: 2500,
    routes: [
      route("fal", `${fal}/text-to-video`, "video", falFields),
      route("atlas", `${atlas}/text-to-video`, "video", atlasFields),
      route("fal", `${fal}/image-to-video`, "image-to-video", falFields, START_END),
      route("atlas", `${atlas}/image-to-video`, "image-to-video", atlasFields, (r) => ({
        image: r.image,
        end_image: r.end_image,
      })),
    ],
  };
}

const TRIPO_STANDARD = {
  texture: true,
  pbr: true,
  texture_quality: "standard",
  geometry_quality: "standard",
  quad: false,
};

const tripo: PortableModel = {
  id: "tripo-h3.1",
  name: "Tripo H3.1",
  line: "tripo",
  tasks: ["3d"],
  prompt_max: 1024,
  routes: (["fal", "atlas", "wavespeed"] as const).flatMap((provider) => {
    const prefix = provider === "atlas" ? "tripo-h3.1" : "tripo3d/h3.1";
    return [
      route(
        provider,
        `${prefix}/text-to-3d`,
        "3d",
        (r) => ({ prompt: r.prompt, ...TRIPO_STANDARD }),
        undefined,
        "text",
      ),
      route(
        provider,
        `${prefix}/image-to-3d`,
        "3d",
        () => TRIPO_STANDARD,
        (r) => (provider === "wavespeed" ? { image: r.image } : { image_url: r.image }),
        "image",
      ),
    ];
  }),
};

export const PORTABLE_MODELS: readonly PortableModel[] = [
  seedance25,
  klingPreview,
  klingV3("pro", "Kling v3 Pro"),
  klingV3("standard", "Kling v3 Standard"),
  klingV3("4k", "Kling v3 4K"),
  tripo,
];

export function portableModel(
  id: string,
  models: readonly PortableModel[] = PORTABLE_MODELS,
): PortableModel | undefined {
  return models.find((m) => m.id === id.trim().toLowerCase());
}

export const routeCommand = (provider: RouteProvider): RouteCommand => `${provider} run`;
export const offeringId = (r: Pick<PortableRoute, "provider" | "model">) =>
  `${r.provider}:${r.model}`;
export const isRemoteMedia = isUrl;
