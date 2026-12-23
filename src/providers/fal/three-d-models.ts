import type { InputSpec } from "../../capabilities/capability-types.js";
import { MESHY_V75_OPTIONS } from "./meshy-v75-options.js";

/**
 * fal.ai 3D presets, each checked against the endpoint's queue OpenAPI schema
 * (`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=<id>`).
 * `output` is the schema's primary mesh field; `formats` the files it can hold.
 */
export interface Fal3dPreset {
  id: string;
  mode: "text" | "image" | "multi-image";
  field: "prompt" | "image_url" | "image_urls" | "input_image_url";
  maxImages: number;
  maxPromptLength?: number;
  options?: Readonly<Record<string, InputSpec>>;
  verifiedAt?: string;
  output: "model_mesh" | "model_glb" | "model_obj";
  formats: readonly string[];
}

/** Tripo returns GLB or FBX in `model_mesh`; Hi3D's `export_format` picks one of these. */
const TRIPO = { output: "model_mesh", formats: ["glb", "fbx"] } as const;
const HI3D = {
  output: "model_mesh",
  formats: ["glb", "obj", "stl", "fbx", "usdz", "3mf"],
} as const;
/** Hunyuan's `model_glb` holds GLB when available, otherwise OBJ. */
const HUNYUAN = { output: "model_glb", formats: ["glb", "obj"] } as const;
const MESHY = { output: "model_glb", formats: ["glb"] } as const;
const MESHY_VERSIONS = [
  { version: "v7" },
  { version: "v7.1" },
  { version: "v7.5", verifiedAt: "2026-12-21", maxPromptLength: 800, options: MESHY_V75_OPTIONS },
];
export const FAL_3D_PRESETS: readonly Fal3dPreset[] = [
  { id: "tripo3d/h3.1/image-to-3d", mode: "image", field: "image_url", maxImages: 1, ...TRIPO },
  {
    id: "tripo3d/h3.1/multiview-to-3d",
    mode: "multi-image",
    field: "image_urls",
    maxImages: 4,
    ...TRIPO,
  },
  { id: "tripo3d/h3.1/text-to-3d", mode: "text", field: "prompt", maxImages: 0, ...TRIPO },
  { id: "hitem3d/hi3d/v3.0/image-to-3d", mode: "image", field: "image_url", maxImages: 1, ...HI3D },
  { id: "hitem3d/hi3d/image-to-3d", mode: "image", field: "image_url", maxImages: 1, ...HI3D },
  {
    id: "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d",
    mode: "image",
    field: "input_image_url",
    maxImages: 1,
    ...HUNYUAN,
  },
  {
    id: "fal-ai/hunyuan-3d/v3.1/rapid/text-to-3d",
    mode: "text",
    field: "prompt",
    maxImages: 0,
    // This endpoint's schema has no model_glb: the mesh comes back as OBJ.
    output: "model_obj",
    formats: ["obj"],
  },
  {
    id: "fal-ai/hunyuan-3d/v3.1/pro/image-to-3d",
    mode: "image",
    field: "input_image_url",
    maxImages: 1,
    ...HUNYUAN,
  },
  {
    id: "fal-ai/hunyuan-3d/v3.1/pro/text-to-3d",
    mode: "text",
    field: "prompt",
    maxImages: 0,
    ...HUNYUAN,
  },
  ...MESHY_VERSIONS.flatMap(({ version, verifiedAt, maxPromptLength, options }): Fal3dPreset[] => [
    {
      id: `meshy/${version}/image-to-3d`,
      mode: "image",
      field: "image_url",
      maxImages: 1,
      options: options?.image,
      verifiedAt,
      ...MESHY,
    },
    {
      id: `meshy/${version}/multi-image-to-3d`,
      mode: "multi-image",
      field: "image_urls",
      maxImages: 4,
      options: options?.multiImage,
      verifiedAt,
      ...MESHY,
    },
    {
      id: `meshy/${version}/text-to-3d`,
      mode: "text",
      field: "prompt",
      maxImages: 0,
      options: options?.text,
      maxPromptLength,
      verifiedAt,
      ...MESHY,
    },
  ]),
];
