/** Handing out a finished result on request, and repeating a request without a second run. */

import { describe, expect, it } from "vitest";
import { SETTINGS } from "./library-helpers.js";
import { RUNS } from "./library-runs.js";
import { lineageSetup, sha } from "./lineage-setup.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON response bodies are untyped in tests
type Json = any;
const media = (id: string) => `multix://media/${id}`;

async function setup(overrides = {}) {
  const w = await lineageSetup(overrides);
  const ref = w.add("ref.png", { sha256: sha("a") });
  const body = { ...w.image, inputs: { ref: media(ref) }, reuse: true };
  const send = (extra: object = {}, as?: string) => w.post("/jobs", { ...body, ...extra }, as);
  const cost = async () => {
    const as = await w.a.key(["usage"]);
    return (await w.call("/usage/events", {}, as)).body.items.map((e: Json) => [e.id, e.actualUsd]);
  };
  return { ...w, ref, body, send, cost };
}

/** One finished run that later requests can be answered with. */
async function finished() {
  const w = await setup();
  const first = (await w.send()).body;
  const [fox = ""] = await w.finish(first.job_id, ["fox.png"], { costUsd: 0.04 });
  return { ...w, first, fox };
}

describe("reuse", () => {
  it("answers an equal request with the first result and sends nothing to the provider", async () => {
    const w = await finished();
    expect(w.first.reuse).toEqual({ hit: false, reason: "no_match" });
    const before = await w.cost();
    const { status, body } = await w.send();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      job_id: w.first.job_id,
      status: "succeeded",
      outputs: [{ name: "fox.png" }],
      reuse: {
        hit: true,
        reason: "same_request",
        from_run_id: w.first.job_id,
        new_cost_usd: 0,
        original_cost_usd: 0.04,
      },
    });
    expect(w.specs.size).toBe(1);
    // The invocation has its own record, linked to the run that was paid for.
    const { run_id: id } = body.reuse;
    expect((await w.call(`/library/runs/${id}`)).body).toMatchObject({
      reused_from: w.first.job_id,
      reuse: "hit",
      cost_usd: 0,
      outputs: [{ file: { asset_id: w.fox } }],
    });
    expect((await w.call(`/library/assets/${w.fox}`)).body.origin.run_id).toBe(w.first.job_id);
    // The original cost stays where it was and is counted once.
    expect(await w.cost()).toEqual(before);
    expect((await w.call("/library")).body.reuse).toEqual({
      requests: 2,
      hits: 1,
      hit_rate: 0.5,
      avoided_submits: 1,
    });
  });

  it("happens only when it is asked for: everything else makes the file anew", async () => {
    const w = await finished();
    const again = (await w.send({ reuse: undefined })).body;
    expect(again.job_id).not.toBe(w.first.job_id);
    expect(again.reuse).toBeUndefined();
    await w.finish(again.job_id, ["fox.png"]);
    const rerun = (await w.post(`/library/assets/${w.fox}/rerun`, {})).body;
    expect(rerun.reuse).toBeUndefined();
    expect(w.specs.size).toBe(3);
  });

  it("does not match another seed, model, setting, prompt or input content", async () => {
    const w = await finished();
    const other = w.add("ref.png", { sha256: sha("b") });
    const unknown = w.add("ref.png");
    const copy = w.add("copy.png", { sha256: sha("a") });
    const options = w.image.options;
    const misses: [object, string][] = [
      [{ options: { ...options, seed: 8 } }, "no_match"],
      [{ options: { ...options, model: "google/nano-banana/edit" } }, "no_match"],
      [{ options: { ...options, prompt: "a red fox in the snow." } }, "no_match"],
      [{ options: { ...options, "num-images": 2 } }, "no_match"],
      [{ inputs: { ref: media(other) } }, "no_match"],
      [{ inputs: { ref: media(unknown) } }, "input_hash_unknown"],
      [{ inputs: { ref: "https://cdn.example.com/ref.png" } }, "input_hash_unknown"],
    ];
    for (const [extra, reason] of misses) {
      const { body } = await w.send(extra);
      expect([extra, body.reuse]).toEqual([extra, { hit: false, reason }]);
      await w.finish(body.job_id, []);
    }
    // The same content under another name is the same input.
    expect((await w.send({ inputs: { ref: media(copy) } })).body.reuse.hit).toBe(true);
    // A command that may pick another model tomorrow has no fixed result.
    const open = { command: "atlas image", args: ["a fox"], options: { "num-images": 1 } };
    const later = await w.send({ ...open, inputs: undefined });
    expect(later.body.reuse.reason).toBe("model_not_fixed");
  });

  it("does not match a request body that names a file somewhere else", async () => {
    const w = await setup({ MULTIX_MCP_UNCAPPED_SPEND: "allow" });
    const ask = async (input: string) => {
      const run = { command: "atlas run", args: ["x/y"], options: { input }, inputs: undefined };
      const { body } = await w.send(run);
      if (!body.reuse.hit) await w.finish(body.job_id, ["y.png"]);
      return body.reuse;
    };
    const unknown = { hit: false, reason: "input_hash_unknown" };
    for (const input of [
      '{"image_url":"https://cdn.example.com/a.png"}',
      String.raw`{"image_url":"https:\/\/cdn.example.com\/a.png"}`,
      '{"images":[{"url":"HTTPS://cdn.example.com/a.png"}]}',
    ]) {
      expect(await ask(input)).toEqual(unknown);
      expect(await ask(input)).toEqual(unknown);
    }
    expect(await ask('{"prompt":"a fox"}')).toEqual({ hit: false, reason: "no_match" });
    expect(await ask('{"prompt":"a fox"}')).toMatchObject({ hit: true });
  });

  it("does not hand out a file that is gone or in a bucket that is not connected", async () => {
    const w = await finished();
    await w.a.connect({ ...SETTINGS, bucket: "other" });
    // The input is in the old bucket too, so the request itself is refused.
    expect((await w.send()).body.error.code).toBe("storage_disconnected");
    await w.a.connect(SETTINGS);
    const key = w.core(w.a.userId).api.get(w.fox)?.key;
    w.s3.objects.delete(`${SETTINGS.bucket}/${key}`);
    const { body } = await w.send();
    expect(body.reuse).toEqual({ hit: false, reason: "output_missing" });
    expect(w.specs.size).toBe(2);
  });

  it("needs the right to read the library, on every request", async () => {
    const w = await finished();
    const jobsOnly = await w.a.key(["jobs"]);
    const noInput = {
      command: "atlas image",
      args: ["a fox"],
      options: { "num-images": 1, model: "bytedance/seedream-v4.5" },
      inputs: undefined,
    };
    const refused = await w.send(noInput, jobsOnly);
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "insufficient_scope" } } });
    expect((await w.send({}, jobsOnly)).status).toBe(403);
    expect(w.specs.size).toBe(1);
  });

  it("tells nothing about the results of another account", async () => {
    const w = await finished();
    const b = await w.account({ id: 2, login: "hubot" });
    await b.connect(SETTINGS);
    const key = await b.key(RUNS);
    const call = (path: string, method: string, body: object) =>
      b.call(path, { method, body: JSON.stringify(body) }, key);
    await call("/provider-keys", "PATCH", { keys: { ATLASCLOUD_API_KEY: "atlas-test-value-2" } });
    const same = w.add("ref.png", { sha256: sha("a") }, b.userId);
    const { body } = await call("/jobs", "POST", { ...w.body, inputs: { ref: media(same) } });
    expect(body.reuse).toEqual({ hit: false, reason: "no_match" });
    expect(JSON.stringify(body)).not.toContain(w.first.job_id);
    expect(w.specs.size).toBe(2);
    const prints = [w.a.userId, b.userId].map(
      (user) =>
        w.core(user).index.sql.exec<{ f: string }>("SELECT DISTINCT fingerprint AS f FROM runs")[0]
          ?.f,
    );
    expect(prints[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(prints[0]).not.toBe(prints[1]);
  });

  it("is an option of a rerun too, which then keeps the version it found", async () => {
    const w = await finished();
    const { body } = await w.post(`/library/assets/${w.fox}/rerun`, { reuse: true });
    expect(body.reuse).toMatchObject({ hit: true, from_run_id: w.first.job_id });
    const { versions } = (await w.call(`/library/assets/${w.fox}/versions`)).body;
    expect(versions).toHaveLength(1);
    expect(w.specs.size).toBe(1);
  });
});

describe("idempotency key", () => {
  it("repeats the answer of the first request, running or done, without a second run", async () => {
    const w = await setup();
    const plain = { reuse: undefined, idempotency_key: "order-1" };
    const first = (await w.send(plain)).body;
    expect(first.replayed).toBeUndefined();
    const again = await w.send(plain);
    expect(again.body).toMatchObject({ job_id: first.job_id, replayed: true });
    // Neither the limits nor the time to wait make it another request.
    const patient = { ...plain, wait_seconds: 0, max_cost_usd: 1, cost_policy: "estimate" };
    expect((await w.send(patient)).body.job_id).toBe(first.job_id);
    const header = await w.call("/jobs", {
      method: "POST",
      body: JSON.stringify({ ...w.body, reuse: undefined }),
      headers: { "idempotency-key": "order-1" },
    });
    expect(header.body).toMatchObject({ job_id: first.job_id, replayed: true });
    expect(w.specs.size).toBe(1);
    expect(await w.cost()).toHaveLength(1);
  });

  it("refuses the key for another request, and is not a request to reuse a result", async () => {
    const w = await finished();
    const mine = { reuse: undefined, idempotency_key: "order-2" };
    const started = (await w.send(mine)).body;
    // An equal run is finished, but nobody asked for its result.
    expect(started.job_id).not.toBe(w.first.job_id);
    const other = await w.send({ ...mine, options: { ...w.image.options, seed: 9 } });
    expect(other).toMatchObject({ status: 409, body: { error: { code: "idempotency_conflict" } } });
    expect((await w.send({ ...mine, idempotency_key: "with space" })).status).toBe(400);
    expect(w.specs.size).toBe(2);
  });

  it("starts one run for requests that arrive together", async () => {
    const w = await setup();
    const answers = await Promise.all(
      [1, 2, 3].map(() => w.send({ reuse: undefined, idempotency_key: "order-3" })),
    );
    expect(new Set(answers.map(({ body }) => body.job_id)).size).toBe(1);
    expect(w.specs.size).toBe(1);
  });

  it("covers a rerun", async () => {
    const w = await finished();
    const again = (extra: object = {}) =>
      w.post(`/library/assets/${w.fox}/rerun`, { idempotency_key: "again-1", ...extra });
    const one = (await again()).body as Json;
    await w.finish(one.job_id, ["fox.png"]);
    // The file has a new version by now; the request is still the same one.
    expect((await again()).body).toMatchObject({ job_id: one.job_id, replayed: true });
    expect((await again({ version: 1 })).body.error.code).toBe("idempotency_conflict");
    expect(w.specs.size).toBe(2);
  });
});
