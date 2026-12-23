import type { InputSpec } from "../../capabilities/capability-types.js";

// The generic fal runner checks --input against the same registry as fal 3d.
// Keep optional fields scoped to the endpoints that accept them.
const shared = {
  geometry_resolution: { type: "string", values: ["standard", "2k", "4k"] },
  should_remesh: { type: "boolean", default: false },
  topology: { type: "string", values: ["quad", "triangle"], default: "triangle" },
  target_polycount: { type: "integer", default: 30000 },
  decimation_mode: { type: "integer", values: [1, 2, 3, 4] },
  target_formats: { type: "array", note: "1-6 of glb, obj, fbx, stl, usdz, 3mf" },
  auto_size: { type: "boolean", default: false },
  origin_at: { type: "string", values: ["bottom", "center"] },
  add_low_poly: { type: "boolean", default: false },
  low_poly_detail: { type: "string", values: ["high", "low"] },
  low_poly_target_formats: { type: "array", note: "up to 3 of glb, fbx, usdz" },
  enable_pbr: { type: "boolean", default: false },
  texture_model: { type: "string", values: ["meshy-7", "meshy-n1", "meshy-6-lite"] },
  texture_resolution: { type: "string", values: ["2k", "4k", "8k"], default: "2k" },
  texture_prompt: { type: "string", max_length: 800 },
  texture_image_url: { type: "string" },
  alpha_thumbnail: { type: "boolean", default: false },
  thumbnail_resolution: { type: "integer", values: [512, 1024], default: 512 },
  pose_mode: { type: "string", values: ["a-pose", "t-pose", ""], default: "" },
  enable_rigging: { type: "boolean", default: false },
  rigging_height_meters: { type: "number", default: 1.7 },
  include_fingers: { type: "boolean", default: false },
  skeleton_template: {
    type: "string",
    values: [
      "mixamo",
      "ue5_mannequin",
      "unity_humanoid",
      "maya_human_ik",
      "blender_rigify_basic_human",
      "max_biped",
      "cc5_hd_neutral_base",
      "daz_genesis9",
      "meshyrig",
    ],
  },
  enable_animation: { type: "boolean", default: false },
  animation_action_id: { type: "integer", default: 92 },
  enable_safety_checker: { type: "boolean", default: true },
} as const;

const imageOptions = {
  ...shared,
  image_enhancement: { type: "boolean", default: true },
  symmetry_mode: { type: "string", values: ["off", "auto", "on"], default: "auto" },
  should_texture: { type: "boolean", default: true },
  multi_view_thumbnails: { type: "boolean", default: false },
  is_a_t_pose: { type: "boolean", default: false },
  save_pre_remeshed_model: { type: "boolean", default: false },
} as const;

export const MESHY_V75_OPTIONS: Record<
  "image" | "multiImage" | "text",
  Record<string, InputSpec>
> = {
  image: {
    ...imageOptions,
    model_type: { type: "string", values: ["standard"], default: "standard" },
  },
  multiImage: {
    ...imageOptions,
    texture_model: { type: "string", values: ["meshy-7", "meshy-n1"] },
    texture_image_urls: { type: "array", note: "1-4 texture references" },
  },
  text: {
    ...shared,
    enable_prompt_expansion: { type: "boolean", default: false },
    mode: { type: "string", values: ["preview", "full"], default: "full" },
  },
};
