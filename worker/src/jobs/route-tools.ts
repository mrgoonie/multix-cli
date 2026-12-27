/**
 * multix_route (compare provider routes; reads only) and multix_route_run
 * (run one of the approved routes). The payloads are those of
 * `multix catalog route` and /api/v1/routes; the work is in route-runner.ts.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COST_POLICIES } from "../../../src/budget/command-cost.js";
import { ValidationError } from "../../../src/core/errors.js";
import { DEFAULT_ATTEMPTS, FALLBACK_FLAG, MAX_ATTEMPTS } from "../../../src/routing/route-gate.js";
import { routeModelsView } from "../../../src/routing/route-models-view.js";
import { PORTABLE_MODELS } from "../../../src/routing/route-models.js";
import { ROUTE_POLICIES, ROUTE_PROVIDERS, ROUTE_TASKS } from "../../../src/routing/route-types.js";
import { MAX_WAIT_SECONDS, PROJECT_RE } from "./job-runner.js";
import type { JobToolsContext } from "./job-runner.js";
import type { RunToolFn } from "./job-tools.js";
import { type RouteDeps, planRoute, planView, runRoute } from "./route-runner.js";
import { toolInput } from "./tool-input-schema.js";

const MODEL_IDS = PORTABLE_MODELS.map((m) => m.id).join(", ");

/** Fields of a plan and of a routed run; the REST routes check bodies with the same schema. */
export const ROUTE_FIELDS = {
  task: z.enum(ROUTE_TASKS).describe("video, image-to-video or 3d"),
  model: z
    .string()
    .max(100)
    .describe(
      `Portable model: ${MODEL_IDS}. A <provider>:<model> is not routed; use multix_run for it`,
    ),
  prompt: z.string().max(16_000).optional(),
  image_url: z
    .string()
    .max(2048)
    .optional()
    .describe("First frame, or the subject of a 3D model: a public https URL"),
  image_urls: z
    .array(z.string().max(2048))
    .min(1)
    .max(9)
    .optional()
    .describe(
      "image-to-video on fal Kling 4.5 Preview: ordered public HTTPS references for a composite first frame, mutually exclusive with exact frames",
    ),
  end_image_url: z.string().max(2048).optional().describe("image-to-video: last frame, https URL"),
  duration_s: z.number().int().min(1).max(60).optional(),
  resolution: z.string().max(20).optional().describe("e.g. 1080p; only models that offer a choice"),
  aspect_ratio: z.string().max(10).optional().describe("video: e.g. 16:9"),
  audio: z
    .boolean()
    .optional()
    .describe("Sound on or off; refused when no provider can promise it"),
  region: z.string().max(40).optional().describe("Only routes that state this processing region"),
  policy: z
    .enum(ROUTE_POLICIES)
    .optional()
    .describe(
      "priority (default: your providers order), price (cheapest verifiable), latency (p95) or reliability (success rate); the last two need enough of your own runs",
    ),
  providers: z
    .array(z.enum(ROUTE_PROVIDERS))
    .max(ROUTE_PROVIDERS.length)
    .optional()
    .describe("Providers a routed run may use, in order; no other one is ever used"),
  max_cost_usd: z.number().min(0).optional().describe("Cap for the whole request, every attempt"),
  cost_policy: z
    .enum(COST_POLICIES as ["strict", "estimate"])
    .optional()
    .describe(
      "strict (proven prices only, default) or estimate; estimate counts only where the operator allows uncapped runs",
    ),
  reviews: z
    .boolean()
    .optional()
    .describe("Show team and public review averages (from enough accounts); never used to rank"),
};

export const ROUTE_RUN_FIELDS = {
  ...ROUTE_FIELDS,
  fallback: z
    .boolean()
    .optional()
    .describe(
      "Try the next approved route after a refusal that proves nothing was bought; needs max_cost_usd",
    ),
  max_attempts: z
    .number()
    .int()
    .min(1)
    .max(MAX_ATTEMPTS)
    .optional()
    .describe(`With fallback: attempts in total (default ${DEFAULT_ATTEMPTS})`),
  wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).optional(),
  project: z.string().regex(PROJECT_RE).optional().describe("Label for usage reports and budgets"),
};

export function registerRouteTools(
  server: McpServer,
  deps: RouteDeps,
  jobs: JobToolsContext | undefined,
  runTool: RunToolFn,
): void {
  const { task, model, ...rest } = ROUTE_FIELDS;
  server.registerTool(
    "multix_route",
    {
      title: "Compare provider routes",
      description:
        "Compare the providers that can serve one exact media request (same model version, tier, length, resolution and sound). Sends nothing and costs nothing. candidates: price for this request (proven or estimated), what your own runs of each route showed (success, p95 time, cost per success, sample size, last run) and why each is ranked or not; excluded: why the others cannot serve it (no key, caps, region, another tier). selected is what multix_route_run would use under your policy and providers. Unknown stays unknown and nothing here rates output quality. Without task and model: the portable models and what each provider guarantees about refusals, charges and cancellation.",
      inputSchema: toolInput({ task: task.optional(), model: model.optional(), ...rest }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) =>
      runTool("multix_route", { task: args.task, model: args.model }, async () => {
        if (args.task === undefined && args.model === undefined) return routeModelsView();
        if (args.task === undefined || args.model === undefined) {
          throw new ValidationError("Give both task and model, or neither to list the models");
        }
        const { plan } = await planRoute({ ...args, task: args.task, model: args.model }, deps);
        return planView(plan, deps);
      }),
  );
  if (!jobs) return;
  server.registerTool(
    "multix_route_run",
    {
      title: "Run on an approved provider route",
      description: `Run one media request on the provider your policy selects among the providers you list; costs money like multix_run. It never changes the model, tier, length, resolution or sound, and never uses a provider you did not list. Compare first with multix_route. The answer is the job of the last attempt (poll multix_job_status while it runs) plus plan and routing: every attempt, its receipt and why the run stopped. fallback: true tries the next route only after a refusal that proves nothing was bought, only while this call waits, within max_cost_usd; a timeout, an accepted job that failed or an unknown charge always stops. Fallback is ${deps.limits.routeFallback ? "available" : `off on this server (${FALLBACK_FLAG})`}. If this call fails or times out, read the jobs of its trace before you send it again.`,
      inputSchema: toolInput(ROUTE_RUN_FIELDS),
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async (args) =>
      runTool("multix_route_run", { task: args.task, model: args.model }, async () =>
        runRoute(args, jobs, deps),
      ),
  );
}
