/** The portable models routing knows and what each provider guarantees (runtime-neutral). */

import { PROVIDER_CONFORMANCE } from "./provider-conformance.js";
import { PORTABLE_MODELS } from "./route-models.js";

export function routeModelsView() {
  return {
    schema: "multix.route-models/v1" as const,
    models: PORTABLE_MODELS.map((m) => ({
      id: m.id,
      name: m.name,
      tasks: m.tasks,
      providers: [...new Set(m.routes.map((r) => r.provider))],
      ...(m.duration ? { duration_s: m.duration } : {}),
      ...(m.resolutions ? { resolutions: m.resolutions.values } : {}),
      ...(m.aspect_ratios ? { aspect_ratios: m.aspect_ratios.values } : {}),
      audio: m.audio?.control === "switch",
    })),
    conformance: PROVIDER_CONFORMANCE,
  };
}
