/** Which library files the workflow runs of an account that are under way still need. */

import { parseMediaReference } from "../../../src/media-library/media-reference.js";
import type { ActiveWork } from "../library/trash-types.js";
import type { WorkflowStoreStub } from "./account-skills.js";

/** Jobs of a workflow run carry its id as their trace. */
export async function activeWorkflows(
  store: WorkflowStoreStub | undefined,
  userId: string,
): Promise<ActiveWork> {
  if (!store) return { assetIds: [], traceIds: [] };
  const running = (await store.workflowRuns(userId)).filter((run) => run.status === "running");
  const runs = await Promise.all(running.map((run) => store.workflowRun(userId, run.id)));
  const pinned = runs.flatMap((run) => Object.values(run?.media ?? {}));
  const ids = pinned.flatMap((ref) => {
    const reference = parseMediaReference(ref);
    return reference?.type === "asset" ? [reference.id] : [];
  });
  return { assetIds: [...new Set(ids)], traceIds: running.map((run) => run.id) };
}
