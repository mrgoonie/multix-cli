/**
 * Compares three ways to run the same seven steps: a version 1 list, a
 * version 2 graph one step at a time, and that graph with three at a time.
 * The workflow manager, job runner and usage ledger are the real ones; the
 * provider is a stand-in that takes a hundredth of a typical time and bills a
 * fixed amount, so nothing is billed and nothing leaves the machine. Every
 * start is sent twice with one key and every run is read by two readers at
 * the same time, which must not start a step twice.
 *
 *   npm run measure:workflows -- [runs per mode]
 */

import type { JobSpec, JobView } from "../src/jobs/job-protocol.js";
import { type DrivenBackend, FILM, URI, graphSetup } from "../test/workflow-setup.js";

const [runs = 5] = process.argv.slice(2).map(Number);
const POLL_MS = 20;
/** Milliseconds a job takes and what it bills. */
const JOBS: Record<string, { ms: number; usd: number }> = {
  "gemini generate": { ms: 300, usd: 0.134 },
  "openrouter image-to-video": { ms: 900, usd: 0.4 },
  "elevenlabs music": { ms: 400, usd: 0.07 },
  "media optimize": { ms: 150, usd: 0 },
};

// The server's own log lines would hide the numbers.
const print = console.log.bind(console);
console.log = () => {};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The two formats after each other, written out as a list. */
function asList() {
  const [edit, clip, still, music] = FILM.steps;
  const steps = FILM.matrix.ratio.flatMap((ratio, i) => {
    const id = (name: string) => `${name}-${i + 1}`;
    return [
      { ...still, id: id("still"), options: { ...still?.options, "aspect-ratio": ratio } },
      { ...clip, id: id("clip"), inputs: { "ref-image": `{{steps.${id("still")}.outputs[0]}}` } },
      { ...edit, id: id("edit"), inputs: { input: `{{steps.${id("clip")}.outputs[0]}}` } },
    ].map(({ matrix: _matrix, ...step }: Record<string, unknown>) => step);
  });
  return { version: 1, inputs: FILM.inputs, steps: [...steps, music] };
}

const MODES = {
  "list (version 1)": asList(),
  "graph, 1 at a time": { ...FILM, concurrency: 1 },
  "graph, 3 at a time": { ...FILM, concurrency: 3 },
};

/** Jobs end by themselves. */
function endByItself(backend: DrivenBackend): void {
  const start = backend.start.bind(backend);
  backend.start = async (jobId: string, spec: JobSpec, user: string, command: string) => {
    const before = backend.submitted.length;
    const view: JobView = await start(jobId, spec, user, command);
    if (backend.submitted.length > before) {
      const { ms, usd } = JOBS[command] ?? { ms: 0, usd: 0 };
      setTimeout(() => {
        const cost = { operation_id: jobId, role: "charge", status: "settled", actual_usd: usd };
        backend.end(jobId, usd > 0 ? { cost: cost as never } : {});
      }, ms);
    }
    return view;
  };
}

async function measure(manifest: object) {
  const w = graphSetup();
  endByItself(w.backend);
  // A list asks for the price of local steps too, which have none, so it runs without a cap.
  await w.ready(manifest, "matrix" in manifest ? {} : { max_cost_usd: undefined });
  const inputs = { subject: "a lighthouse" };
  const { cost: quote } = await w.manager().plan(URI, inputs);
  const from = performance.now();
  const start = () => w.manager().start(URI, inputs, { idempotencyKey: "film" });
  const [{ run_id: id }] = await Promise.all([start(), start()]);
  for (;;) {
    const [view] = await Promise.all([w.manager().status(id), w.manager().status(id)]);
    if (view.status !== "running") break;
    await sleep(POLL_MS);
  }
  const ms = performance.now() - from;
  const { status, steps, cost } = await w.manager().record(id);
  return {
    status,
    ms,
    peak: w.backend.peak,
    done: steps.filter((s) => s.status === "succeeded" && s.outputs.length > 0).length,
    steps: steps.length,
    duplicates: w.backend.submitted.length - steps.length,
    unpriced: quote.unknown_steps.length,
    highUsd: quote.high_usd,
    pricedUsd: quote.known_usd + quote.estimated_usd,
    actualUsd: cost.actual_usd,
  };
}

type Sample = Awaited<ReturnType<typeof measure>>;
const usd = (n: number | null) => (n === null ? "unknown" : `$${n.toFixed(3)}`);
const sum = (all: Sample[], of: (sample: Sample) => number) =>
  all.reduce((total, sample) => total + of(sample), 0);

const samples = new Map<string, Sample[]>();
// Modes alternate, so a slow moment hits all of them.
for (let i = 0; i < runs; i++) {
  for (const [name, manifest] of Object.entries(MODES)) {
    samples.set(name, [...(samples.get(name) ?? []), await measure(manifest)]);
  }
}

print(`${runs} runs per mode, Node ${process.version}. Times are 1/100 of a typical run.\n`);
print(
  "| Mode | Median wall time | Peak jobs | Steps with output | Duplicate submits | Planned at most | Billed |",
);
print("|---|---|---|---|---|---|---|");
for (const [name, all] of samples) {
  const times = all.map(({ ms }) => ms).sort((a, b) => a - b);
  const [first] = all as [Sample];
  const planned = first.unpriced
    ? `${usd(first.pricedUsd)}, and ${first.unpriced} steps without a price`
    : usd(first.highUsd);
  const cells = [
    name,
    `${Math.round(times[Math.floor(times.length / 2)] ?? 0)} ms`,
    Math.max(...all.map((r) => r.peak)),
    `${sum(all, (r) => r.done)} of ${sum(all, (r) => r.steps)}`,
    sum(all, (r) => r.duplicates),
    planned,
    usd(first.actualUsd),
  ];
  print(`| ${cells.join(" | ")} |`);
}
const wrong = [...samples.values()].flat().some((r) => r.duplicates || r.status !== "succeeded");
process.exitCode = wrong ? 1 : 0;
