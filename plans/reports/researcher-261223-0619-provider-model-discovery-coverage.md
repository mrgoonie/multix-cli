# Provider model discovery: coverage before and after

Date: 2026-12-23 (UTC). All figures come from live, free list and schema reads (GET only). No generation call was made.

## Outcome

Three providers now have a discovery adapter: fal, Atlas Cloud and WaveSpeedAI. fal and Atlas Cloud were
verified live. **WaveSpeedAI was not**: no key was available, so its adapter is checked against the official
documentation and fixtures only. A first keyed read should confirm it.

Reading both live lists takes about 1.8 s and 4 requests, and gives 1,916 media models. No verified model was
missing from its provider's list.

## Before

| Source | `models --live` | `/models` page | Schemas | Changes and removals |
|---|---|---|---|---|
| fal | 7 tasks, no 3D or audio, at most 500 models per category | same 7 tasks | none | none |
| Atlas Cloud | 3D only | by category, with listed prices | none | none |
| WaveSpeedAI | static list only | static list only | none | none |
| OpenRouter | yes | yes | none | none |
| Gemini, Meta | with the user's key | no | none | none |
| Sume, TopView, ToAPIs, IteraCompute | own model commands | no | own commands | none |
| Replicate, Leonardo | through `generate` routes | no | none | none |
| Others | static | static | none | none |

## After, by provider and task

| Task | fal | Atlas Cloud |
|---|---:|---:|
| image | 185 | 66 |
| image-edit | 376 | 76 |
| video | 122 | 87 |
| image-to-video | 209 | 151 |
| video-edit | 209 | 44 |
| speech | 40 | 16 |
| transcription | 14 | 2 |
| 3d | 69 | 14 |
| no single task: audio | 122 | 21 |
| no single task: video | 14 | 37 |
| no single task: image | 1 | 14 |
| no single task: 3d | 18 | 0 |
| unmapped category | 12 | 0 |
| **Media models listed** | **1,391** | **525** |

- Atlas Cloud has 3 models that serve both image and image-edit; they count in both rows.
- fal's `video` row includes one active model that fal's list omits (see below). It is not in the total.
- Excluded: 59 text-only and 51 training models at fal, 122 text models at Atlas Cloud.
- WaveSpeedAI without a key: the 12 models multix verified, marked unconfirmed.
- The `/models` page has 2,426 rows (207 in "Other media models"), 1.17 MB of JSON.

## Cost of a refresh

| Source | Requests | Duration | Snapshot size |
|---|---:|---:|---:|
| fal (2 list pages, 1 lookup by id) | 3 | 1.7 s | 661 KB |
| Atlas Cloud | 1 | 1.0 s | 231 KB |
| Both, in parallel | 4 | 1.8 s | |
| Second read inside the TTL | 0 | | |

A refresh makes at most 10 lookups by id. A model's schema is one more request, made only when asked for.

## Unknown prices and schemas

- Price unknown in the list: fal 1,391 of 1,391 (fal gives prices only through its keyed pricing endpoint);
  Atlas Cloud 0 of 525; WaveSpeedAI 12 of 12, because its list was not read.
- Schemas, from a sample of 141 models (up to 4 per category):

| | Verified | Runnable | No usable schema |
|---|---:|---:|---:|
| fal (70) | 3 | 61 | 6 |
| Atlas Cloud (71) | 0 | 68 | 3 |

Three fal schemas were first answered with a rate limit and read on a later try. All 6 fal models without a
schema publish none. For Atlas Cloud, `atlascloud/video-analysis` and `atlascloud/relight` answer 404, and
`atlascloud/infinitetalk` lists no fields.

## False positives

The question is how often a model marked `runnable` would be refused. Proving that needs paid runs, so this is a
proxy: the validator checked each sampled model's own default values against its own schema. It refused 0 of 61
at fal and 0 of 68 at Atlas Cloud. This shows that the validator does not refuse valid values. It does not show
that a provider accepts every request that passes.

## What the official endpoints do

| Provider | List | Key | Notes |
|---|---|---|---|
| fal | [`GET api.fal.ai/v1/models`](https://docs.fal.ai/platform-apis/v1/models) | optional | Cursor paging, up to 1,000 per page without filters and 100 with. |
| Atlas Cloud | [`GET api.atlascloud.ai/api/v1/models`](https://www.atlascloud.ai/docs/predictions) | none | One response. Each model links to its OpenAPI document. |
| WaveSpeedAI | [`GET api.wavespeed.ai/api/v3/models`](https://wavespeed.ai/docs/docs-common-api/models) | required | One response with the schema inline. |

fal differs from its documentation in two ways that matter:

- The unfiltered list returns only active models. 271 retired models appear only through filtered queries. The
  older per-category reads used them, so 136 rows on `/models` were models fal had retired. Those rows now say
  that the provider's current list does not have them.
- The list omits at least one active model, `bytedance/seedance-2.5/text-to-video`. Asking for it by id finds it.
  multix therefore asks by id before it reports a fal model as removed.

## Limits

- Not covered: Replicate, Leonardo, Runway, HeyGen, ElevenLabs and the other providers without an adapter. Gemini
  was not chosen as a pilot because its Models API gives no input schema.
- Categories that name no single task, such as `text-to-audio`, keep an output type and no task.
- The validator does not check `pattern` or `format`, or rules that a provider writes only in prose.

## Reuse

- A price feed can use `src/catalog/discovery/snapshot.ts` and `provenance.ts` as they are. They know nothing about
  models, and provenance already has the source kind `external_feed`.
- A router can read `discoveredRows` and each row's `run.state`. Discovery itself never selects a model.

## Open question

Does the WaveSpeedAI list, read with a real key, match its documented shape?
