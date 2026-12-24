/** Runs that end with files in the mock bucket, for the lineage tests. */

import type { JobCompletionReport, ReportedFile } from "../src/library/library-types.js";
import { fakeQuotaNamespace } from "./fake-job-bindings.js";
import { SETTINGS } from "./library-helpers.js";
import { runsSetup, send } from "./library-runs.js";
import { memoryUsageNamespace } from "./usage-sql.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;

export const sha = (letter: string) => letter.repeat(64);

export async function lineageSetup(overrides = {}) {
  const usage = memoryUsageNamespace(() => Date.now());
  const quota = fakeQuotaNamespace();
  const w = await runsSetup({
    MULTIX_USAGE: usage.namespace,
    MULTIX_JOB_QUOTA: quota,
    ...overrides,
  });
  await w.call(
    "/provider-keys",
    send("PATCH", { keys: { ATLASCLOUD_API_KEY: "atlas-test-value-1" } }),
  );
  /** The end of a started job: its files are in the bucket and its report has arrived. */
  const finish = async (
    jobId: string,
    files: string[],
    report: Partial<JobCompletionReport> = {},
  ): Promise<string[]> => {
    const spec = w.specs.get(jobId);
    if (!spec?.upload) throw new Error(`${jobId} was not started with an upload`);
    const reported = files.map((name): ReportedFile => {
      w.s3.seed(`${SETTINGS.bucket}/${spec.upload?.keyPrefix}/${name}`, `${jobId}${name}`);
      return { name, bytes: jobId.length + name.length, state: "stored", sha256: sha("e") };
    });
    await quota.getByName(w.a.userId).release(jobId);
    const { api } = w.core(w.a.userId);
    api.completeJob({
      jobId,
      status: "succeeded",
      command: null,
      provider: null,
      model: null,
      files: reported,
      ...report,
    });
    await w.settle(w.a.userId);
    return (api.run(jobId)?.outputs ?? []).map(({ file }) => file?.assetId ?? "");
  };
  const post = (path: string, body: object, as?: string): Promise<{ status: number; body: Json }> =>
    w.call(path, send("POST", body), as);
  const start = async (body: object): Promise<string> => {
    const { status, body: job } = await post("/jobs", { wait_seconds: 0, ...body });
    if (!job.job_id) throw new Error(`${status} ${JSON.stringify(job)}`);
    return job.job_id;
  };
  /** An image with a seed: every setting that decides it is recorded. */
  const image = {
    command: "atlas image-to-image",
    options: {
      prompt: "a red fox in the snow",
      "negative-prompt": "text, watermark",
      seed: 7,
      "num-images": 1,
      model: "bytedance/seedream-v4.5/edit",
    },
  };
  return { ...w, usage, finish, post, start, image };
}
