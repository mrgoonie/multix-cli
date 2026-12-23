/** The version 2 manifest: what is accepted, and how a graph is laid out. */

import { describe, expect, it } from "vitest";
import { type GraphManifest, expandGraph } from "../src/skills/workflow-graph.js";
import { parseWorkflowManifest, renderStep } from "../src/skills/workflow-manifest.js";
import { FILM, local } from "./workflow-setup.js";

const parse = (manifest: object) =>
  parseWorkflowManifest(JSON.stringify(manifest)) as GraphManifest;
const graph = (steps: object[], extra: object = {}) => ({ version: 2, steps, ...extra });
const layout = (manifest: object) =>
  Object.fromEntries(expandGraph(parse(manifest)).map((n) => [n.id, n.needs]));

describe("workflow graph manifest", () => {
  it("lays out a matrix, joins steps by their shared axis and orders them by dependency", () => {
    const nodes = expandGraph(parse(FILM));
    expect(nodes.map((n) => n.id)).toEqual([
      "still.1",
      "still.2",
      "music",
      "clip.1",
      "clip.2",
      "edit.1",
      "edit.2",
    ]);
    expect(layout(FILM)).toMatchObject({
      music: [],
      "clip.1": ["still.1"],
      "clip.2": ["still.2"],
      "edit.2": ["clip.2"],
    });
    expect(nodes[1]).toMatchObject({
      step: "still",
      matrix: { ratio: "9:16" },
      definition: { options: { "aspect-ratio": "9:16" } },
    });
    expect(nodes[3]?.definition.inputs).toEqual({ "ref-image": "{{steps.still.1.image[0]}}" });
  });

  it("combines axes, collects every copy in a list, and refuses copies where one value is taken", () => {
    const steps = [
      local("a", { matrix: ["x", "y"], options: { json: "{{matrix.y}}" } }),
      {
        id: "all",
        command: "gemini image-to-image",
        options: { prompt: "p" },
        inputs: { ref: ["{{steps.a.outputs[0]}}"] },
      },
    ];
    const manifest = graph(steps, { matrix: { x: [1, 2], y: [true, false] } });
    const nodes = expandGraph(parse(manifest));
    expect(nodes.map((n) => n.id)).toEqual(["a.1", "a.2", "a.3", "a.4", "all"]);
    // A whole template keeps the type of the value.
    expect(nodes[1]?.definition.options?.json).toBe(false);
    expect(nodes[4]?.definition.inputs?.ref).toHaveLength(4);
    const single = structuredClone(manifest);
    (single.steps[1] as { inputs: object }).inputs = { ref: "{{steps.a.outputs[0]}}" };
    expect(() => parse(single)).toThrow(/runs 4 times here; use it in a list/);
  });

  it("orders steps by needs alone when no value refers to them", () => {
    expect(layout(graph([local("b", { needs: ["a"] }), local("a")]))).toEqual({ a: [], b: ["a"] });
  });

  it("picks outputs by kind", () => {
    const step = { id: "s", command: "media inspect", inputs: { file: "{{steps.a.video[1]}}" } };
    const outputs = { a: ["https://e.com/1.png", "https://e.com/2.mp4", "https://e.com/3.mp4"] };
    const kinds = { a: ["image", "video", "video"] as never[] };
    expect(renderStep(step, {}, outputs, kinds).inputs).toEqual({ file: "https://e.com/3.mp4" });
    expect(() => renderStep(step, {}, { a: ["https://e.com/1.png"] }, { a: ["image"] })).toThrow(
      /produced 0 video output/,
    );
  });

  const image = { id: "i", command: "gemini generate", options: { prompt: "x" } };
  const route = { task: "3d", model: "tripo-h3.1", providers: ["fal"] };
  it.each([
    [graph([local("a", { needs: ["b"] }), local("b", { needs: ["a"] })]), /in a circle: a, b/],
    [graph([local("a", { needs: ["a"] })]), /in a circle: a/],
    [graph([local("a", { needs: ["nope"] })]), /"nope" is not a step of this manifest/],
    [
      graph([local("a", { inputs: { file: "{{steps.nope.outputs[0]}}" } })]),
      /step "nope" is not a step of this manifest/,
    ],
    [graph([local("a"), local("a")]), /used twice/],
    [graph(Array.from({ length: 11 }, (_, i) => local(`s${i}`))), /1 to 10 steps/],
    [
      graph(
        [0, 1, 2, 3].map((i) => local(`s${i}`, { matrix: ["x"] })),
        { matrix: { x: [1, 2, 3, 4, 5, 6, 7, 8] } },
      ),
      /the matrix makes 32 steps; at most 30/,
    ],
    [graph([local("a")], { matrix: { x: [] } }), /1 to 10 values/],
    [graph([local("a")], { matrix: { x: [1, 1] } }), /a value twice/],
    [graph([local("a")], { matrix: { x: ["{{inputs.a}}"] } }), /plain text/],
    [graph([local("a", { matrix: ["x"] })]), /"x" is not a matrix axis/],
    [
      graph([local("a", { inputs: { file: "{{matrix.x}}" } })], { matrix: { x: ["a"] } }),
      /"x" is not in the matrix of this step/,
    ],
    [graph([local("a")], { concurrency: 5 }), /concurrency must be 1 to 4/],
    [graph([local("a")], { on_failure: "retry" }), /stop or continue/],
    [graph([local("a", { command: "bash -c" })]), /not a command this server runs/],
    [graph([local("a", { run: "ls" })]), /unknown field "run"/],
    [
      graph([image, { ...local("v"), inputs: { file: "{{steps.i.video[0]}}" } }]),
      /step "i" makes image, not video/,
    ],
    [
      graph([
        image,
        { id: "v", command: "media split", inputs: { input: "{{steps.i.image[0]}}" } },
      ]),
      /takes video, not image/,
    ],
    [graph([{ id: "r" }]), /either a command or a route/],
    [graph([{ id: "r", route: { ...route, providers: [] } }]), /providers must list/],
    [graph([{ id: "r", route: { ...route, model: "sora" } }]), /route.model must be one of/],
    [graph([{ id: "r", route: { ...route, max_attempts: 2 } }]), /needs fallback: true/],
    [graph([{ id: "r", route, options: { seed: 1 } }]), /unknown field "seed"/],
  ])("refuses an invalid graph %#", (manifest, message) => {
    expect(() => parse(manifest)).toThrow(message);
  });

  it("tells an axis from a name every object has", () => {
    const matrix = { constructor: ["a", "b"], other: ["c"] };
    const first = local("first", { matrix: ["constructor"] });
    const needs = local("then", { matrix: ["other"], needs: ["first"] });
    expect(layout(graph([first, needs], { matrix }))).toMatchObject({
      "then.1": ["first.1", "first.2"],
    });
    const reads = { ...needs, needs: undefined, inputs: { file: "{{steps.first.image[0]}}" } };
    expect(() => parse(graph([first, reads], { matrix }))).toThrow(/runs 2 times here/);
  });

  it("keeps lists as they were: no kinds, matrix or needs", () => {
    const list = (step: object) => ({ version: 1, steps: [image, { ...local("b"), ...step }] });
    expect(() => parse(list({ needs: ["i"] }))).toThrow(/unknown field "needs"/);
    expect(() => parse(list({ inputs: { file: "{{steps.i.image[0]}}" } }))).toThrow(
      /is not \{\{inputs/,
    );
    expect(() => parse({ ...list({}), concurrency: 2 })).toThrow(/unknown field "concurrency"/);
  });
});
