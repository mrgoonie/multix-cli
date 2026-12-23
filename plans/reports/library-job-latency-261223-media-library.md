# Media library: job latency, index lag and storage requests

## Outcome

With the library on, a job takes as long as without it. The p95 time to finish
a job differed by -8 to +1 ms, less than two runs differ from each other;
accepting a job took 1 to 2 ms longer at p50 and 0 to 4 ms longer at p95. The
file of a finished job is listed about 50 ms after the job ends when a storage
request takes 40 ms. Each job costs two extra list requests, one when it ends
and one 10 minutes later. Browsing costs none.

## Numbers

200 jobs with the library off and 200 with it on per run, taken in turns, at
40 ms per storage request. Node 22.24.0 on a shared 4-core machine that other
work kept busy.

| p50 / p95 in ms | Run 1, off | Run 1, on | Run 2, off | Run 2, on | Run 3, off | Run 3, on |
|---|---|---|---|---|---|---|
| Job accepted | 6 / 15 | 8 / 18 | 9 / 21 | 10 / 21 | 8 / 20 | 10 / 24 |
| Job finished | 134 / 195 | 134 / 189 | 161 / 234 | 164 / 226 | 166 / 247 | 170 / 248 |
| File listed after the end | not listed | 45 / 53 | not listed | 45 / 58 | not listed | 47 / 58 |

| Storage requests | Library off | Library on |
|---|---|---|
| While a job with one file runs | 1 PUT | 1 PUT |
| When the job ends | none | 1 list |
| 10 minutes later, for uploads still under way | none | 1 list |
| Listing files 100 times | not available | none |

"Off" is `MULTIX_LIBRARY_ENABLED=false`, which removes every call to the
library from a job. That is the state before the library, on the same code.

## Run it again

```bash
cd worker
npm run measure:library -- 200 40   # jobs per mode, ms per storage request
```

`worker/server/measure-library.ts` starts the self-hosted server with its real
job runner and database and talks to it over HTTP. The CLI is the stand-in from
the job tests and the bucket is in memory, so nothing is billed.

## Limits

- Real jobs take seconds to minutes, so these numbers show the added time, not
  how long a job takes.
- A live R2 bucket and the hosted Workers runtime were not measured. The time
  to list a file there is about one list request after the job ends, plus the
  time the runtime takes to start the alarm.
- A library that does not answer delays the start of a job by at most 2 seconds
  (`LIBRARY_REGISTER_TIMEOUT_MS` in `worker/src/jobs/job-runner.ts`). It never
  fails the job.
