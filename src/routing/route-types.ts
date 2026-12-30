/**
 * Contract of `multix.route/v1`: which verified provider routes can serve one
 * exact media request, why each other one cannot, and in which order an opted-in
 * policy would use them. Runtime-neutral: the CLI and the server build the
 * same plan from the same inputs. A plan sends nothing and grants nothing.
 */

import type { CostPolicy } from "../budget/command-cost.js";

export const ROUTE_SCHEMA = "multix.route/v1";

export const ROUTE_TASKS = ["video", "image-to-video", "3d"] as const;
export type RouteTask = (typeof ROUTE_TASKS)[number];

/** How an opted-in run picks among approved routes. */
export const ROUTE_POLICIES = ["priority", "price", "latency", "reliability"] as const;
export type RoutePolicy = (typeof ROUTE_POLICIES)[number];

export const ROUTE_PROVIDERS = ["fal", "atlas", "wavespeed"] as const;
export type RouteProvider = (typeof ROUTE_PROVIDERS)[number];

/** The provider command every route runs, with the model as its argument and a JSON body. */
export type RouteCommand = `${RouteProvider} run`;

/** One media request, in terms no provider owns. */
export interface RouteRequest {
  task: RouteTask;
  /** Portable model id (route-models.ts), e.g. `kling-v3-pro`. */
  model: string;
  prompt?: string;
  /** First frame, or the subject of a 3D model: a URL, or a local path in the CLI. */
  image?: string;
  end_image?: string;
  /** Ordered reference images for a composite first frame, distinct from exact frames. */
  image_urls?: string[];
  duration_s?: number;
  resolution?: string;
  aspect_ratio?: string;
  audio?: boolean;
  /** Required processing region; a route that does not state it is excluded. */
  region?: string;
}

/** The settings every route of a plan sends, defaults filled in. */
export interface RouteConfig {
  duration_s?: number;
  resolution?: string;
  aspect_ratio?: string;
  audio?: boolean;
}

/** What one provider run needs: the JSON body and the fields that upload a local file. */
export interface RouteBody {
  input: Record<string, unknown>;
  /** Atlas Cloud's endpoint for the model, so a run needs no model list to find it. */
  endpoint?: "image" | "video";
  files?: Record<string, string>;
}

/** Runs of one route seen by the caller's own ledger. */
export interface RouteEvidence {
  offering: string;
  operations: number;
  completed: number;
  success_rate: number | null;
  p50_s: number | null;
  p95_s: number | null;
  cost_per_success_usd: number | null;
  last_at?: string;
}

export interface RoutePrice {
  status: "priced" | "unknown";
  usd: number | null;
  /** proven: the run cannot cost more; estimated: the provider may bill more. */
  upper_bound: "proven" | "estimated" | "none";
  source?: string;
  last_checked?: string;
  reason?: string;
  notes?: string[];
}

export interface RouteCandidate {
  /** `<provider>:<model>`, as the catalogue names it. */
  offering: string;
  provider: RouteProvider;
  model: string;
  command: RouteCommand;
  config: RouteConfig;
  /** Provider schema the mapping was checked against, and when. */
  verified: { source: string; checked: string };
  /** The caller allows a routed run to use this provider. */
  approved: boolean;
  price: RoutePrice;
  evidence: Omit<RouteEvidence, "offering"> & {
    /** none, low (not enough to rank) or enough. */
    sample: "none" | "low" | "enough";
  };
  /** Shared review average, only when asked for and only from enough accounts. */
  reviews?: { average: number | null; accounts: number; counted: boolean };
  /** 1-based position under the policy; absent when the policy cannot rank it. */
  rank?: number;
  /** Why it is ranked, not ranked, or could not run now. */
  reasons: string[];
}

export interface ExcludedRoute {
  offering: string;
  provider: string;
  model: string;
  reasons: string[];
}

export interface RoutePlan {
  schema: typeof ROUTE_SCHEMA;
  model: string;
  task: RouteTask;
  config: RouteConfig;
  policy: RoutePolicy;
  cost_policy: CostPolicy;
  max_cost_usd: number | null;
  approved_providers: RouteProvider[];
  candidates: RouteCandidate[];
  excluded: ExcludedRoute[];
  /** Offerings a routed run may use, in order; empty when none qualifies. */
  order: string[];
  selected: string | null;
  explanation: string[];
  note: string;
}

export const ROUTE_NOTE =
  "Advice only: this plan sent nothing. Prices are the provider's list prices or estimates; success, latency and cost per success are what your own multix runs observed, and say nothing about output quality. Unknown stays unknown.";
