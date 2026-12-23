/** A library with stored outputs in the account's own folder, for the trash tests. */

import { SETTINGS } from "./library-helpers.js";
import { BOTH, librarySetup } from "./library-rest.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
export type Json = any;
export const JOB = "11111111-2222-4333-8444-555555555555";
export const PURGE = [...BOTH, "library:share", "library:purge"];

export async function trashSetup(names = ["fox.png", "clip.mp4"], overrides = {}) {
  const w = await librarySetup(overrides);
  await w.a.connect(SETTINGS);
  for (const name of names) await w.a.seed(JOB, name);
  await w.a.scan();
  const key = await w.a.key(PURGE);
  const send = async (method: string, path: string, body?: object, as = key) =>
    w.a.call(`/library${path}`, { method, body: body && JSON.stringify(body) }, as);
  const post = (path: string, body: object = {}, as?: string) => send("POST", path, body, as);
  const get = async (path: string): Promise<Json> => (await w.a.call(`/library${path}`)).body;
  const { assets } = await get("/assets?limit=100");
  const idOf = (name: string): string => assets.find((a: Json) => a.name === name).id;
  const objects = () => [...w.s3.objects.keys()].map((key) => key.split("/").at(-1)).sort();
  const pathOf = (name: string): string =>
    [...w.s3.objects.keys()].find((key) => key.endsWith(`/${name}`)) as string;
  const trash = (...files: string[]) => post("/trash", { ids: files.map(idOf) });
  /** What a purge of these files says; carried out when it may be. */
  const preview = (files: string[], extra: object = {}) =>
    post("/purge", { ids: files.map(idOf), ...extra });
  const purge = async (files: string[], extra: object = {}) => {
    const { plan } = (await preview(files, extra)).body;
    if (!plan) throw new Error("the preview gave no plan");
    return post("/purge", { ids: files.map(idOf), ...extra, plan });
  };
  const deletes = () => w.s3.requests.filter(({ method }) => method === "DELETE").length;
  return {
    ...w,
    key,
    send,
    post,
    get,
    idOf,
    objects,
    pathOf,
    trash,
    preview,
    purge,
    deletes,
  };
}
