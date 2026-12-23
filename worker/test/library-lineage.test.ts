/** How files were made: recorded runs, the graph they form, and what differs between two files. */

import { describe, expect, it } from "vitest";
import { LibraryIndex } from "../src/library/library-index.js";
import { migrateLibrary } from "../src/library/library-schema.js";
import type { JobRegistration } from "../src/library/library-types.js";
import { LineageStore } from "../src/library/lineage-store.js";
import type { RunInput, RunRegistration } from "../src/library/lineage-types.js";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { SETTINGS } from "./library-helpers.js";
import { READ } from "./library-rest.js";
import { send } from "./library-runs.js";
import { lineageSetup as setup, sha } from "./lineage-setup.js";
import { memorySql } from "./usage-sql.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;

const media = (id: string, version?: number) =>
  `multix://media/${id}${version ? `@${version}` : ""}`;
const run = (id: string, inputs: RunInput[] = []): RunRegistration => ({
  id,
  command: "ffmpeg",
  request: null,
  inputs,
});

/** ref -> fox.png -> fox.mp4 -> night.mp4, where the last run reads ref again. */
async function chain() {
  const w = await setup();
  const ref = w.add("ref.png", { sha256: sha("a") });
  const one = await w.start({ ...w.image, inputs: { ref: media(ref) } });
  const [image = ""] = await w.finish(one, ["fox.png"], { costUsd: 0.04, receipts: ["req_1"] });
  const two = await w.start({
    command: "gemini image-to-video",
    options: { prompt: "it runs" },
    inputs: { imagePath: media(image) },
  });
  const [video = ""] = await w.finish(two, ["fox.mp4"]);
  const three = await w.start({
    command: "gemini edit-video",
    options: { prompt: "at night" },
    inputs: { video: media(video), "reference-images": [media(ref), media(image)] },
  });
  const [edit = ""] = await w.finish(three, ["night.mp4"]);
  return { ...w, ref, image, video, edit, runs: [one, two, three] as const };
}

describe("lineage", () => {
  it("traces an edit through the video and the image back to an input both share", async () => {
    const w = await chain();
    const { body } = await w.call(`/library/assets/${w.edit}/lineage`);
    const ids = (list: { file: { asset_id: string } }[]) => list.map((i) => i.file.asset_id);
    const view = body.runs.map((r: Json) => [r.distance, r.id, ids(r.inputs), ids(r.outputs)]);
    expect(view).toEqual([
      [-2, w.runs[1], [w.image], [w.video]],
      // The image is read twice: directly by the edit and by the video before it.
      [-2, w.runs[0], [w.ref], [w.image]],
      [-1, w.runs[2], [w.video, w.ref, w.image], [w.edit]],
    ]);
    expect(body.truncated).toBe(false);

    const down = (await w.call(`/library/assets/${w.ref}/lineage`)).body.runs;
    expect(down.map((r: { id: string; distance: number }) => [r.distance, r.id])).toEqual(
      expect.arrayContaining([
        [1, w.runs[0]],
        [1, w.runs[2]],
        [2, w.runs[1]],
      ]),
    );
    expect((await w.call(`/library/assets/${w.ref}/lineage?depth=1`)).body.truncated).toBe(true);
    expect((await w.call(`/library/assets/${w.ref}/lineage?depth=99`)).status).toBe(400);
  });

  it("shows the prompt, seed, model, receipts and cost of a run, and says what is unknown", async () => {
    const w = await chain();
    const { origin } = (await w.call(`/library/assets/${w.image}`)).body;
    expect(origin.run_id).toBe(w.runs[0]);
    const known = (await w.call(`/library/runs/${w.runs[0]}`)).body;
    expect(known).toMatchObject({
      command: "atlas image-to-image",
      provider: "atlas",
      model: "bytedance/seedream-v4.5/edit",
      prompt: "a red fox in the snow",
      negative_prompt: "text, watermark",
      seed: 7,
      parameters_known: true,
      options: { "num-images": 1 },
      receipt_ids: ["req_1"],
      cost_usd: 0.04,
      status: "succeeded",
    });
    expect((await w.call(`/library/runs/${w.runs[1]}`)).body).toMatchObject({
      negative_prompt: null,
      seed: null,
      cost_usd: null,
      applied: { duration: "5" },
    });
    expect((await w.call(`/library/runs/${crypto.randomUUID()}`)).body.error.code).toBe(
      "run_not_found",
    );
  });

  it("lists every use of a file and of one version of it", async () => {
    const w = await chain();
    const uses = async (query = "") => (await w.call(`/library/assets/${w.ref}/uses${query}`)).body;
    const all = await uses();
    expect(all.runs.map((r: { id: string }) => r.id).sort()).toEqual([w.runs[0], w.runs[2]].sort());
    expect(all.last_used_at).not.toBeNull();
    expect(await uses("?limit=1")).toMatchObject({ limited: true });
    expect(await uses("?version=1")).toMatchObject({ version: 1, limited: false });
    expect((await w.call(`/library/assets/${w.ref}/uses?version=9`)).status).toBe(404);
  });

  it("keeps no key and no signed link of a request, and names what is incomplete", async () => {
    const w = await setup();
    const signed = "https://cdn.example.com/in.png?X-Amz-Signature=abc123";
    const id = await w.start({
      ...w.image,
      options: { ...w.image.options, prompt: `use atlas-test-value-1 and ${signed}` },
      inputs: { ref: signed },
    });
    const { body } = await w.call(`/library/runs/${id}`);
    expect(JSON.stringify(body)).not.toMatch(/atlas-test-value-1|abc123/);
    expect(body.redacted.sort()).toEqual(["inputs.ref", "options.prompt"]);
    expect(body.inputs).toMatchObject([{ input: "ref", url: "https://cdn.example.com" }]);
  });

  it("compares two files and what they were made with", async () => {
    const w = await setup();
    const ref = w.add("ref.png");
    const make = async (seed: number, cost: number) => {
      const options = { ...w.image.options, seed };
      const id = await w.start({ ...w.image, options, inputs: { ref: media(ref) } });
      return (await w.finish(id, ["fox.png"], { costUsd: cost }))[0] as string;
    };
    const [a, b] = [await make(7, 0.04), await make(8, 0.05)];
    const { body } = await w.call(
      `/library/compare?a=${encodeURIComponent(media(a, 1))}&b=${encodeURIComponent(b)}`,
    );
    expect(body.differences).toEqual([
      { field: "run_cost_usd", a: 0.04, b: 0.05 },
      { field: "options.seed", a: 7, b: 8 },
    ]);
    expect(body).toMatchObject({ a: { asset: { id: a } }, b: { run: { seed: 8 } } });
    expect((await w.call(`/library/compare?a=${a}`)).status).toBe(400);
  });
});

describe("edges that cannot exist", () => {
  it("refuses a run that would read what it made, directly or through another run", () => {
    const index = new LibraryIndex(memorySql());
    const lineage = new LineageStore(index);
    const made = (runId: string, name: string) => {
      const { assetId } = index.record({
        bindingId: "sb",
        key: `${runId}/${name}`,
        name,
        source: "synced",
        bytes: 1,
        storedAt: 1,
        runId,
      });
      return { assetId, version: 1 };
    };
    expect(lineage.record(run("cli_a"))).toBeNull();
    const first = made("cli_a", "a.png");
    expect(lineage.record(run("cli_b", [{ input: "in", file: first }]))).toBeNull();
    const second = made("cli_b", "b.png");
    for (const file of [first, second]) {
      expect(lineage.record(run("cli_a", [{ input: "in", file }]))).toBe("lineage_cycle");
    }
    const own = { runId: "cli_c", name: "c.png" };
    expect(lineage.record(run("cli_c", [{ input: "in", output: own }]))).toBe("lineage_cycle");
    expect(lineage.record(run("cli_b", [{ input: "in", file: first }]))).toBeNull();
    expect(lineage.record(run("cli_b"))).toBe("lineage_conflict");
    expect(lineage.run("cli_a")?.inputs).toEqual([]);
  });

  it("never links files of two accounts, and answers as if the other one did not exist", async () => {
    const w = await setup();
    const b = await w.account({ id: 2, login: "hubot" });
    await b.connect(SETTINGS);
    const theirs = w.add("secret.png", {}, b.userId);
    const refused = await w.post("/jobs", { ...w.image, inputs: { ref: media(theirs) } });
    expect(refused.body.error.code).toBe("not_found");
    expect(w.specs.size).toBe(0);
    for (const path of [
      `/library/assets/${theirs}/lineage`,
      `/library/assets/${theirs}/uses`,
      `/library/assets/${theirs}/versions`,
      `/library/compare?a=${theirs}&b=${theirs}`,
    ]) {
      const other = path.replaceAll(theirs, `med_${"0".repeat(32)}`);
      expect([path, await w.call(path)]).toEqual([path, await w.call(other)]);
    }
    const announced = await w.post("/library/uploads", {
      name: "x.png",
      bytes: 4,
      sha256: sha("b"),
      run_id: "cli_x",
      inputs: [{ input: "ref", ref: media(theirs, 1) }],
    });
    expect(announced).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    // Straight into the index, past every check of a request.
    const job: JobRegistration = {
      jobId: crypto.randomUUID(),
      binding: await storageBindingOf(SETTINGS),
      keyPrefix: "multix/x",
      command: "gemini generate",
      provider: null,
      model: null,
      project: null,
      run: { request: null, inputs: [{ input: "ref", file: { assetId: theirs, version: 1 } }] },
    };
    expect(w.core(w.a.userId).api.registerJob(job)).toBe("not_found");
    const [mine] = [w.add("mine.png")];
    const own = (await w.start({ ...w.image, inputs: { ref: media(mine) } })) as string;
    const theirKey = await b.key(READ);
    expect((await b.call(`/library/runs/${own}`, {}, theirKey)).body.error.code).toBe(
      "run_not_found",
    );
  });
});

describe("files from before runs were recorded", () => {
  it("are migrated with what is known and never given parameters", async () => {
    const sql = memorySql();
    migrateLibrary(sql, 5);
    const id = `med_${"1".repeat(32)}`;
    const job = crypto.randomUUID();
    sql.exec(
      `INSERT INTO assets (id, name, kind, source, current_version, search_text, created_at,
         indexed_at, updated_at) VALUES (?, 'old.png', 'image', 'generated', 1, 'old.png', 5, 5, 5)`,
      id,
    );
    sql.exec(
      `INSERT INTO asset_versions (asset_id, version, binding_id, object_key, bytes, stored_at, job_id,
         command, model) VALUES (?, 1, 'sb', 'k/old.png', 9, 5, ?, 'gemini generate', 'nano')`,
      id,
      job,
    );
    const lineage = new LineageStore(new LibraryIndex(sql));
    expect(lineage.graph(id, 1)?.runs).toMatchObject([
      {
        id: job,
        command: "gemini generate",
        model: "nano",
        request: null,
        costUsd: null,
        inputs: [],
        outputs: [{ file: { assetId: id, version: 1 } }],
      },
    ]);
  });
});

describe("synced files", () => {
  it("keep the run and its ordered inputs, and a second file of the run joins it", async () => {
    const w = await setup();
    const [a, b] = [w.add("a.png"), w.add("b.png")];
    const announce = (name: string, letter: string, refs: string[]) =>
      w.call(
        "/library/uploads",
        send("POST", {
          name,
          bytes: 4,
          sha256: sha(letter),
          command: "ffmpeg concat",
          run_id: "cli_20260101-a1",
          inputs: refs.map((id) => ({ input: "input", ref: media(id, 1) })),
        }),
      );
    expect((await announce("one.mp4", "c", [b, a])).status).toBeLessThan(300);
    expect((await announce("two.mp4", "d", [b, a])).status).toBeLessThan(300);
    expect((await announce("three.mp4", "e", [a, b])).body.error.code).toBe("lineage_conflict");
    const { body } = await w.call("/library/runs/cli_20260101-a1");
    expect(body).toMatchObject({ command: "ffmpeg concat", parameters_known: false, prompt: null });
    expect(body.inputs.map((i: { file: { asset_id: string } }) => i.file.asset_id)).toEqual([b, a]);
  });
});
