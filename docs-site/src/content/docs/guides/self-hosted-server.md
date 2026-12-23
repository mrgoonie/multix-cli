---
title: Self-hosted server (Docker, Kubernetes)
description: Run the multix MCP server, dashboard and REST API as one Node.js container without Cloudflare, with SQLite on a persistent volume, local admin sign-in, optional job execution in the same container or as Kubernetes Jobs, health probes and a Kubernetes deployment contract.
---

`multix-server` runs the same application as the
[Cloudflare Worker](/guides/mcp-server/) (`/mcp`, `/dashboard`, OAuth,
`/api/v1`, `/api/docs`, `/health`) as one Node.js process, with no Cloudflare
account. It does not copy the Worker: `worker/server/` gives the Worker code
Node implementations of its Cloudflare bindings and keeps all state in one
SQLite file. Use it on your own host, in Docker Compose or on Kubernetes.

## What is different from the Cloudflare deployment

- **Jobs run in the server container, and only when enabled.** There are no
  per-job containers. With `MULTIX_LOCAL_JOBS=true` the server runs each
  `multix_run` job as a child process of itself (see
  [Job execution](#job-execution)). Without it, `multix_run`,
  `multix_job_status` and `multix_job_cancel` are not listed, the REST job
  routes answer `503`, and a workflow cannot start a run. `multix_catalog`,
  `multix_model_catalog`, `multix_model_discovery`, team and public catalogue reviews, skills, events,
  accounts, API keys and the dashboard work either way (without jobs, a review
  cannot be marked verified with a `job_id`).
- **One server is one team.** The team of
  [team catalogue reviews](/commands/catalog/#team-and-public-reviews) is every
  account allowed on this server: its local accounts and the GitHub accounts
  `MULTIX_ALLOWED_USERS` lets in. For a separate team, run a separate server.
- **Storage:** OAuth state, accounts, encrypted provider keys, skills, event
  subscriptions and team and public catalogue reviews are kept in `$MULTIX_DATA_DIR/multix.sqlite` (default
  `/data/multix.sqlite`, WAL mode) instead of KV and Durable Objects. The
  [usage ledger](/guides/usage-and-budgets/) and the
  [media library](/guides/media-library/) index of each account are SQLite files
  of their own under `$MULTIX_DATA_DIR/accounts/`.
- **Single replica.** Rate limits are counted in memory and one process owns
  the SQLite file. Run exactly one instance.
- **Sign-in:** username and password sign-in with a single-use bootstrap admin
  (`MULTIX_LOCAL_AUTH=true`), so a GitHub OAuth App is optional. There is no
  public sign-up.
- **Outbound requests** (GitHub sign-in, client metadata documents, provider
  APIs, event webhooks) may only connect to public addresses, checked on the
  address actually dialled, like the Worker's strictly-public `fetch`.

Provider keys are never read from the server's environment: each account saves
its own in the dashboard, as on Cloudflare.

## Image

Each release publishes `ghcr.io/mrgoonie/multix-server` (and the job image
`ghcr.io/mrgoonie/multix-job` for the
[Kubernetes Job executor](#kubernetes-job-executor)) for `linux/amd64` and
`linux/arm64` with two immutable tags, `<version>` (for example the npm
version) and `sha-<12 hex digits of the commit>`. There is no `latest` tag. Pin
a version, or better the digest shown in the
[publish workflow](https://github.com/mrgoonie/multix-cli/blob/main/.github/workflows/publish-server-image.yml)
run summary.

The image runs as the non-root `node` user, listens on port `3000`, declares
`/data` as a volume, and works with a read-only root file system when `/tmp` is
a writable tmpfs. For jobs it also contains the `multix` CLI built from the
same source (same version), `ffmpeg`, ImageMagick 7 with its JPEG and WebP
coders, and `cwebp`. `tini` runs as PID 1: it passes `SIGTERM` on to the
server and reaps processes a job's CLI leaves behind. No secret is baked in.
To build it yourself from the repository root:

```bash
docker build -f worker/server/Dockerfile -t multix-server:dev .
```

The image is not the job container (`worker/container/Dockerfile`), which must
never be exposed to the Internet.

## Quick start with Docker

Create the secrets once and keep them: replacing `SECRETS_ENCRYPTION_KEY` makes
every saved provider key unreadable, and replacing `SESSION_SECRET` signs
everyone out.

```bash
umask 077
cat > multix.env <<EOF
SESSION_SECRET=$(openssl rand -hex 32)
SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32)
MULTIX_PUBLIC_URL=http://localhost:3000
MULTIX_LOCAL_AUTH=true
MULTIX_LOCAL_JOBS=true
MULTIX_MCP_UNCAPPED_SPEND=deny
EOF

docker run -d --name multix-server \
  --env-file multix.env \
  -p 127.0.0.1:3000:3000 \
  -v multix-data:/data \
  --read-only --tmpfs /tmp:size=2g \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --stop-timeout 30 \
  ghcr.io/mrgoonie/multix-server:<version>

docker logs multix-server   # prints the bootstrap token on first start
```

Open `http://localhost:3000/dashboard/setup`, enter the bootstrap token, and
create the admin (see [First sign-in](#first-sign-in)). If you mount a host
directory instead of a named volume, it must be writable by the `node` user
(uid 1000).

## Quick start with Docker Compose

[`worker/server/compose.yaml`](https://github.com/mrgoonie/multix-cli/blob/main/worker/server/compose.yaml)
builds the image from the checkout and runs it on `http://localhost:3000` with
a named volume, a read-only root file system, a 2 GB `/tmp` tmpfs for job
files, a readiness health check, and job execution on
(`MULTIX_LOCAL_JOBS=true`, one job at a time, `MULTIX_MCP_UNCAPPED_SPEND=deny`;
set them in `.env` to change them):

```bash
cp worker/server/server.env.example worker/server/.env   # fill in the two secrets
docker compose -f worker/server/compose.yaml up --build
```

[`worker/server/server.env.example`](https://github.com/mrgoonie/multix-cli/blob/main/worker/server/server.env.example)
lists every setting with how to generate each secret. `worker/server/.env` is
git-ignored; never commit it.

## First sign-in

With `MULTIX_LOCAL_AUTH=true`, the server has no account until you create the
bootstrap admin at `<origin>/dashboard/setup`. The form asks for a bootstrap
token:

- If `MULTIX_BOOTSTRAP_TOKEN` is set (a secret of at least 32 characters), use
  it. Shorter values are ignored.
- Otherwise every start generates a random token, stores only its hash, and
  prints it once to stdout (the container log). A restart replaces it, and
  setting `MULTIX_BOOTSTRAP_TOKEN` later revokes it.

The token works once: after the admin exists, `/dashboard/setup` answers `404`
and the token is void. The username is 3 to 32 lower-case letters, digits,
`.`, `_` or `-`; the password is 12 to 256 characters. Where logs are
collected centrally, set `MULTIX_BOOTSTRAP_TOKEN` from your secret store so the
token never reaches a log.

### Claim the owner from a server

A deployment platform can complete the bootstrap from its own backend instead
of the form, so no person ever sees the token. Set `MULTIX_BOOTSTRAP_TOKEN`
(32+ characters, from your secret store) together with `MULTIX_LOCAL_AUTH=true`,
then call once, right after the first deploy:

```bash
curl -X POST "$MULTIX_PUBLIC_URL/api/v1/bootstrap/claim" \
  -H "Authorization: Bearer $MULTIX_BOOTSTRAP_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"owner_email":"owner@example.com","owner_external_id":"workspace-owner-42"}'
```

Send `owner_email`, `owner_external_id` or both (an email of at most 254
characters, an id of 1 to 256 printable characters without spaces). The
response is `200`:

```json
{
  "account_id": "local-…",
  "owner_email": "owner@example.com",
  "owner_external_id": "workspace-owner-42",
  "claimed_at": "2026-12-16T09:30:00.000Z",
  "set_password_url": "https://multix.example.com/dashboard/set-password?token=…",
  "set_password_expires_at": "2026-12-16T09:45:00.000Z"
}
```

- The first claim creates the owner's local account and closes setup: from
  then on `/dashboard/setup` answers `404` and the token no longer opens it.
- The token then only replays the claim. The same owner (the same email,
  compared lower-case, and the same external id) gets the same account, so
  retries are safe; any other owner gets `409` with code `already_claimed`, as
  does a server whose admin was created in `/dashboard/setup`.
- A missing or wrong token gets `401`. Every attempt counts against the
  per-IP sign-in limit (`MULTIX_AUTH_RATE_LIMIT`); once it is used up the
  address gets `429`, even with the right token. The token, the email and the external id are never logged.
- Without `MULTIX_BOOTSTRAP_TOKEN`, or with `MULTIX_LOCAL_AUTH` unset, the route
  answers `404`. A token the server generated and printed is not accepted, and
  the hosted Cloudflare deployment has no such route.
- The claim sets no password. Instead, while the owner has none, the response
  carries `set_password_url`: a one-time link to `/dashboard/set-password`
  where the owner chooses a username and password (the same rules as the setup
  form) and is signed in. Hand the link to the owner, for example by opening
  it in their browser; do not log or store it.
- The link is single use and expires after 15 minutes
  (`set_password_expires_at`). The server keeps only a hash of it. Each claim
  issues a fresh link and invalidates the previous one, so there is never more
  than one live link; replay the claim if the link expired. Once the owner has
  set a password, `set_password_url` and `set_password_expires_at` are `null`,
  and the bootstrap token can no longer reach the account.

The admin is the only local account. Other people sign in with GitHub: set
`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (callback
`<origin>/oauth/github/callback`) and list them in `MULTIX_ALLOWED_USERS`. With
`MULTIX_LOCAL_AUTH` unset, GitHub is the only sign-in and the local admin can
no longer sign in.

Then connect clients exactly as in
[Connect a client](/guides/mcp-server/#connect-a-client), with your origin's
`/mcp`.

## Job execution

Job execution is off unless `MULTIX_LOCAL_JOBS=true`. When it is on, the
server checks at start that the `multix` CLI is on `PATH` (the image has it)
and refuses to start otherwise. The `server_started` log line reports
`"jobs":"enabled"` or `"jobs":"disabled"`, and `/health/ready` reports `jobs`
the same way.

How a job runs:

- `multix_run`, `multix_job_status`, `multix_job_cancel` and
  `POST /api/v1/jobs`, `GET /api/v1/jobs/{id}`,
  `POST /api/v1/jobs/{id}/cancel` use the same code, input checks, caps and
  spend guard as on Cloudflare. Only the place the CLI runs changes.
- Each job is one `multix` process started with an argument list (never a
  shell) in its own directory under `/tmp`, removed when the job ends. Input
  URLs are downloaded only from public HTTPS addresses, checked on the address
  actually connected to. The whole job has a 30-minute limit.
- The account's provider keys are passed to the process in memory for that job
  only. They are never written to disk; stdout and stderr are returned with
  the key values replaced by `[redacted]`.
- Output files are uploaded to the account's R2 or S3-compatible bucket set in
  `/dashboard` (Storage) and returned as links. Without a bucket, the files are
  not kept: the result lists their names and sizes with `url: null`, and
  provider URLs printed by the CLI are returned unchanged.
- Job records (status, result, owner; no keys, no arguments) are kept in
  `$MULTIX_DATA_DIR/jobs` (mode `0700`) for 7 days.

Concurrency:

- `MULTIX_LOCAL_MAX_CONCURRENT_JOBS` (1 to 64, default `1`) is the number of
  CLI processes that may run at once. The server-wide cap
  `MULTIX_MAX_JOBS_TOTAL` is lowered to this value, so a job over the limit is
  refused with `server at capacity` (MCP error, REST `429`) before any
  provider is called. `MULTIX_MAX_JOBS_PER_ACCOUNT` (default `2`) still limits
  each account.
- A job keeps its slots until its CLI process has exited, also after a
  cancel or a timeout, so a job started right after a cancel may be refused
  for a moment while the old process stops. A CLI that ignores `SIGTERM` is
  killed with `SIGKILL` 10 seconds later.
- Size CPU, memory and `/tmp` for that many jobs: a job may download up to
  200 MB per input file, and video jobs run `ffmpeg`.

Restart and shutdown:

- On `SIGTERM` running jobs are stopped at once and recorded as `failed` with
  an `interrupted` explanation; a caller still waiting on one gets that
  result. Their slots are freed before the database closes when their CLI
  exits within the shutdown wait; otherwise the next start frees them.
- A job that was running when the process died is recorded the same way at
  the next start. It is never run again, so a billed provider call is not
  repeated: the caller starts a new job to retry. Every job slot the previous
  process left behind is cleared at start.

One replica per volume: the executor holds a lock socket in
`$MULTIX_DATA_DIR/jobs`, which stops a second process on the same host from
using the same directory. It cannot see a process on another node, so never
share the data volume between replicas (use a `ReadWriteOnce` volume and
`replicas: 1`).

Spend: set `MULTIX_MCP_UNCAPPED_SPEND=deny` (the template default) so a run
whose cost the operator caps cannot bound is refused. Without it the code
default is `budget`, which runs such a command only when the caller gives
`max_cost_usd` and the price is known and fits.

## Configuration

Required:

| Variable | Effect |
|---|---|
| `MULTIX_PUBLIC_URL` | The external origin users and MCP clients reach, for example `https://multix.example.com` (`http://` only for `localhost`). Every request URL is rebuilt on it; `Host` and `X-Forwarded-*` headers are ignored, so they cannot steer OAuth metadata or redirects. Without a valid value the app answers `503` and readiness fails. |
| `SESSION_SECRET` | At least 32 characters (`openssl rand -hex 32`). Signs dashboard cookies and form tokens. |
| `SECRETS_ENCRYPTION_KEY` | Base64 of exactly 32 random bytes (`openssl rand -base64 32`). Encrypts saved provider keys. |
| `MULTIX_LOCAL_AUTH` or `GITHUB_CLIENT_ID` + `GITHUB_CLIENT_SECRET` | At least one sign-in method. `MULTIX_LOCAL_AUTH=true` enables local sign-in. |

Sign-in:

| Variable | Effect |
|---|---|
| `MULTIX_BOOTSTRAP_TOKEN` | Optional bootstrap token (32+ characters). Without it a token is generated and printed at each start until the admin exists. When set, it also enables the one-time [owner claim](#claim-the-owner-from-a-server) at `POST /api/v1/bootstrap/claim`. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Optional GitHub sign-in. |
| `MULTIX_ALLOWED_USERS` | GitHub logins or verified emails allowed to sign in with GitHub. Empty allows no GitHub account. |
| `MULTIX_REVIEW_MODERATORS` | Optional: accounts that may remove any [team or public catalogue review](/commands/catalog/#team-and-public-reviews) or note, as `github:<login>`, `local:<username>` or account ids (`gh-<digits>`, `local-…`). Bare logins are ignored. |

Server:

| Variable | Default | Effect |
|---|---|---|
| `HOST` | `0.0.0.0` | Listen address. |
| `PORT` | `3000` | Listen port. |
| `MULTIX_DATA_DIR` | `/data` | Directory of `multix.sqlite`, the usage ledgers and media library indexes in `accounts/` and the job records in `jobs/`. Must be persistent. |
| `MULTIX_TRUST_PROXY_HOPS` | `0` | Reverse proxies in front of the server that append to `X-Forwarded-For` (0 to 10). `0` uses the socket peer as the client IP for per-IP rate limits; set `1` behind one ingress. |
| `MULTIX_SHUTDOWN_TIMEOUT_MS` | `20000` | Time open requests and background work get to finish after `SIGTERM` (0 to 300000). |
| `MULTIX_MAX_BODY_BYTES` | `16777216` | Largest request body the listener accepts (64 KiB to 64 MiB); larger bodies get `413`. Route limits such as the 64 KiB `/mcp` limit still apply. |
| `MULTIX_MCP_RATE_LIMIT` | `60` | Requests per minute per account on `/mcp` and the REST API. |
| `MULTIX_AUTH_RATE_LIMIT` | `30` | Requests per minute per client IP on sign-in and other auth routes. |
| `MULTIX_LIBRARY_ENABLED` | on | `false` turns the [media library](/guides/media-library/#turn-it-off) off. Jobs and files are not affected. |

Jobs:

| Variable | Default | Effect |
|---|---|---|
| `MULTIX_LOCAL_JOBS` | off | `true` runs `multix_run` jobs as child processes of the server (needs the `multix` CLI on `PATH`), or as Kubernetes Jobs with `MULTIX_JOB_EXECUTOR=kubernetes` ([Kubernetes Job executor](#kubernetes-job-executor)). |
| `MULTIX_LOCAL_MAX_CONCURRENT_JOBS` | `1` | CLI processes that may run at once (1 to 64). Also caps `MULTIX_MAX_JOBS_TOTAL`. |
| `MULTIX_MAX_JOBS_PER_ACCOUNT` | `2` | Jobs one account may run at once. |
| `MULTIX_MCP_UNCAPPED_SPEND` | `budget` | `deny` refuses runs the operator caps cannot bound (recommended, the template default); `budget` needs `max_cost_usd`; `allow` runs them. |
| `MULTIX_ROUTE_FALLBACK` | `false` | `true` allows opted-in [provider fallback](/guides/provider-routing/#enable-fallback-on-a-server); needs jobs and the usage ledger. |

The `MULTIX_MCP_*` tool limits in the [Worker configuration](/guides/mcp-server/#configuration)
are read the same way. An invalid number in the server table stops the process
at start with a message naming the variable. The parser is
[`worker/server/server-config.ts`](https://github.com/mrgoonie/multix-cli/blob/main/worker/server/server-config.ts).

## Health, shutdown and smoke test

- `GET /health` (liveness): `{ "ok": true }` while the process serves requests.
- `GET /health/ready` (readiness): `200` when the database is writable and the
  configuration is complete (and, with jobs enabled, the job executor accepts
  jobs), otherwise `503` with `checks` naming the failing part. It also
  answers `503` while the server is draining. `jobs` says `enabled` or
  `disabled`.

On `SIGTERM` or `SIGINT` readiness turns `503`, the listener stops accepting
and running jobs are stopped and recorded as interrupted. Open requests and
background work get `MULTIX_SHUTDOWN_TIMEOUT_MS` to finish; at the same time
job processes get the smaller of 10 seconds and half that timeout to exit
(plus up to 5 seconds to record them and free their slots). Then the database
is closed. Give the orchestrator a longer grace period than the larger of that
timeout and 15 seconds.

`npm run smoke:server` in `worker/` checks a running server end to end as an
MCP client would: readiness, admin setup or sign-in, client registration, PKCE
authorization with consent, then `tools/list` and a `multix_catalog` call (no
provider is contacted). On a fresh server it creates the admin with the given
credentials.

```bash
npm ci --prefix worker
cd worker
MULTIX_SMOKE_URL=http://localhost:3000 \
MULTIX_SMOKE_USERNAME=admin \
MULTIX_SMOKE_PASSWORD='<12+ characters>' \
MULTIX_SMOKE_BOOTSTRAP_TOKEN='<token from the log>' \
npm run smoke:server
```

`MULTIX_SMOKE_URL` must equal the server's `MULTIX_PUBLIC_URL`. The bootstrap
token is needed only while setup is still open.

## Kubernetes (TOSE) contract

What a Kubernetes or TOSE deployment must provide:

| Item | Contract |
|---|---|
| Image | `ghcr.io/mrgoonie/multix-server`, pinned by version tag or digest. |
| Replicas | Exactly `1`, with strategy `Recreate`. A rolling update would run two processes on one SQLite file. |
| Port | Container port `3000` (`PORT`), HTTP. Terminate TLS at the ingress. |
| Paths | Send every path to the server. `/share/*` ([public links](/guides/media-library/#share-files-with-a-public-link)) must be reachable by visitors without a sign-in in front of it; its addresses are secrets, so leave them out of the access log of your proxy. |
| Volume | A persistent volume (PVC, `ReadWriteOnce`) at `/data`. An `emptyDir` loses every account at the next restart. |
| Writable paths | Only `/data` and `/tmp` (an `emptyDir`, sized for the job files); the root file system can be read-only. |
| User | Non-root `node` (uid 1000); set `fsGroup: 1000` so the volume is writable. |
| Environment | `MULTIX_PUBLIC_URL` (the ingress origin), `MULTIX_LOCAL_AUTH=true` and/or GitHub sign-in, `MULTIX_TRUST_PROXY_HOPS=1` behind one ingress; for jobs `MULTIX_LOCAL_JOBS=true`, `MULTIX_LOCAL_MAX_CONCURRENT_JOBS` and `MULTIX_MCP_UNCAPPED_SPEND=deny`. |
| Secrets | `SESSION_SECRET`, `SECRETS_ENCRYPTION_KEY`, `MULTIX_BOOTSTRAP_TOKEN`, and `GITHUB_CLIENT_SECRET` / `MULTIX_ALLOWED_USERS` if used, injected from the secret store, never written into manifests. |
| Probes | Liveness `GET /health`, readiness `GET /health/ready`. |
| Shutdown | `terminationGracePeriodSeconds` above the larger of `MULTIX_SHUTDOWN_TIMEOUT_MS` and 15 s (for example 30 s for the 20 s default). |
| Resources | With jobs enabled, the CLI processes (and `ffmpeg`) run inside this container: size CPU, memory and `/tmp` for `MULTIX_LOCAL_MAX_CONCURRENT_JOBS` jobs. The values below are a starting point for one job at a time, not a benchmark; adjust them from observed usage. |

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: multix-server
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels: { app: multix-server }
  template:
    metadata:
      # The second label lets the server reach job pods (Kubernetes Job executor).
      labels: { app: multix-server, app.kubernetes.io/name: multix-server }
    spec:
      terminationGracePeriodSeconds: 30
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        fsGroup: 1000
      containers:
        - name: multix-server
          image: ghcr.io/mrgoonie/multix-server:<version>
          ports:
            - containerPort: 3000
          env:
            - { name: MULTIX_PUBLIC_URL, value: https://multix.example.com }
            - { name: MULTIX_LOCAL_AUTH, value: "true" }
            - { name: MULTIX_TRUST_PROXY_HOPS, value: "1" }
            - { name: MULTIX_LOCAL_JOBS, value: "true" }
            - { name: MULTIX_LOCAL_MAX_CONCURRENT_JOBS, value: "1" }
            - { name: MULTIX_MCP_UNCAPPED_SPEND, value: deny }
          envFrom:
            - secretRef:
                name: multix-server-secrets   # SESSION_SECRET, SECRETS_ENCRYPTION_KEY, MULTIX_BOOTSTRAP_TOKEN
          livenessProbe:
            httpGet: { path: /health, port: 3000 }
          readinessProbe:
            httpGet: { path: /health/ready, port: 3000 }
          resources:
            requests: { cpu: 500m, memory: 512Mi }
            limits: { memory: 2Gi }
          securityContext:
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            capabilities: { drop: [ALL] }
          volumeMounts:
            - { name: data, mountPath: /data }
            - { name: tmp, mountPath: /tmp }
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: multix-data
        - name: tmp
          emptyDir: { sizeLimit: 2Gi }
```

## Kubernetes Job executor

By default a job's CLI runs inside the server container. On Kubernetes you can
run each job in its own pod instead: set `MULTIX_JOB_EXECUTOR=kubernetes`
together with `MULTIX_LOCAL_JOBS=true`. The server then creates one Kubernetes
Job per job and talks to the job server in its pod. Everything in
[Job execution](#job-execution) still applies: the same caps and spend guard,
`MULTIX_LOCAL_MAX_CONCURRENT_JOBS` as the number of job pods at once, job
records in `$MULTIX_DATA_DIR/jobs`, and one replica per data volume.

What changes:

- Each job runs in a pod of the job image, built from
  `worker/container/Dockerfile` and published next to the server as
  `ghcr.io/mrgoonie/multix-job:<version>`. Use the same version as the
  server (or pin its digest from the same publish run). For a release
  published before the job image was, or for a private registry, build and
  push it yourself from that release's source:

  ```bash
  docker build -f worker/container/Dockerfile -t <registry>/multix-job:<version> .
  docker push <registry>/multix-job:<version>
  ```

  For a private registry, create a pull Secret in the namespace and name it in
  `MULTIX_K8S_JOB_IMAGE_PULL_SECRETS`:

  ```bash
  kubectl -n <namespace> create secret docker-registry multix-job-pull \
    --docker-server=<registry> --docker-username=<user> --docker-password=<token>
  ```

  A missing or wrong pull Secret leaves the job pod in `ImagePullBackOff`; the
  job then fails after 5 minutes with "The job pod did not start in time".
  Check `kubectl -n <namespace> describe pod -l app.kubernetes.io/component=job`.

- The Job never retries (`backoffLimit: 0`, `restartPolicy: Never`), so a
  failed or evicted pod never repeats a billed provider call. The pod has no
  service account token and no service links, runs as a non-root user with a
  read-only root file system, no capabilities, CPU and memory limits and a
  size-limited `/tmp`.
- The job spec, with the account's provider keys, is sent once to the pod's
  job server over the pod network (`POST :8080/jobs`). It is never written to
  a Kubernetes object, a log or the job record. Use a network plugin that
  encrypts pod traffic if your node network is not trusted.
- However a job ends (finished, canceled, lost or timed out), the server asks
  its job server to stop the CLI, deletes the Job and keeps the job's slot
  until the pod is gone, waiting up to 60 seconds. On shutdown it waits only
  for the shutdown budget; the Job is deleted first, so Kubernetes still
  stops the pod. At start the server deletes every Job the previous process
  left, after recording those jobs as interrupted; they are never run again.
- A result counts only when the job server reports this job's id, so another
  job (or another pod that got the same IP) is never taken for it.
- If the server is gone, Kubernetes stops a job pod by itself once its time
  limit plus a margin has passed (`activeDeadlineSeconds`, a few minutes over
  the job's own limit) and removes the Job 5 minutes after that.

Setup:

1. Apply [`worker/server/k8s/job-executor.yaml`](https://github.com/mrgoonie/multix-cli/blob/main/worker/server/k8s/job-executor.yaml)
   in the server's namespace. It creates the `multix-server` service account,
   a role that may only create, list and delete Jobs, list pods and read the
   NetworkPolicy, and the `multix-job-egress` NetworkPolicy. The role cannot
   read Secrets through the API, but a Job it creates could mount any Secret
   of its namespace: give multix-server a namespace of its own, holding
   nothing else, labelled `pod-security.kubernetes.io/enforce=restricted`
   (the job pods meet that profile).
2. Run the server pod with `serviceAccountName: multix-server` and the label
   `app.kubernetes.io/name: multix-server` (the job pods accept connections
   from that label only), and set:

   ```yaml
   - { name: MULTIX_LOCAL_JOBS, value: "true" }
   - { name: MULTIX_JOB_EXECUTOR, value: kubernetes }
   - { name: MULTIX_K8S_JOB_IMAGE, value: ghcr.io/mrgoonie/multix-job:<version> }
   ```

3. The server refuses to start when the NetworkPolicy is missing, or when it
   does not select the job pods by label or does not restrict both ingress and
   egress. The `server_started` log line shows `"job_executor":"kubernetes"`.

The NetworkPolicy lets job pods reach cluster DNS and any address outside the
private and special ranges (RFC 1918, carrier-grade NAT, loopback,
link-local metadata, IPv6 unique-local and link-local, and a few more), and
lets only the server reach their port. That blocks pod, service, node,
metadata and control-plane addresses only when they lie in those ranges: if
any of them are public (public IPv4 ranges, or IPv6 global pod addresses as
on EKS IPv6), add them to the `except` lists. With NodeLocal DNSCache, add an
egress rule to its address (`169.254.20.10` by default), or job DNS lookups
fail. The policy works only with a network plugin that enforces
NetworkPolicy (for example Calico or Cilium); the server cannot check that,
so check your cluster.

| Variable | Default | Effect |
|---|---|---|
| `MULTIX_JOB_EXECUTOR` | `local` | `kubernetes` runs each job as a Kubernetes Job. Needs `MULTIX_LOCAL_JOBS=true`; the server refuses to start without it. |
| `MULTIX_K8S_JOB_IMAGE` | required | The job image, `ghcr.io/mrgoonie/multix-job:<version>` (same version as the server) or your own build of `worker/container/Dockerfile`. |
| `MULTIX_K8S_NAMESPACE` | the server pod's namespace | Namespace of the job Jobs and the NetworkPolicy. |
| `MULTIX_K8S_JOB_NETWORK_POLICY` | `multix-job-egress` | NetworkPolicy that must exist and select the job pods. |
| `MULTIX_K8S_INSTANCE` | `multix-server` | Label value of this deployment's job pods; give each deployment in a namespace its own, and match it in the NetworkPolicy. |
| `MULTIX_K8S_JOB_CPU`, `MULTIX_K8S_JOB_MEMORY`, `MULTIX_K8S_JOB_TMP_SIZE` | `1`, `2Gi`, `2Gi` | Requests and limits of each job pod, and the size of its `/tmp`. |
| `MULTIX_K8S_JOB_IMAGE_PULL_SECRETS` | none | Comma-separated names of image pull Secrets (for example of type `kubernetes.io/dockerconfigjson`) in `MULTIX_K8S_NAMESPACE`, set as the job pods' `imagePullSecrets` so the job image can come from a private registry. The pods reference the Secrets by name; the server never reads them, so its Role needs no access to Secrets. Unset, the job pods get the pull Secrets of the namespace's `default` ServiceAccount, if it has any, or else pull with the nodes' own credentials. Set, this list replaces the ServiceAccount's, so name every Secret the image needs. |

## Network egress

The server process can only `fetch` public addresses (see above). When the
server runs jobs ([issue #550](https://github.com/mrgoonie/multix-cli/issues/550)),
each job's `multix` CLI runs as a child process in the server's own network
namespace, so a URL-valued CLI option the CLI fetches itself is held to the
same rule:

- The job executor starts a proxy on `127.0.0.1` (random port, random
  per-process credential) and starts every job CLI with `HTTP_PROXY`,
  `HTTPS_PROXY`, `ALL_PROXY` (and their lower-case forms) pointing to it,
  `NO_PROXY` empty and `NODE_USE_ENV_PROXY=1`, so Node's `fetch`, `ffmpeg` and
  `curl` all go through it. The job's own keys cannot replace these variables.
- The proxy resolves each host name when it connects, refuses the connection
  (`403`) when any resolved address is loopback, private (RFC 1918, ULA),
  link-local (including `169.254.169.254` metadata), CGNAT, multicast,
  reserved or documentation space, and connects only to the address it
  checked. IP literals are checked directly. A host name that rebinds between
  lookups is checked again on every connection.
- Job inputs (`inputs`) are downloaded by the executor with the same check.
- Node's `fetch` honours these variables only from Node 22.21 (or 24.0). At
  start-up the executor runs `node` from its `PATH` with the proxy variables
  and refuses to start when that request does not reach the proxy, so an older
  runtime cannot silently connect directly. The published image ships a
  compatible Node.

This covers clients that honour the proxy variables. As defence in depth, also
deny private egress for the server pod at the network layer. On Kubernetes,
with a CNI that enforces NetworkPolicy (the server needs DNS and the public
internet, and no in-cluster service):

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: multix-server-egress
spec:
  podSelector:
    matchLabels: { app: multix-server }
  policyTypes: [Egress]
  egress:
    - to:   # cluster DNS
        - namespaceSelector: {}
          podSelector:
            matchLabels: { k8s-app: kube-dns }
      ports:
        - { protocol: UDP, port: 53 }
        - { protocol: TCP, port: 53 }
    - to:   # public internet only
        - ipBlock:
            cidr: 0.0.0.0/0
            except: [10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16, 127.0.0.0/8]
        - ipBlock:
            cidr: ::/0
            except: ["fc00::/7", "fe80::/10", "::1/128"]
```

Check your cluster's pod and service ranges and DNS labels before applying it,
and add any of them that are not in private or CGNAT space to `except`.
With plain Docker, put the server on its own bridge network and drop traffic
from that bridge to private ranges in the `DOCKER-USER` iptables chain, for
example
`iptables -I DOCKER-USER -i <bridge> -d 169.254.0.0/16 -j DROP` (repeat for
the ranges above). `DOCKER-USER` only filters forwarded traffic; to keep the
container away from services on the Docker host itself, also drop traffic from
the bridge in the `INPUT` chain.

## Backup and restore

Everything except the secrets is in `/data`: `multix.sqlite` plus its
`multix.sqlite-wal` and `multix.sqlite-shm` files while the server runs, one
SQLite file per account in `/data/accounts` (usage, budgets, activities and the media
library), and the job records in `/data/jobs`.

- **Offline:** stop the server (or scale to 0), copy the whole `/data`
  directory, start it again.
- **Online:** use SQLite's backup, which reads a consistent copy including the
  WAL, from a tool that mounts the same volume, for example
  `sqlite3 /data/multix.sqlite ".backup '/backup/multix.sqlite'"`. Do the
  same for each `.sqlite` file under `/data/accounts`. The image
  does not include the `sqlite3` CLI. Copying only the `.sqlite` files from a
  running server can miss recent writes.

Back up `SECRETS_ENCRYPTION_KEY` with the data: without it the saved provider
keys in a restored database cannot be read. To restore, stop the server,
replace the contents of `/data`, and start it.

To move only the media library of one account, or restore it on another server with
another bucket, use a [library backup](/guides/library-backups/).

## PostgreSQL (design note, not implemented)

The server supports only SQLite. A PostgreSQL adapter is not implemented. It
would not change the Worker code: it would provide the same binding interfaces
the SQLite adapters implement today
([`sqlite-kv-namespace.ts`](https://github.com/mrgoonie/multix-cli/blob/main/worker/server/sqlite-kv-namespace.ts)
for the KV namespaces, [`durable-object-host.ts`](https://github.com/mrgoonie/multix-cli/blob/main/worker/server/durable-object-host.ts)
for Durable Object storage and alarms) on PostgreSQL tables equivalent to the
`kv`, `do_storage` and `do_alarm` tables. PostgreSQL alone would not allow
more than one replica: the rate limiters are in memory, and each Durable Object
instance and its alarms run inside one process, so several replicas would also
need shared rate limiting and a single owner per object.
