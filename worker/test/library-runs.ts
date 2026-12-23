/** The library over REST together with jobs that do not leave the test. */

import type { AccountLibraryStub } from "../src/library/account-library.js";
import type { ObjectRecord } from "../src/library/library-types.js";
import { MediaResolver } from "../src/library/media-resolver.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { fakeNamespace, fakeQuotaNamespace } from "./fake-job-bindings.js";
import { SETTINGS, connect } from "./library-helpers.js";
import { librarySetup } from "./library-rest.js";

export const RUNS = ["account", "jobs", "library:read", "library:write"];
export const BUDGETS = ["usage", "usage:manage"];
export const send = (method: string, body: object) => ({ method, body: JSON.stringify(body) });

export async function runsSetup(overrides = {}) {
  const { namespace, specs } = fakeNamespace();
  const w = await librarySetup({
    MULTIX_JOBS: namespace,
    MULTIX_JOB_QUOTA: fakeQuotaNamespace(),
    ...overrides,
  });
  const { a } = w;
  await a.connect(SETTINGS);
  const key = await a.key(RUNS);
  const call = (path: string, init: RequestInit = {}, as = key) => a.call(path, init, as);
  await call("/provider-keys", send("PATCH", { keys: { GEMINI_API_KEY: "AIza-test-value-1" } }));
  const bindingId = (await storageBindingOf(SETTINGS)).id;
  /** A stored file; every one has its own object. */
  const add = (name: string, extra: Partial<ObjectRecord> = {}, account = a.userId) => {
    const key = extra.key ?? `multix/files/${specs.size}-${Math.random()}/${name}`;
    w.s3.seed(`${SETTINGS.bucket}/${key}`, name);
    return w.core(account).index.record({
      bindingId,
      key,
      name,
      source: "uploaded",
      bytes: name.length,
      storedAt: 1_700_000_000_000,
      ...extra,
    }).assetId;
  };
  const project = async (name: string): Promise<string> =>
    (await call("/library/projects", send("POST", { name }))).body.id;
  const edit = (id: string, changes: object) =>
    call(`/library/assets/${id}`, send("PATCH", changes));
  const run = (ref: unknown, extra: object = {}, as = key) =>
    call(
      "/jobs",
      send("POST", {
        command: "gemini image-to-image",
        options: { prompt: "make it blue" },
        inputs: { ref },
        ...extra,
      }),
      as,
    );
  const resolver = async (mayRead = true) =>
    new MediaResolver({
      index: w.namespace.getByName(a.userId) as AccountLibraryStub,
      storage: () => connect(w.settings.get(a.userId) ?? null, w.s3.fetch),
      mayRead,
    });
  return { ...w, specs, call, add, project, edit, run, resolver };
}
