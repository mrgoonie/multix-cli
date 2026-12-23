# Workflow list and graph compared

A graph with three steps at a time finished the same seven steps in 44% of the
time of a list, with the same outputs, the same bill and no step submitted twice.

## Method

`npm run measure:workflows -- 5` in `worker/` (source: `worker/server/measure-workflows.ts`).
Four CPUs, Node 22.24.0.

The work is an image, a video made from it and an edit of that video, for two
aspect ratios, plus music that waits for nothing: seven steps. The manager, job
runner and usage ledger are the real ones. The provider is a stand-in: it takes a
hundredth of a typical time (image 0.3 s, video 0.9 s, edit 0.15 s, music 0.4 s)
and bills fixed amounts. No paid call is made. Every start is sent twice with one
idempotency key, and two readers move every run on at the same time.

## Results

| Mode | Median wall time | Peak jobs | Steps with output | Duplicate submits | Planned at most | Billed |
|---|---|---|---|---|---|---|
| list (version 1) | 3188 ms | 1 | 35 of 35 | 0 | $2.602, and 2 steps without a price | $1.668 |
| graph, 1 at a time | 3233 ms | 1 | 35 of 35 | 0 | $2.602 | $1.668 |
| graph, 3 at a time | 1415 ms | 3 | 35 of 35 | 0 | $2.602 | $1.668 |

- The longest chain (image, video, edit) needs 1350 ms, so three at a time adds
  about 65 ms, mostly the 20 ms between reads.
- One at a time, a graph costs about the same time as a list.
- A graph knows that local steps cost nothing. A list still reports them as
  steps without a price, as before.

## Limits

- The planned amount is the ceiling that the budget holds, and is 56% above the
  bill here. The bill is the stand-in's, not a provider's, so this shows that the
  ceiling covers the run and that all modes plan alike. It does not measure how
  close estimates are to real invoices.
- Real runs also wait for job containers, uploads and the reader's polling.
- `server/test/standalone-workflows.test.ts` runs a five-step graph on the
  self-hosted server with the real CLI and ffmpeg, through a restart: three jobs
  at once at the peak, each step started once.
