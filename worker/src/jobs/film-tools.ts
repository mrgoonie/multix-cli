/** Focused MCP interfaces to the same submission and library services as REST. */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ValidationError } from "../../../src/core/errors.js";
import type { Limits } from "../config.js";
import type { LibraryToolsContext } from "../library/library-tools.js";
import { DEFAULT_WAIT_SECONDS, type JobToolsContext, MAX_WAIT_SECONDS } from "./job-runner.js";
import { type RunToolFn, idempotencyKeySchema } from "./job-tools.js";
import type { RunRequest } from "./run-argv-builder.js";
import { submitRun } from "./submit-run.js";
import { toolInput } from "./tool-input-schema.js";

const controls = {
  estimate: z.boolean().optional(),
  max_cost_usd: z.number().nonnegative().optional(),
  reuse: z.boolean().optional(),
  project: z.string().optional(),
  idempotency_key: idempotencyKeySchema,
  wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).optional(),
};
type Controls = z.infer<z.ZodObject<typeof controls>>;
const media = z.string().max(2048);
const record = z.record(z.string(), z.unknown());
const n = z.number().int().nonnegative().optional();

export function registerFilmTools(
  server: McpServer,
  limits: Limits,
  jobs: JobToolsContext | undefined,
  library: LibraryToolsContext | undefined,
  call: RunToolFn,
) {
  function submit(request: RunRequest, c: Controls) {
    if (!jobs) throw new ValidationError("Jobs unavailable");
    return submitRun(jobs, limits, {
      request,
      estimate: c.estimate,
      maxCostUsd: c.max_cost_usd,
      reuse: c.reuse,
      project: c.project,
      idempotencyKey: c.idempotency_key,
      waitSeconds: c.wait_seconds ?? DEFAULT_WAIT_SECONDS,
    });
  }
  if (jobs)
    server.registerTool(
      "multix_decide",
      {
        title: "Evaluate questions with Gemini Decisions",
        description:
          "One paid request with shared media/text. Questions by ID, each with type noul, choice or score, instructions and criteria. Set estimate first. Read the video-qa skill for examples.",
        inputSchema: toolInput({
          ...controls,
          questions: record,
          text: z.string().optional(),
          files: z.array(media).optional(),
          model: z.enum(["gemini-decision-2", "gemini-decision-1"]).optional(),
          resolution: z.enum(["low", "medium", "high"]).optional(),
        }),
        annotations: { readOnlyHint: false, openWorldHint: true },
      },
      async (args) =>
        call("multix_decide", {}, async () => {
          const { text, files, model, resolution } = args;
          return submit(
            {
              command: "gemini decide",
              options: {
                questions: JSON.stringify(args.questions),
                ...(text && { text }),
                ...(model && { model }),
                ...(resolution && { resolution }),
              },
              ...(files && { inputs: { files } }),
            },
            args,
          );
        }),
    );
  if (!library) return;
  server.registerTool(
    "multix_video_qa",
    {
      title: "Score shots and recover usable ranges",
      description:
        "judge/defects are paid jobs on a library video. Use options.hybrid for FFmpeg checks and Helium review, frame-questions for midpoint IDs in rubric-json, or query for an action. history/save by id, rank/salvage from saved QA, search by exact observed query. Read video-qa via multix_skills first.",
      inputSchema: toolInput({
        ...controls,
        op: z.enum(["judge", "defects", "save", "history", "rank", "salvage", "search"]),
        video: media.optional(),
        reference: z.array(media).optional(),
        storyboard: media.optional(),
        options: z.record(z.string(), z.union([z.string(), z.boolean(), z.number()])).optional(),
        id: z.string().optional(),
        version: z.union([z.string(), z.number().int().positive()]).optional(),
        key: z.string().optional(),
        report: record.optional(),
        query: z.string().optional(),
        preset: z.string().optional(),
        min_seconds: z.number().nonnegative().optional(),
        top: n,
        handle_frames: n,
        planner: z.boolean().optional(),
        detail: z.enum(["compact", "standard", "full"]).optional(),
        limit: n,
        cursor: z.string().optional(),
      }),
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async (args) =>
      call("multix_video_qa", { op: args.op }, async () => {
        const { op, id, version, video, reference, storyboard, options, preset, query, detail } =
          args;
        if (op === "judge" || op === "defects") {
          if (!video) throw new ValidationError("Supply a library video");
          return submit(
            {
              command: `video ${op}`,
              inputs: { video, ...(reference && { reference }), ...(storyboard && { storyboard }) },
              options: {
                ...options,
                ...(query !== undefined && { action: query }),
                ...(preset && { preset }),
                ...(detail && { detail }),
              },
            },
            args,
          );
        }
        const { analyses } = library.library;
        if (op === "save") {
          if (args.estimate)
            throw new ValidationError("save writes a report. No estimate is necessary");
          const saved = await analyses.saveQa(id, args.report, version);
          await library.record("library.qa_saved", saved.id);
          return saved;
        }
        if (op === "history") return analyses.history(id, args);
        return analyses.selectQa({ ...args, action: query });
      }),
  );
}
