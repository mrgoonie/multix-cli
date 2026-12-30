/**
 * MCP surface. A fresh server is built per request (stateless Streamable
 * HTTP). Every tool is a CLI runner tool (jobs/job-tools.ts): multix_catalog,
 * multix_run, multix_job_status and multix_job_cancel, with job state in a
 * per-job Durable Object. Servers answering protocol 2026-07-28 requests also
 * offer MCP Events (events/events-methods.ts) when the deployment has the
 * subscription store. Every server serves the skills catalog
 * (skills/skills-methods.ts) as resources and the read-only multix_skills
 * tool; modern servers also declare the MCP Skills Extension and answer
 * skills/list, skills/get and resources/directory/read. With an account
 * registry, multix_skills_manage authors the caller's own skills and
 * multix_workflow runs skill workflows the caller authorized over REST. With
 * the server's review store, multix_model_review writes team and public
 * catalogue reviews and notes (reviews/review-tool.ts). multix_presets keeps
 * the caller's model presets, which multix_run applies when a run names no
 * model (presets/). multix_prompts is the caller's prompt library (prompts/).
 * The multix_library tools read, add to, sort and
 * share the caller's media library (library/), where this server has one.
 * multix_model_discovery reads what providers list now
 * (jobs/server-discovery.ts). multix_route compares the providers that can
 * serve one exact request and multix_route_run uses one the caller approved
 * (jobs/route-tools.ts).
 */

import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/server/validators/cf-worker";
import type { DiscoveryDeps } from "../../src/catalog/discovery/discovery-service.js";
import type { PriceFeedDeps } from "../../src/catalog/feeds/price-feed.js";
import { type ErrorInfo, classifyError, classifyMessage } from "../../src/core/error-classify.js";
import { BudgetError, MultixError, ValidationError } from "../../src/core/errors.js";
import { type Env, limitsFrom, secretValues } from "./config.js";
import { type EventsContext, registerEventMethods } from "./events/events-methods.js";
import { registerDiscoveryTool } from "./jobs/discovery-tool.js";
import { registerFilmTools } from "./jobs/film-tools.js";
import type { JobToolsContext } from "./jobs/job-runner.js";
import { registerJobTools } from "./jobs/job-tools.js";
import { registerRerunTool } from "./jobs/rerun-tool.js";
import { registerRouteTools } from "./jobs/route-tools.js";
import { registerCostTool } from "./library/cost-tools.js";
import { LibraryError, type LibraryErrorCode } from "./library/library-errors.js";
import { type LibraryToolsContext, registerLibraryTools } from "./library/library-tools.js";
import type { PresetStore } from "./presets/preset-store.js";
import { registerPresetsTool } from "./presets/presets-tool.js";
import type { PromptService } from "./prompts/prompt-service.js";
import { registerPromptsTool } from "./prompts/prompts-tool.js";
import { logEvent, sanitizeText } from "./redaction.js";
import { registerReviewTool } from "./reviews/review-tool.js";
import type { ReviewsContext } from "./reviews/shared-review-service.js";
import type { SkillsContext } from "./skills/skill-catalog.js";
import type { AuthoringContext } from "./skills/skill-manager.js";
import { registerSkillsManageTool } from "./skills/skills-manage-tool.js";
import {
  registerSkillMethods,
  registerSkillResources,
  skillsCapabilities,
} from "./skills/skills-methods.js";
import { registerSkillsTool } from "./skills/skills-tool.js";
import { registerWorkflowTool } from "./skills/workflow-tool.js";

export const SERVER_NAME = "multix";

export interface ServerDeps {
  version: string;
  /** The caller's job context; the job tools are registered only when present. */
  jobs?: JobToolsContext;
  /**
   * Protocol era of the request: `modern` (2026-07-28, negotiated through
   * server/discover) or `legacy` (2025 initialize handshake). Defaults to legacy.
   */
  era?: "legacy" | "modern";
  /** The caller's MCP Events context; events are offered only to modern requests when present. */
  events?: EventsContext;
  /** The caller's skills context; built-in skills only when absent. */
  skills?: SkillsContext;
  /** The caller's own skills registry; multix_skills_manage and multix_workflow are registered only when present. */
  authoring?: AuthoringContext;
  /** The server's team and public catalogue reviews; multix_model_review only when present. */
  reviews?: ReviewsContext;
  /** The caller's model presets; multix_presets only when present, and multix_run then applies them. */
  presets?: PresetStore;
  /** The caller's media library; its tools only when present. */
  library?: LibraryToolsContext;
  /** The caller's prompt library; multix_prompts only when present. */
  prompts?: PromptService;
  /** Provider discovery; multix_model_discovery only when present. */
  discovery?: DiscoveryDeps;
  /** Third-party price quotes of multix_model_catalog; absent = turned off. */
  priceFeed?: PriceFeedDeps;
}

function ok(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

/** Library failures clear on their own (or by waiting) only for these codes. */
const RETRYABLE_LIBRARY_ERRORS = new Set<LibraryErrorCode>(["busy", "storage_error"]);

/** The library's own code, the same one its REST API answers with. */
function libraryError({ code, message }: LibraryError): CallToolResult {
  const retryable = RETRYABLE_LIBRARY_ERRORS.has(code);
  return {
    isError: true,
    content: [{ type: "text", text: message }],
    structuredContent: { error: { code, message, retryable, hint: message } },
  };
}

/** Server-side refusals the CLI classifier does not know: both clear on their own. */
function classifyToolError(message: string): ErrorInfo {
  if (/^(busy|server at capacity|rate limited):/.test(message)) {
    return { ...classifyMessage(message), code: "RATE_LIMITED", retryable: true, hint: message };
  }
  return classifyMessage(message);
}

/** The CLI's budget hints name CLI flags; a tool caller sets multix_run's own fields. */
const BUDGET_HINTS: Partial<Record<string, string>> = {
  BUDGET_REQUIRED:
    "Nothing was started. Call multix_run again with max_cost_usd, a number of USD next to command (not in options); estimate: true shows the price first.",
  BUDGET_UNPROVEN:
    'Nothing was started, and a higher max_cost_usd does not help: the price is unknown or is not a proven ceiling. The message says why; change the option it names, or for a run the caps bound pass cost_policy "estimate".',
  BUDGET_EXCEEDED:
    "Nothing was started: the price is over max_cost_usd. Raise it to the amount in the message, or pick cheaper options (estimate: true shows the price).",
};

/**
 * Tool error: the message stays the text content; structuredContent adds the
 * same classification the CLI's --json envelope uses (code, retryable, hint),
 * so agents branch on a code instead of parsing prose.
 */
function toolError(message: string, budgetCode?: string, validation = false): CallToolResult {
  const info = validation
    ? classifyError(new ValidationError(message))
    : classifyToolError(message);
  const code = budgetCode ?? info.code;
  return {
    isError: true,
    content: [{ type: "text", text: message }],
    structuredContent: {
      error: {
        code,
        message,
        retryable: info.retryable,
        hint: BUDGET_HINTS[code] ?? info.hint,
        ...(info.retry_after_s !== undefined ? { retry_after_s: info.retry_after_s } : {}),
      },
    },
  };
}

/**
 * Run a tool body, turning failures into MCP tool errors. Expected errors
 * (validation, job not found, busy) keep their message after secret and
 * signed-URL scrubbing; anything else becomes a generic message. Messages
 * keep the CLI's --flag wording, since multix_run takes CLI option names.
 */
async function runTool(
  env: Env,
  tool: string,
  fields: Record<string, string | undefined>,
  body: () => Promise<Record<string, unknown>>,
): Promise<CallToolResult> {
  const started = Date.now();
  try {
    const payload = await body();
    logEvent("info", "tool_call", { tool, ...fields, ok: true, ms: Date.now() - started });
    return ok(payload);
  } catch (error) {
    const secrets = secretValues(env);
    const expected = error instanceof MultixError || error instanceof LibraryError;
    const raw = error instanceof Error ? error.message : String(error);
    const message = sanitizeText(raw, secrets);
    logEvent(expected ? "warn" : "error", "tool_call", {
      tool,
      ...fields,
      ok: false,
      ms: Date.now() - started,
      error: error instanceof Error ? error.name : "unknown",
      detail: message,
    });
    if (error instanceof LibraryError) return libraryError(error);
    return toolError(
      expected ? message : "Internal error while running the tool",
      error instanceof BudgetError ? error.code : undefined,
      tool === "multix_video_qa" && error instanceof ValidationError,
    );
  }
}

export function createMcpServer(env: Env, deps: ServerDeps): McpServer {
  const limits = limitsFrom(env);
  const events = deps.era === "modern" ? deps.events : undefined;
  const server = new McpServer(
    { name: SERVER_NAME, version: deps.version },
    {
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      capabilities: {
        // `events` is the MCP Events capability (not in the SDK's typed list).
        ...(events ? ({ events: {} } as Record<string, object>) : {}),
        ...(deps.era === "modern" ? skillsCapabilities() : { resources: {} }),
      },
    },
  );
  const skills: SkillsContext = deps.skills ?? { userId: "anonymous" };

  // `env` holds only the caller's own provider keys (toolEnvFor in index.ts).
  registerFilmTools(server, limits, deps.jobs, deps.library, (tool, fields, body) =>
    runTool(env, tool, fields, body),
  );
  registerJobTools(
    server,
    limits,
    env,
    deps.jobs,
    deps.reviews,
    (tool, fields, body) => runTool(env, tool, fields, body),
    deps.presets,
    deps.priceFeed,
  );
  registerRouteTools(
    server,
    { keys: env, limits, usage: deps.jobs?.usage, reviews: deps.reviews, now: deps.jobs?.now },
    deps.jobs,
    (tool, fields, body) => runTool(env, tool, fields, body),
  );
  if (deps.discovery) {
    registerDiscoveryTool(server, deps.discovery, (tool, fields, body) =>
      runTool(env, tool, fields, body),
    );
  }
  if (deps.presets) {
    registerPresetsTool(server, deps.presets, (tool, fields, body) =>
      runTool(env, tool, fields, body),
    );
  }
  if (deps.prompts) {
    registerPromptsTool(server, deps.prompts, deps.jobs, (tool, fields, body) =>
      runTool(env, tool, fields, body),
    );
  }
  if (deps.library) {
    registerLibraryTools(server, deps.library, (tool, fields, body) =>
      runTool(env, tool, fields, body),
    );
    registerCostTool(server, deps.library.library, (tool, fields, body) =>
      runTool(env, tool, fields, body),
    );
    if (deps.jobs) {
      registerRerunTool(server, deps.jobs, deps.library.library, limits, (tool, fields, body) =>
        runTool(env, tool, fields, body),
      );
    }
  }
  if (deps.reviews) {
    registerReviewTool(server, deps.reviews, (tool, fields, body) =>
      runTool(env, tool, fields, body),
    );
  }
  if (events) registerEventMethods(server, events);
  registerSkillResources(server, skills);
  if (deps.era === "modern") registerSkillMethods(server, skills);
  registerSkillsTool(server, skills, (tool, fields, body) => runTool(env, tool, fields, body));
  if (deps.authoring) {
    registerSkillsManageTool(server, deps.authoring, (tool, fields, body) =>
      runTool(env, tool, fields, body),
    );
    registerWorkflowTool(
      server,
      { ...deps.authoring, jobs: deps.jobs, limits },
      (tool, fields, body) => runTool(env, tool, fields, body),
    );
  }

  return server;
}
