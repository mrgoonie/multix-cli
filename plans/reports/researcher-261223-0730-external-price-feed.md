# External price feed: licence, coverage and accuracy

Measured on 2026-12-23 with free, unauthenticated reads. No job was submitted
and no provider key was used.

## Outcome

The Jutsu Studio feed can be shown as market information. Its licence allows it,
its rows name an exact source page, and samples at three providers agree with
the official pages in 66 of 69 cases. The three misses, and a feed date nine days
old, are why it must stay out of rate cards, budgets and routing.

## Licence

- Source: <https://github.com/jutsuhq/ai-media-api-prices>, read at commit `515cf68` (2026-12-14).
- `LICENSE` is Creative Commons Attribution 4.0. The README asks for the credit "Jutsu Studio, jutsustudio.com".
- CC BY 4.0 also requires the licence link and a note of changes. `feed.attribution` carries the credit, source, licence, licence link and changes in every CLI, MCP, REST and `/models.json` answer, and the `/models` page prints them.

## Coverage

| Measure | Value |
|---|---|
| Quotes after normalization | 4,346 (2,870 video, 1,476 image); 2 rows unreadable |
| Providers, exact model versions | 81, 258 |
| Price stated by the provider in USD per second or image | 2,058 |
| Converted by the feed | 1,912 |
| Starting price | 198 |
| Unknown (other currency or no wording) | 178 |
| Several prices for one configuration, never ranked | 182 |
| No longer sold | 31 |
| Exact configurations stated by three or more providers | 197 |
| Quotes with an exact provider model id | 1,107 (fal 341, WaveSpeedAI 344, Replicate 223, Atlas Cloud 173, OpenRouter 26) |
| multix offerings with at least one quote | 4 |
| `/models` rows with quotes (without provider discovery) | 271 of 1,741 |

Only four offerings match because the match needs the same provider and the
exact model id. Names are never matched.

## Source age

Both files are dated 2026-12-14, nine days before this read, although the feed
describes itself as daily. Answers therefore carry `feed_is_old`. The age of each
price's own confirmation is 9 days at the median, 19 days at p95 and 50 days at
most; quotes older than 30 days are not ranked.

## False matches

Model ids taken from source pages, against the provider's own list:

| Provider | Ids | Not in the current list |
|---|---|---|
| fal | 182 | 17 (of two looked up, one is deprecated and one is gone) |
| Atlas Cloud | 142 | 3 (Kling 2.1) |
| OpenRouter | 5 | 1 (Seedance 1.5 Pro) |

Every other id is an exact id in the provider's list. The likely reason for the
21 misses is retirement; only the two fal ids above were looked up.

Prices marked `stated`, evenly sampled, against the official model page:

| Provider | Sample | Agrees | Differs |
|---|---|---|---|
| fal (`llms.txt` pricing section, read by hand where the figure was absent) | 30 | 28 | 2 |
| WaveSpeedAI (figure present on the model page) | 20 | 19 | 1 |
| Replicate (figure present on the model page) | 19 | 19 | 0 |

- fal `heygen/heygen-video/text-to-video`: feed 0.03 per second, official 0.02 to 0.075 by resolution.
- fal `minimax/h3-max/text-to-video` at 1080p: feed 0.104, official 0.16.
- WaveSpeedAI `recraft-ai/recraft-v4.1-pro/text-to-image`: 0.25 is not on the page.
- The WaveSpeedAI and Replicate check finds the figure anywhere on the page, so it is weaker than the fal check. One more Replicate page did not load.
- Atlas Cloud has no `stated` price: its wording is a starting or calculated price. The wording equals the live `base_price` in 117 of 170 comparable rows, so those rows are never ranked.
- The one quote that shares a configuration with a multix rate card (fal Kling v3 4K image to video) has the same price, 0.42 per second.

No rate card was changed from this data.

## Refresh cost and latency

| Measure | Value |
|---|---|
| First read | 2 requests, 410 ms |
| Unchanged refresh | 2 conditional requests, both 304, 234 ms, 0 changes |
| Reads per day | at most one per CLI cache or server, with the shared backoff after a failure |
| Stored snapshot | about 2.6 MB |
| `show` without quotes | p50 0.6 ms, p95 1.6 ms |
| `show` with cached quotes | p50 12.6 ms, p95 22.6 ms |
| `quotes` for one model, cached | p50 12.1 ms, p95 15.1 ms |
| `/models.json` size | 686 KB with quotes, 569 KB without |

`models` and `compare` do not read the feed, so their latency is unchanged. The
latencies are 60 in-process runs on a shared machine.

## Follow-up

Changes marked `check_official` need a person to read the provider's page and
edit the rate card. multix does not automate that step.

## Unresolved questions

None.
