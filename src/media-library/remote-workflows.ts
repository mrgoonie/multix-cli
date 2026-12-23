/**
 * Client of a multix server's skill workflows (`/api/v1/workflows`,
 * `/workflow-authorizations`, `/workflow-runs`). Everything runs on the
 * server with the keys saved there; this only asks and waits.
 */

import { pollUntil } from "../core/async-poll.js";

export interface WorkflowInputSpec {
  type: "string" | "integer" | "number" | "boolean" | "url";
  required?: boolean;
  description?: string;
  default?: string | number | boolean;
  enum?: (string | number)[];
}

export interface WorkflowAuthorization {
  uri: string;
  revision: number;
  digest: string;
  max_cost_usd: number | null;
  cost_policy: string;
  granted_at: string;
}

export interface RemoteWorkflow {
  uri: string;
  owner: string;
  skill: string;
  revision: number;
  digest: string;
  description: string | null;
  inputs: Record<string, WorkflowInputSpec>;
  steps: { id: string; command?: string }[];
  expanded_steps?: { id: string; step: string; depends_on: string[] }[];
  authorized: boolean;
  authorization: WorkflowAuthorization | null;
}

export type Matrix = Record<string, string | number | boolean>;

export interface WorkflowPlan {
  revision: number;
  digest: string;
  authorized: boolean;
  concurrency: number;
  steps: {
    id: string;
    matrix?: Matrix;
    depends_on: string[];
    command: string;
    provider: string | null;
    model: string | null;
    cost: { status: "proven" | "estimated" | "unknown"; high_usd: number | null; reason?: string };
  }[];
  cost: {
    known_usd: number;
    estimated_usd: number;
    unknown_steps: string[];
    expected_usd: number | null;
    high_usd: number | null;
    max_cost_usd: number | null;
  };
  ok: boolean;
  refused?: { step: string | null; code: string; message: string };
}

export interface WorkflowRunState {
  run_id: string;
  status: "running" | "succeeded" | "failed" | "canceled";
  uri: string;
  steps: {
    id: string;
    command: string;
    status: string;
    job_id: string | null;
    outputs: { name: string; url: string | null }[];
    error?: string;
    note?: string;
    matrix?: Matrix;
  }[];
  unresolved_steps?: string[];
  replayed?: boolean;
  error?: string;
}

/** The terms of an authorization, or of a plan made before one. */
export interface WorkflowTerms {
  max_cost_usd?: number;
  cost_policy?: string;
}

export interface WorkflowStart {
  uri: string;
  inputs: Record<string, unknown>;
  idempotency_key: string;
  reuse?: boolean;
}

type Call = <T>(
  path: string,
  options?: { method?: "GET" | "POST" | "DELETE"; body?: unknown },
) => Promise<T>;

const RUNS = "/workflow-runs";
const runPath = (id: string, action = "") => `${RUNS}/${encodeURIComponent(id)}${action}`;

export class RemoteWorkflows {
  constructor(private readonly call: Call) {}

  describe(uri: string): Promise<RemoteWorkflow> {
    return this.call(`/workflows?${new URLSearchParams({ uri })}`);
  }

  plan(request: { uri: string; inputs: object } & WorkflowTerms): Promise<WorkflowPlan> {
    return this.call("/workflows/plan", { method: "POST", body: request });
  }

  authorize(
    request: { uri: string; revision: number; digest: string } & WorkflowTerms,
  ): Promise<{ authorization: WorkflowAuthorization }> {
    return this.call("/workflow-authorizations", { method: "POST", body: request });
  }

  revoke({ owner, skill }: RemoteWorkflow): Promise<{ revoked: boolean }> {
    return this.call(`/workflow-authorizations/${owner}/${skill}`, { method: "DELETE" });
  }

  list(): Promise<{
    runs: { run_id: string; status: string; uri: string; created_at: string }[];
    authorizations: WorkflowAuthorization[];
  }> {
    return this.call(RUNS);
  }

  start(request: WorkflowStart): Promise<WorkflowRunState> {
    return this.call(RUNS, { method: "POST", body: request });
  }

  status(id: string): Promise<WorkflowRunState> {
    return this.call(runPath(id));
  }

  cancel(id: string): Promise<WorkflowRunState> {
    return this.call(runPath(id, "/cancel"), { method: "POST" });
  }

  record(id: string): Promise<Record<string, unknown>> {
    return this.call(runPath(id, "/record"));
  }

  /** The run once it has ended. Reading it is what moves it on. */
  async end(run: WorkflowRunState, timeoutMs: number): Promise<WorkflowRunState> {
    if (run.status !== "running") return run;
    return pollUntil({
      fetchStatus: () => this.status(run.run_id),
      isTerminal: ({ status }) => status !== "running",
      timeoutMs,
      maxIntervalMs: 10_000,
      resumeHint: `Its running steps go on, and later steps start when it is read again: multix workflow status ${run.run_id} --wait`,
    });
  }
}
