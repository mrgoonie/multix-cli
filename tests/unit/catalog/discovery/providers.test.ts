/**
 * Contract of the three discovery adapters over recorded response shapes:
 * paging, capability mapping, schemas, rate limits, last-known-good copies,
 * removals, schema drift and input checks. No network and no paid call.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { verifiedModels } from "../../../../src/capabilities/model-registry.js";
import { atlasAdapter } from "../../../../src/catalog/discovery/adapters/atlas.js";
import { falAdapter } from "../../../../src/catalog/discovery/adapters/fal.js";
import { wavespeedAdapter } from "../../../../src/catalog/discovery/adapters/wavespeed.js";
import {
  type DiscoveryQuery,
  discoveryQuery,
} from "../../../../src/catalog/discovery/discovery-query.js";
import type { DiscoveryDeps } from "../../../../src/catalog/discovery/discovery-service.js";
import type { DiscoveredView } from "../../../../src/catalog/discovery/discovery-types.js";
import {
  type Catalogue,
  type FixtureFetch,
  INPUT_SCHEMA,
  atlasDocument,
  catalogue,
  falDocument,
  falModel,
  fixtureFetch,
  memoryStore,
  tooMany,
  waveModel,
} from "../../../helpers/discovery-fixtures.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// biome-ignore lint/suspicious/noExplicitAny: payloads are checked field by field
type Payload = any;

let data: Catalogue;
let http: FixtureFetch;
let clock: number;
let deps: DiscoveryDeps;
let slept: number[];

beforeEach(() => {
  data = catalogue();
  http = fixtureFetch(data);
  clock = Date.parse("2026-12-01T00:00:00Z");
  slept = [];
  deps = {
    adapters: [falAdapter(), atlasAdapter(), wavespeedAdapter({ apiKey: "wave-test-key" })],
    store: memoryStore(),
    fetch: http.fetch,
    ttl_ms: 6 * HOUR,
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
    },
  };
});

const ask = (q: DiscoveryQuery): Promise<Payload> => discoveryQuery(q, deps);
const listing = (provider: string, extra: Partial<DiscoveryQuery> = {}) =>
  ask({ view: "models", provider, limit: 200, ...extra });
const row = (payload: Payload, id: string): DiscoveredView =>
  payload.models.find((m: DiscoveredView) => m.id === id);
const falLists = () => http.calls.filter((u) => u.includes("api.fal.ai") && u.includes("limit="));

describe("listing", () => {
  it("follows fal's cursor to the last page and leaves out text and training models", async () => {
    const payload = await listing("fal");
    expect(falLists()).toHaveLength(3);
    expect(payload.sources[0]).toMatchObject({
      provider: "fal",
      state: "fresh",
      partial: false,
      models: 4,
      excluded: { text_only: 1, training: 1 },
      revision: expect.stringMatching(/^sha256:[0-9a-f]{16}$/),
      fetched_at: "2026-12-01T00:00:00.000Z",
    });
    expect(row(payload, "fal:acme/chat")).toBeUndefined();
    expect(row(payload, "fal:acme/paint")).toMatchObject({
      tasks: ["image"],
      input_modalities: ["text"],
      output_modalities: ["image"],
      listed: true,
      listed_prices: [],
      price_status: "unknown",
      released_at: "2026-10-01T00:00:00.000Z",
    });
  });

  it("gives no task when the category or the listing does not settle one", async () => {
    expect(row(await listing("fal"), "fal:acme/sing")).toMatchObject({
      category: "text-to-audio",
      tasks: [],
      output_modalities: ["audio"],
    });
    const refs = row(await listing("atlas"), "atlas:acme/refs");
    expect(refs).toMatchObject({ tasks: [], output_modalities: ["video"] });
    expect(refs.category).toBeUndefined();
    const audio = await listing("fal", { output: "audio" });
    expect(audio.models.map((m: DiscoveredView) => m.id)).toContain("fal:acme/sing");
  });

  it("keeps provider-listed prices apart and never turns a missing one into 0", async () => {
    const atlas = await listing("atlas");
    expect(row(atlas, "atlas:acme/clip")).toMatchObject({
      price_status: "listed",
      listed_prices: [{ label: "base_price", usd: 0.05, unit: "second" }],
    });
    const wave = await listing("wavespeed");
    expect(row(wave, "wavespeed:acme/wave-image").listed_prices).toEqual([
      { label: "base_price", usd: 0.1, unit: null },
    ]);
  });

  it("reads providers once per TTL and keeps the revision while nothing changed", async () => {
    const first = await listing("atlas");
    clock += HOUR;
    const cached = await listing("atlas");
    expect(cached.sources[0]).toMatchObject({
      state: "cached",
      revision: first.sources[0].revision,
      fetched_at: first.sources[0].fetched_at,
    });
    expect(http.calls).toHaveLength(1);
    data.atlas.reverse(); // order is not content
    clock += 6 * HOUR;
    const again = await listing("atlas");
    expect(again.sources[0]).toMatchObject({
      state: "fresh",
      revision: first.sources[0].revision,
    });
    expect((await ask({ view: "changes" })).changes).toEqual([]);
  });

  it("asks fal by id for a verified model its list leaves out", async () => {
    const known = verifiedModels({ provider: "fal" })[0]?.model as string;
    data.falHidden.push(falModel(known, "text-to-image"));
    const payload = await listing("fal");
    expect(row(payload, `fal:${known}`)).toMatchObject({
      listed: true,
      run: { state: "verified" },
    });
    const absent = payload.models.filter((m: DiscoveredView) => m.listed === false);
    expect(absent.length).toBeGreaterThan(0);
    expect(absent.every((m: DiscoveredView) => m.run.state === "discovery_only")).toBe(true);
    // Lookups are bounded; what was not asked about is unconfirmed, not gone.
    expect(http.calls.filter((u) => u.includes("endpoint_id="))).toHaveLength(10);
    expect(payload.models.some((m: DiscoveredView) => m.listed === null)).toBe(true);
  });

  it("reads a model publicly when a keyed read leaves out its metadata", async () => {
    deps = { ...deps, adapters: [falAdapter({ apiKey: "fal-test-key" })] };
    data.falHidden.push(falModel("acme/unlisted", "text-to-image"));
    data.falDocs["acme/unlisted"] = falDocument("acme/original-name");
    http.intercept = (url) => {
      const keyed = http.headers.at(-1)?.authorization !== undefined;
      if (!keyed || url.searchParams.get("endpoint_id") !== "acme/unlisted") return undefined;
      return new Response(
        JSON.stringify({
          models: [{ endpoint_id: "acme/unlisted", openapi: data.falDocs["acme/unlisted"] }],
        }),
      );
    };
    // The document names the model's original path; fal's own URL for the id settles it.
    const { model } = await ask({ view: "schema", model: "fal:acme/unlisted" });
    expect(model).toMatchObject({
      category: "text-to-image",
      run: { state: "runnable", runner: "fal run" },
    });
  });
});

describe("rate limits and failures", () => {
  it("waits out one short Retry-After, then finishes the list", async () => {
    http.intercept = (url, call) =>
      call === 2 && url.host === "api.fal.ai" ? tooMany("2") : undefined;
    const payload = await listing("fal");
    expect(slept).toEqual([2000]);
    expect(payload.sources[0]).toMatchObject({ state: "fresh", partial: false, models: 4 });
  });

  it("keeps earlier models as unconfirmed when a refresh stops part way", async () => {
    const before = await listing("fal");
    clock += 7 * HOUR;
    http.intercept = (url) => (url.searchParams.get("cursor") ? tooMany("120") : undefined);
    const partial = await listing("fal");
    expect(partial.sources[0]).toMatchObject({
      state: "fresh",
      partial: true,
      models: before.sources[0].models,
      error: "HTTP 429 after 1 page(s)",
      retry_at: "2026-12-01T07:02:00.000Z",
    });
    expect(row(partial, "fal:acme/paint").listed).toBe(true);
    expect(row(partial, "fal:acme/undocumented")).toMatchObject({
      listed: null,
      run: { state: "discovery_only" },
    });
    expect((await ask({ view: "changes" })).changes).toEqual([]);

    // A forced refresh respects the pause the provider asked for.
    const calls = http.calls.length;
    deps = { ...deps, refresh: true };
    await listing("fal");
    expect(http.calls).toHaveLength(calls);
    clock += 3 * 60 * 1000;
    http.intercept = undefined;
    expect((await listing("fal")).sources[0]).toMatchObject({ state: "fresh", partial: false });
  });

  it.each(["fal", "atlas", "wavespeed"])(
    "serves the last good %s copy as stale, then stops claiming anything",
    async (provider) => {
      const good = await listing(provider);
      http.intercept = () => new Response("secret body", { status: 503 });
      clock += 7 * HOUR;
      const stale = await listing(provider);
      expect(stale.sources[0]).toMatchObject({
        state: "stale",
        revision: good.sources[0].revision,
        fetched_at: good.sources[0].fetched_at,
        error: expect.stringMatching(/^HTTP 503 from /),
      });
      expect(JSON.stringify(stale)).not.toContain("secret body");
      expect(stale.total).toBe(good.total);
      clock += 8 * DAY;
      const gone = await listing(provider);
      expect(gone.sources[0]).toMatchObject({ state: "unavailable", models: 0, revision: null });
      // The verified static entries remain as the fallback, unconfirmed.
      expect(gone.models.length).toBeGreaterThan(0);
      expect(
        gone.models.every((m: DiscoveredView) => m.listed === null && m.run.state === "verified"),
      ).toBe(true);
    },
  );

  it("treats an empty list as a failed read, not as every model removed", async () => {
    await listing("atlas");
    data.atlas = [];
    clock += 7 * HOUR;
    expect((await listing("atlas")).sources[0]).toMatchObject({
      state: "stale",
      error: "the source returned an empty list",
    });
    expect((await ask({ view: "changes" })).changes).toEqual([]);
  });

  it("reports WaveSpeedAI as unavailable without a key and sends no request", async () => {
    deps = { ...deps, adapters: [wavespeedAdapter({})] };
    const payload = await listing("wavespeed");
    expect(payload.sources[0]).toMatchObject({ state: "unavailable", auth: "key" });
    expect(payload.sources[0].error).toMatch(/needs a WaveSpeedAI API key/);
    // No failure is recorded: a key added later is used at once.
    expect(payload.sources[0].retry_at).toBeUndefined();
    expect(http.calls).toEqual([]);
    await expect(ask({ view: "schema", model: "wavespeed:acme/wave-image" })).rejects.toThrow(
      /model list is unavailable/,
    );
  });

  it("stops reading a provider's schemas for a while after a 429", async () => {
    http.intercept = (url) => (url.searchParams.has("expand") ? tooMany("30") : undefined);
    const limited = await ask({ view: "schema", model: "fal:acme/paint" });
    expect(limited.model.run.state).toBe("schema_unread");
    expect(limited.input_schema).toMatchObject({ state: "unavailable", version: null });
    const calls = http.calls.length;
    await ask({ view: "schema", model: "fal:acme/sing" });
    expect(http.calls).toHaveLength(calls);
    http.intercept = undefined;
    clock += 31_000;
    expect((await ask({ view: "schema", model: "fal:acme/paint" })).model.run.state).toBe(
      "runnable",
    );
  });
});

describe("changes", () => {
  it("records added, changed, deprecated and removed models with their revision", async () => {
    const first = await listing("fal");
    expect((await ask({ view: "changes", provider: "fal" })).changes).toEqual([]); // baseline
    data.fal = [
      falModel("acme/paint", "text-to-image", { metadata: { display_name: "Paint 2" } }),
      falModel("acme/sing", "text-to-audio", {
        metadata: { status: "deprecated" },
        retires_at: "2027-01-15T00:00:00Z",
        replacement: "acme/sing-2",
      }),
      falModel("acme/undocumented", "text-to-video"),
      falModel("acme/sing-2", "text-to-audio"),
    ];
    clock += 7 * HOUR;
    const second = await listing("fal");
    const { changes } = await ask({ view: "changes", provider: "fal" });
    expect(changes.map((c: Payload) => [c.kind, c.id])).toEqual([
      ["changed", "fal:acme/paint"],
      ["removed", "fal:acme/shape"],
      ["deprecated", "fal:acme/sing"],
      ["added", "fal:acme/sing-2"],
    ]);
    expect(changes[0].fields).toEqual([
      { field: "name", from: "Name of acme/paint", to: "Paint 2" },
    ]);
    expect(changes.every((c: Payload) => c.revision === second.sources[0].revision)).toBe(true);
    expect(second.sources[0].revision).not.toBe(first.sources[0].revision);
    expect(row(second, "fal:acme/sing").run.reasons.join(" ")).toMatch(
      /deprecated.*retires on 2027-01-15; the provider names acme\/sing-2/,
    );
    const only = await ask({ view: "changes", kind: "removed" });
    expect(only.total).toBe(1);
    // An age counts back from now; a date is taken as it is.
    clock += 24 * HOUR;
    expect((await ask({ view: "changes", since: "2d" })).total).toBe(4);
    expect((await ask({ view: "changes", since: "12h" })).total).toBe(0);
    expect((await ask({ view: "changes", since: "2026-12-01" })).total).toBe(4);
    expect((await ask({ view: "changes", since: "2026-12-02" })).total).toBe(0);
    await expect(ask({ view: "schema", model: "fal:acme/shape" })).rejects.toThrow(
      /left the provider's list \(observed 2026-12-01\)/,
    );
  });

  it("does not report a model as removed while fal still answers for it", async () => {
    await listing("fal");
    const paint = data.fal.shift() as Record<string, unknown>;
    data.falHidden.push(paint);
    clock += 7 * HOUR;
    const next = await listing("fal");
    expect(row(next, "fal:acme/paint")).toMatchObject({ listed: true });
    expect((await ask({ view: "changes", kind: "removed" })).total).toBe(0);
  });

  it("offers a retired model for reading only", async () => {
    data.fal[0] = falModel("acme/paint", "text-to-image", { retires_at: "2026-11-01T00:00:00Z" });
    const { model, dry_run } = await ask({
      view: "validate",
      model: "fal:acme/paint",
      input: { prompt: "x" },
    });
    expect(model.run).toMatchObject({ state: "discovery_only" });
    expect(dry_run).toBeNull();
  });
});

describe("schemas", () => {
  it("shows the required inputs and version of a model multix never verified", async () => {
    for (const id of ["fal:acme/paint", "atlas:acme/clip", "wavespeed:acme/wave-image"]) {
      const payload = await ask({ view: "schema", model: id });
      expect(payload.model.run, id).toMatchObject({ state: "runnable" });
      expect(payload.input_schema, id).toMatchObject({
        required: ["prompt"],
        version: expect.stringMatching(/^sha256:/),
        source_url: expect.stringMatching(/^https:/),
      });
      expect(Object.keys(payload.input_schema.schema.properties), id).toEqual([
        "prompt",
        "steps",
        "size",
        "images",
      ]);
    }
  });

  it("says why a listed model is discovery-only", async () => {
    const reason = async (model: string) => {
      const { model: view } = await ask({ view: "schema", model });
      expect(view.run.state, model).toBe("discovery_only");
      expect(view.run.runner, model).toBeUndefined();
      return view.run.reasons.join(" ");
    };
    expect(await reason("fal:acme/undocumented")).toMatch(/publishes no schema/);
    expect(await reason("fal:acme/shape")).toMatch(/does not submit to queue\.fal\.run/);
    expect(await reason("atlas:acme/no-schema")).toMatch(/publishes no schema/);
    expect(await reason("wavespeed:acme/wave-video")).toMatch(/no input fields/);
    // The list view agrees where the listing carries the schema.
    const wave = await listing("wavespeed");
    expect(row(wave, "wavespeed:acme/wave-video").run.state).toBe("discovery_only");
    expect(row(wave, "wavespeed:acme/wave-image").run.state).toBe("runnable");
    expect(http.calls.some((u) => u.includes("evil.example.com"))).toBe(false);
  });

  it.each([
    [
      "fal:acme/paint",
      (s: Record<string, unknown>) => {
        data.falDocs["acme/paint"] = falDocument("acme/paint", s);
      },
    ],
    [
      "atlas:acme/clip",
      (s: Record<string, unknown>) => {
        data.atlasDocs["acme/clip"] = atlasDocument("acme/clip", "Video", s);
      },
    ],
    [
      "wavespeed:acme/wave-image",
      (s: Record<string, unknown>) => {
        data.wave[0] = waveModel("acme/wave-image", "text-to-image", s);
      },
    ],
  ])("reports what changed when the schema of %s drifts", async (model, publish) => {
    const before = await ask({ view: "schema", model });
    expect(before.previous_schema).toBeUndefined();
    const { size: _size, ...kept } = INPUT_SCHEMA.properties as Record<string, object>;
    publish({
      ...INPUT_SCHEMA,
      required: ["prompt", "seed"],
      properties: {
        ...kept,
        steps: { type: "integer", minimum: 1, maximum: 8, default: 4 },
        seed: { type: "integer" },
      },
    });
    clock += 7 * HOUR;
    const after = await ask({ view: "schema", model });
    expect(after.input_schema.version).not.toBe(before.input_schema.version);
    expect(after.previous_schema).toMatchObject({
      version: before.input_schema.version,
      diff: {
        added: ["seed"],
        removed: ["size"],
        required_added: ["seed"],
        required_removed: [],
        changed: [{ path: "steps", fields: [{ field: "maximum", from: 12, to: 8 }] }],
        breaking: true,
      },
    });
  });

  it("does not call a reworded description a new version", async () => {
    const before = await ask({ view: "schema", model: "fal:acme/paint" });
    const properties = INPUT_SCHEMA.properties as Record<string, object>;
    data.falDocs["acme/paint"] = falDocument("acme/paint", {
      ...INPUT_SCHEMA,
      properties: { ...properties, prompt: { ...properties.prompt, description: "Other words" } },
    });
    clock += 7 * HOUR;
    const after = await ask({ view: "schema", model: "fal:acme/paint" });
    expect(after.input_schema.version).toBe(before.input_schema.version);
    expect(after.previous_schema).toBeUndefined();
  });
});

describe("validate", () => {
  it.each(["fal:acme/paint", "atlas:acme/clip", "wavespeed:acme/wave-image"])(
    "checks input for %s and describes the run without sending it",
    async (model) => {
      const [provider, id] = model.split(":") as [string, string];
      const input = { prompt: "a 'red' fox; $(rm)", steps: 4 };
      const good = await ask({ view: "validate", model, input });
      expect(good).toMatchObject({ valid: true, errors: [], warnings: [] });
      expect(good.dry_run).toMatchObject({
        submitted: false,
        command: `${provider} run`,
        args: [id],
        options: { input: JSON.stringify(input) },
        argv: ["multix", provider, "run", id, "--input", JSON.stringify(input)],
        cost_usd: null,
      });
      const bad = await ask({
        view: "validate",
        model,
        input: { steps: 40, size: "tiny", images: ["a", "b", "c"], extra: 1 },
      });
      expect(bad.valid).toBe(false);
      expect(bad.dry_run).toBeNull();
      expect(bad.errors.map((e: Payload) => e.path).sort()).toEqual([
        "images",
        "prompt",
        "size",
        "steps",
      ]);
      expect(bad.warnings).toEqual([{ path: "extra", message: "is not in the provider's schema" }]);
      expect(bad.input_schema.version).toBe(good.input_schema.version);
    },
  );

  it("never says valid when there is no schema, and offers no run", async () => {
    const payload = await ask({
      view: "validate",
      model: "fal:acme/undocumented",
      input: { prompt: "x" },
    });
    expect(payload).toMatchObject({ valid: null, dry_run: null });
    const off = await ask({ view: "validate", model: "fal:acme/shape", input: { prompt: "x" } });
    expect(off).toMatchObject({ valid: true, dry_run: null });
  });

  it("refuses unknown models, providers, filters and non-object input", async () => {
    const input = { prompt: "x" };
    await expect(ask({ view: "validate", model: "acme/paint", input })).rejects.toThrow(
      /<provider>:<model>/,
    );
    await expect(ask({ view: "validate", model: "replicate:a/b", input })).rejects.toThrow(
      /No discovery for provider replicate/,
    );
    await expect(ask({ view: "validate", model: "fal:acme/nope", input })).rejects.toThrow(
      /not in the provider's media model list/,
    );
    await expect(ask({ view: "validate", model: "fal:../x", input })).rejects.toThrow(/not in/);
    await expect(ask({ view: "validate", model: "fal:acme/paint" })).rejects.toThrow(/JSON object/);
    await expect(ask({ view: "models", task: "telepathy" })).rejects.toThrow(/Invalid task/);
    await expect(ask({ view: "models", limit: 0 })).rejects.toThrow(/limit/);
    await expect(ask({ view: "changes", since: "soon" })).rejects.toThrow(/ISO date/);
  });
});

describe("keys", () => {
  it("sends a key only to its own provider and never stores or returns it", async () => {
    deps = {
      ...deps,
      adapters: [
        falAdapter({ apiKey: "fal-test-key" }),
        atlasAdapter(),
        wavespeedAdapter({ apiKey: "wave-test-key" }),
      ],
    };
    const payload = await ask({ view: "models" });
    await ask({ view: "schema", model: "atlas:acme/clip" });
    http.calls.forEach((url, i) => {
      const auth = http.headers[i]?.authorization;
      const expected = url.includes("api.fal.ai")
        ? "Key fal-test-key"
        : url.includes("wavespeed")
          ? "Bearer wave-test-key"
          : undefined;
      expect(auth, url).toBe(expected);
    });
    const stored = [...(deps.store as ReturnType<typeof memoryStore>).data.values()].join();
    expect(stored + JSON.stringify(payload)).not.toMatch(/test-key/);
  });
});
