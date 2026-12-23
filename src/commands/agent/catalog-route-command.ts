/**
 * `multix catalog route <task>`: which providers can serve one exact request
 * of a portable model, what each would cost and how each did in your own runs.
 * Advice only: it sends nothing to a provider and needs no key.
 */

import type { Command } from "commander";
import { usd } from "../../agent/cost-preflight.js";
import { run } from "../../agent/run-state.js";
import { COST_POLICIES, parseCostPolicy, parseMaxCost } from "../../budget/command-cost.js";
import { PROVIDER_CONFORMANCE } from "../../routing/provider-conformance.js";
import { PORTABLE_MODELS } from "../../routing/route-models.js";
import { parseProviders, planRoutes } from "../../routing/route-plan.js";
import { ROUTE_POLICIES, type RoutePlan } from "../../routing/route-types.js";
import {
  ROUTE_PROVIDERS_ENV,
  atlasPrices,
  localEvidence,
  parsePolicy,
  routeRequest,
} from "../generate/route-run.js";
import { groupReady } from "./provider-group-keys.js";

interface RouteFlags {
  model?: string;
  route: string;
  routeProviders?: string;
  routeRegion?: string;
  image?: string;
  duration?: string;
  resolution?: string;
  aspectRatio?: string;
  generateAudio?: boolean;
  budget?: string;
  costPolicy?: string;
}

function printPlan(plan: RoutePlan): void {
  const settings = Object.entries(plan.config).map(([k, v]) => `${k} ${v}`);
  console.log(`${plan.model} ${plan.task}${settings.length ? ` (${settings.join(", ")})` : ""}`);
  for (const line of plan.explanation) console.log(line);
  for (const c of plan.candidates) {
    const price =
      c.price.usd === null
        ? "price unknown"
        : `${usd(c.price.usd)}${c.price.upper_bound === "proven" ? "" : " (estimate)"}`;
    const e = c.evidence;
    const seen = e.operations
      ? `${e.completed}/${e.operations} ok, p95 ${e.p95_s ?? "-"}s, ${e.cost_per_success_usd === null ? "cost per success unknown" : `${usd(e.cost_per_success_usd)}/success`}, last ${e.last_at?.slice(0, 10)}`
      : "no runs seen";
    console.log(`\n${c.rank ? `${c.rank}.` : "- "} ${c.offering}  ${price}  ${seen}`);
    for (const reason of c.reasons) console.log(`     ${reason}`);
  }
  if (plan.excluded.length) console.log("\nCannot serve this request:");
  for (const x of plan.excluded) console.log(`   ${x.offering}: ${x.reasons.join("; ")}`);
  console.log(`\n${plan.note}`);
}

export function registerRouteCommand(catalog: Command): void {
  catalog
    .command("route")
    .description(
      "Compare the providers that can serve one exact request of a portable model, with price, your own runs and the reason for each exclusion; sends nothing",
    )
    .argument("[task]", "Task: video|3d")
    .option("--model <id>", `Portable model: ${PORTABLE_MODELS.map((m) => m.id).join(", ")}`)
    .option("--route <policy>", `Order by: ${ROUTE_POLICIES.join(", ")}`, "price")
    .option(
      "--route-providers <list>",
      `Providers you accept, in order (default: ${ROUTE_PROVIDERS_ENV})`,
    )
    .option("--route-region <region>", "Only routes that state this processing region")
    .option("--image <path|url>", "First frame, or the subject of a 3D model")
    .option("--duration <s>", "Video length in seconds")
    .option("--resolution <res>", "Resolution, e.g. 1080p")
    .option("--aspect-ratio <ratio>", "Aspect ratio, e.g. 16:9")
    .option("--generate-audio", "With sound")
    .option("--no-generate-audio", "Without sound")
    .option("--budget <usd>", "Show which routes fit this cap")
    .option("--cost-policy <policy>", `With a cap or --route price: ${COST_POLICIES.join(" or ")}`)
    .action(async (task: string | undefined, opts: RouteFlags) => {
      if (!task || !opts.model) {
        const models = PORTABLE_MODELS.map((m) => ({
          id: m.id,
          name: m.name,
          tasks: m.tasks,
          providers: [...new Set(m.routes.map((r) => r.provider))],
          ...(m.duration ? { duration_s: m.duration } : {}),
          ...(m.resolutions ? { resolutions: m.resolutions.values } : {}),
          ...(m.aspect_ratios ? { aspect_ratios: m.aspect_ratios.values } : {}),
          audio: m.audio?.control === "switch",
        }));
        if (run.json) {
          console.log(
            JSON.stringify({
              schema: "multix.route-models/v1",
              models,
              conformance: PROVIDER_CONFORMANCE,
            }),
          );
          return;
        }
        for (const m of models) {
          console.log(`${m.id}  ${m.tasks.join(", ")}  ${m.providers.join(", ")}`);
        }
        console.log("\nCompare one: multix catalog route video --model kling-v3-pro --duration 5");
        return;
      }
      const { route, ...flags } = opts;
      const request = routeRequest(task, [], { ...flags, image: opts.image ? [opts.image] : [] });
      const prices = await atlasPrices(task, false);
      const { plan } = planRoutes({
        request,
        advisory: true,
        policy: parsePolicy(route),
        approved: parseProviders(opts.routeProviders ?? process.env[ROUTE_PROVIDERS_ENV]),
        ready: groupReady,
        ...(opts.budget !== undefined ? { max_cost_usd: parseMaxCost(opts.budget) } : {}),
        cost_policy: parseCostPolicy(opts.costPolicy),
        evidence: localEvidence(),
        priceDefaults: (r) => (r.provider === "atlas" && prices ? prices : {}),
      });
      if (run.json) console.log(JSON.stringify(plan));
      else printPlan(plan);
    });
}
