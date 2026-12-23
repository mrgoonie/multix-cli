/** The REST API with a two-step workflow graph for two aspect ratios, over jobs a test ends. */

import type { JobOutput, JobSpec, JobView } from "../src/jobs/job-protocol.js";
import type { JobNamespace } from "../src/jobs/job-store.js";
import type { ReportedFile } from "../src/library/library-types.js";
import { WORKFLOW_FILE } from "../src/skills/workflow-manifest.js";
import { send } from "./library-runs.js";
import { lineageSetup } from "./lineage-setup.js";
import { fakeRegistries, skillFiles } from "./skills-helpers.js";

export const URI = "skill://private/studio/SKILL.md";
/** Only a step that names its model can be answered with an earlier result. */
const MODEL = "gemini-2.5-flash-image";
const MANIFEST = {
  version: 2,
  inputs: { subject: { type: "string", required: true } },
  matrix: { ratio: ["16:9", "9:16"] },
  steps: [
    {
      id: "still",
      command: "gemini generate",
      matrix: ["ratio"],
      options: { model: MODEL, prompt: "{{inputs.subject}}", "aspect-ratio": "{{matrix.ratio}}" },
    },
    {
      id: "snow",
      command: "gemini image-to-image",
      matrix: ["ratio"],
      options: { model: MODEL, prompt: "add snow" },
      inputs: { ref: "{{steps.still.image[0]}}" },
    },
  ],
};
/** Every job makes another image. */
export const hashOf = (jobId: string) => jobId.replaceAll("-", "").repeat(2);
export const ALL = ["account", "jobs", "workflows", "workflows:authorize", "library:read", "usage"];

/** The API over jobs that run until `finishAll` ends them with one stored image each. */
export async function workflowRest() {
  const registries = fakeRegistries();
  const views = new Map<string, JobView>();
  const specs = new Map<string, JobSpec>();
  const jobs: JobNamespace = {
    getByName: (name) => ({
      startJob: async (spec) => {
        const known = views.get(name);
        if (known) return known;
        specs.set(name, spec);
        w.specs.set(name, spec);
        const view: JobView = { status: "running", createdAt: Date.now() };
        views.set(name, view);
        return view;
      },
      jobStatus: async () => views.get(name) ?? null,
      cancelJob: async () => views.get(name) ?? null,
    }),
  };
  const w = await lineageSetup({ MULTIX_JOBS: jobs, MULTIX_SKILLS: registries });
  await registries.getByName(w.a.userId).publish({
    ownerId: w.a.userId,
    visibility: "private",
    files: skillFiles("studio", "Studio", { [WORKFLOW_FILE]: JSON.stringify(MANIFEST) }),
  });
  const key = await w.a.key(ALL);
  const get = (path: string, as = key) => w.call(path, {}, as);
  const post = (path: string, body: object, as = key, headers: Record<string, string> = {}) =>
    w.call(path, { ...send("POST", body), headers }, as);
  const authorize = async (max = 2) => {
    const { revision, digest } = (await get(`/workflows?uri=${encodeURIComponent(URI)}`)).body;
    return post("/workflow-authorizations", {
      uri: URI,
      revision,
      digest,
      max_cost_usd: max,
      cost_policy: "estimate",
    });
  };
  const finishAll = async () => {
    for (const [id, view] of views) {
      if (view.status !== "running") continue;
      const file = { name: "out.png", bytes: id.length + 7, sha256: hashOf(id) };
      const files: ReportedFile[] = [{ ...file, state: "stored" }];
      await w.finish(id, ["out.png"], { files });
      const outputs: JobOutput[] = [
        { name: file.name, bytes: file.bytes, url: `https://files.example.com/${id}/out.png` },
      ];
      views.set(id, {
        status: "succeeded",
        createdAt: view.createdAt,
        finishedAt: Date.now(),
        result: {
          status: "succeeded",
          exitCode: 0,
          stdout: "",
          stderrTail: "",
          outputs,
          files,
        },
      });
    }
  };
  const drive = async (runId: string) => {
    for (let i = 0; i < 20; i++) {
      const { body } = await get(`/workflow-runs/${runId}`);
      if (body.status !== "running") return body;
      await finishAll();
    }
    throw new Error("the run did not finish");
  };
  return { ...w, jobIds: () => [...specs.keys()], get, post, authorize, finishAll, drive, key };
}
