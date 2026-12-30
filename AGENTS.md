# AGENTS.md — contributor and agent workflow

Rules for anyone (human or AI agent) changing `multix-cli`. Follow them so that
parallel contributors do not step on each other.

## Issue workflow

Every change starts from a GitHub issue. Before writing code:

1. Search open issues and PRs for duplicates. If a related or duplicate issue
   exists, comment on it with a link to the issue you are working on instead of
   opening a second thread.
2. Assign yourself to the issue (`gh issue edit <n> --add-assignee @me`). An
   issue that is already assigned and labelled `in progress` belongs to someone
   else: comment and coordinate before touching it. Agent sessions often share
   one GitHub account, so an assignee that is `@me` proves nothing; step 3
   decides.
3. Claim it with a comment `Claimed by <session>, branch <branch>`, then
   re-read the issue's comments. The claim listed first on the issue wins. If
   an earlier claim exists, stop and support it (review, evidence) instead of
   building a second fix. Release a claim you abandon with a `Released`
   comment. A claim with no linked branch, PR or comment for 24 hours is
   stale: claim it anew and link the stale claim.
4. Move the issue through the status labels as the work advances. Only one
   status label should be on an issue at a time — remove the previous one.

| Label | Meaning |
|---|---|
| `in progress` | Someone is implementing it now. |
| `blocked` | Waiting on something outside the change (credential, upstream fix, decision). Explain the blocker in a comment. |
| `in review` | Implementation finished; under code review in an isolated context (a separate reviewer or review agent that did not write the code). |
| `done` | PR opened and linked to the issue (`Closes #<n>` in the PR body). |
| `shipped` | PR merged into `main`. |

Priority labels (`priority: P1`–`P3`) are set during triage; pick the highest
priority unassigned issue first.

```bash
gh issue edit 123 --add-assignee @me --add-label "in progress"
gh issue edit 123 --remove-label "in progress" --add-label "in review"
gh issue edit 123 --remove-label "in review" --add-label "done"     # after the PR is opened
gh issue edit 123 --remove-label "done" --add-label "shipped"       # after merge
```

Re-check right before you open a new issue or a PR, with direct reads rather
than `--search` (the search index lags behind by up to a minute, which is
exactly the window in which parallel sessions collide):

```bash
gh issue view 123 --json comments,closedByPullRequestsReferences   # claims and PRs that close it
gh pr list --limit 20                                               # newest open PRs first
gh issue list --limit 20                                            # newest open issues first
```

If another PR or issue already covers the work, do not open yours. When two
cover the same work, keep the one tied to the earliest claim (or, with no
claim, the one opened first); close the other with a link to it instead of
racing to merge, and carry over any evidence it adds.

Found an unrelated bug, security gap, or hardening opportunity while working?
Open a new issue for it (with evidence) rather than widening the current PR.

## Branches, commits, PRs

- Branch from `main`: `feat/<scope>-<slug>`, `fix/<scope>-<slug>`, `docs/<slug>`, `chore/<slug>`.
- Use a separate git worktree per issue when several issues are in flight.
- Conventional commits (`feat(replicate): …`, `fix(gemini): …`); release-please builds the changelog from them.
- One issue per PR; put `Closes #<n>` in the PR body, plus a
  `Documentation impact` section (see
  [Documentation impact](#documentation-impact-required-for-every-change)).
- Do not merge release-please PRs as part of feature work; they publish to npm.
- `release-please.yml` merges its own release PR, so every merge into `main`
  with a `feat`, `fix`, `perf`, `refactor` or `docs` commit publishes a new npm
  version (these have visible changelog sections in
  `release-please-config.json`); `chore`, `ci`, `build`, `test` and `style` do
  not. A `!` in the commit type or a `BREAKING CHANGE:` footer publishes a new
  major version; use it only for a deliberate breaking change.
- `release-please-beta.yml` does the same on `dev`: it validates (lint,
  typecheck, build, test) and merges its own beta release PR, then publishes
  `vX.Y.Z-beta.N` to npm with dist-tag `beta` through `publish.yml`, so every
  such merge into `dev` publishes a beta with no manual step.
- release-please can put an older text of a file on its branch when a merge lands
  while it builds the release PR. Both workflows therefore run
  `.github/scripts/repair-release-branch.mjs` before they validate and merge: it
  rebuilds the version files from the current branch and stops the release when
  the PR changes any other file. Its known file set is `extra-files` in the
  release-please config plus `package.json`, `package-lock.json`, the changelog
  and the manifest.
- Betas track their version in `.release-please-manifest-beta.json`; only
  stable releases write `.release-please-manifest.json`, and the stable
  workflow refuses a version with a prerelease suffix. After a stable release,
  when you merge `main` back into `dev`, set the beta manifest to the new
  stable version so the next beta is a prerelease of the following version.
- Dependencies: keep lockfile diffs confined to the packages you meant to
  change.

## Verification before review

A Worker from before the prompt library cannot restore a backup that holds
prompt rows (the whole restore fails); roll forward rather than back once
accounts have saved prompts.

When rolling back the Worker, keep the account-record scope check in
`worker/src/accounts/api-key-store.ts`. Workers through 1.41.0 read the original
scopes from the lookup and would restore permissions removed in the dashboard.
Roll forward with the verifier intact if any keys have been edited.

```bash
npm ci
npm run lint
npm run typecheck
npm run build        # the smoke tests execute dist/cli.js, so build before testing
npm test             # MULTIX_DISABLE_HOME_ENV=1 is set by vitest.config.ts
npm run verify:docs  # when docs-site/ changed (needs `npm ci --prefix docs-site`)
npm run check:mcp    # when worker/ or a client it imports changed
```

- Running the test suite needs Node 20.19+ or 22.12+ (required by vite, which
  vitest uses). The published CLI itself still supports Node ≥ 20.
- In a fresh worktree, run `npm ci --prefix worker` before `check:mcp`.
- Tests must not call paid APIs by default. Mock `globalThis.fetch`
  (`tests/helpers/mock-fetch.ts`) or inject a fetch function.
- Optional live smoke tests must be gated behind an explicit env opt-in and the
  provider credential, and must never print key values.
- Attach evidence (test output, CLI output with secrets redacted) to the PR.

## Code conventions

- TypeScript ESM, Node ≥ 20, Biome for lint/format, kebab-case file names.
- Providers live in `src/providers/<name>/`; register the command group in
  `src/commands/index.ts`, and add the key to `src/commands/check.ts`,
  `src/commands/check-helpers/setup-hints.ts`, `.env.example`, `README.md`,
  the docs site (`docs-site/src/content/docs/**`, English and Vietnamese), and
  `skill/SKILL.md`.
- A new task-serving command must be added to
  `src/capabilities/command-capabilities.ts` (or `UTILITY_COMMANDS` there if it
  serves no task). Only models checked against the provider's own schema go in
  `src/capabilities/model-registry.ts`, with their `source` URL and `verified_at`.
  Regenerate the worker catalog with `npm run catalog` in `worker/`.
- Pass every required key through `requireKey()` from `src/core/required-key.ts`
  in the provider's node-side factory: a real run stops with `MISSING_KEY`, and
  `--dry-run` works without the key. Add the group to
  `tests/smoke/dry-run-missing-key.test.ts`.
- Provider discovery (`src/catalog/discovery/`) lists what a provider serves now
  and never feeds the registry, defaults, rate cards or budgets. Add a provider
  as an adapter in `adapters/` that reads its official list and schema, with
  fixture tests (paging, rate limit, removal, no schema); models become verified
  only through the registry above.
- Third-party prices (`src/catalog/feeds/`) are display only: nothing in
  `src/budget`, `compare`, `recommend` or a provider may import them (a test
  checks this), every payload keeps the feed's attribution, and a rate card
  changes only after someone reads the provider's own page. Before adding a
  feed, verify its licence and record it with the source commit.
- Keep provider HTTP clients free of `node:*` imports (take `fetch`, `apiKey`
  and `baseUrl` as inputs) so they can be reused by non-Node runtimes such as a
  Cloudflare Worker. File-system, env loading and downloads stay in the command
  layer.
- Never log API keys, signed URLs, or full prompts at info level. Use
  `redact()` from `src/core/redact.ts` for keys.
- `worker/` is a separate package (remote MCP server for Cloudflare Workers)
  that imports runtime-neutral provider clients from `src/providers/**`. It is
  not published with the CLI. When you change a client it uses, run
  `npm run check:mcp` (worker typecheck, tests, and a bundle check that fails
  on any `node:*` or bare Node built-in import, `commander`, `execa`, or CLI code).
- `skill/` holds the `multix` entry skill and nested task skills
  (`skill/<name>/SKILL.md`). The Worker bundles them as its built-in MCP
  skills catalogue (`npm run skills` in `worker/`, run before dev, build,
  typecheck, test and deploy; the generated JSON is gitignored). Each
  SKILL.md needs `name` equal to its directory, a one-line `description`
  that is valid YAML, the release-please `version:` line and
  `metadata.tasks` with task ids from `src/capabilities/capability-types.ts`;
  add a new task skill to `extra-files` in both `release-please-config.json`
  and `release-please-beta-config.json` (a worker test checks this).
- Scripts that run in the Dashboard live in `worker/client/` (browser TypeScript,
  no CDN). `npm run client` in `worker/` bundles them into a gitignored JSON that
  the Worker serves itself; `npm run generate` runs it together with `skills`,
  and the same npm scripts run it first. A page works without its script, and
  only its own CSP allows it.
  Each top-level `.ts` there is one bundle; shared modules go in subfolders and
  their tests in `client/test/`. Large viewers (pdf.js, three.js) are a separate
  JSON that is read only when a browser asks for one. Files a user stored are
  shown only as the types in `src/library/preview-types.ts`; a viewer that parses
  a file (PDF, 3D, text) belongs in the sandboxed page `src/pages/viewer-frame.ts`,
  never in the Dashboard page.
- `worker/server/` is the self-hosted Node runtime (`multix-server`): it runs
  the Worker's own handler with Node adapters for its bindings (SQLite KV and
  Durable Object storage, in-memory rate limits, a public-only `fetch`) and
  must keep working when a binding or `WorkerEnv` changes. With `MULTIX_LOCAL_JOBS=true`,
  `MULTIX_JOBS` is bound to the local child-process executor
  (`worker/container/local-executor.mjs`, see `worker/server/local-jobs.ts`) and
  `MULTIX_JOB_QUOTA` to `AccountJobQuota` on SQLite; otherwise both are unbound
  and job tools are absent. `MULTIX_USAGE` (`AccountUsage`, `worker/src/usage/`)
  keeps one SQLite file per account under `<data>/accounts/`, and so does
  `MULTIX_LIBRARY` (`AccountLibrary`, `worker/src/library/`). Its tests
  (`worker/server/test/`) run in the worker's `npm test`, `npm run typecheck`
  covers `tsconfig.server.json`, and `npm run build:server` bundles it
  (`worker/server/Dockerfile` builds the image). Pull requests that touch
  `worker/**`, `src/**` or `skill/**` build both self-hosted images
  (`self-hosted-images.yml`) and smoke-check them with
  `.github/scripts/check-self-hosted-image.sh <image> <server|job> <version>`,
  which also runs against a local build; releases publish both images
  (`publish-server-image.yml`). User guide:
  `docs-site/src/content/docs/guides/self-hosted-server.md`.
  Job CLIs started by `worker/container/local-executor.mjs` share the
  server's network, so their HTTP(S) must go through the public-only proxy in
  `worker/container/egress-proxy.mjs`: a `runJob` wrapper passed to the
  executor has to forward the `egressEnv` it receives to `job-runner.mjs`.
  With `MULTIX_JOB_EXECUTOR=kubernetes` the executor's `runJob` is
  `worker/container/k8s-job-runner.mjs` instead: each job runs as a
  Kubernetes Job of the job image, talking to `job-server.mjs` in its pod,
  so a change to the job server's HTTP contract or result shape must keep
  that runner working too. Its pods are confined by the NetworkPolicy in
  `worker/server/k8s/job-executor.yaml`, which the server checks at start.
- To react to finished jobs, add a consumer to `COMPLETION_CONSUMERS` in
  `worker/src/jobs/job-completion.ts` (the usage ledger and the media library are two). Delivery is at
  least once on both runtimes, so key it by the job id.
- The media library (`worker/src/library/`): REST, MCP and the dashboard call
  `LibraryService` and never the index, so rules and errors stay the same
  everywhere. Bucket listings decide which files exist; job reports only add
  detail. Never store credentials or signed links in the index, and no prompts outside recorded runs and video analyses, which keep them with link queries removed. Applied
  migrations in `library-schema.ts` are immutable: add a new one.
- For video analyses, keep file visibility and the recovery copy for snapshots
  and retries in `AccountLibrary`. Scope D1 queries by account and file version.
  Preserve the SQLite path when `MULTIX_VIDEO_QA` is unbound, including on Node.
  Follow the [video analysis guide](docs-site/src/content/docs/guides/video-analysis.md#cloudflare-worker-setup)
  to migrate D1 before deploying the Worker or to roll back.
- The job container (`worker/container/`) is rolled out before the Worker
  (`worker/scripts/roll-out-job-container.mjs`, run by `deploy-mcp.yml`), so a
  new container must work with the Worker that is still live, in both
  directions: accept the job spec it sends, and keep its responses
  (`/jobs/current` and job results) and R2 output layout readable by it. Widen
  what the container accepts first; the Worker may then send the new form in
  the same or a later change. Rolling back the Worker does not roll back the
  container, so the same rule covers a rollback. When `instance_type` or
  `max_instances` in `worker/wrangler.jsonc` differ from the live container
  application, the workflow applies them after the Worker deploy. Other fields
  of the `containers` block are not compared: after changing one, run the
  workflow manually with `apply_container_settings`. The workflow deploys only
  from `main`.
- The Cloudflare deploy secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`)
  live in the `production` GitHub Environment, which only `main` may use. A
  workflow job that deploys to Cloudflare must set `environment: production`;
  do not add the secrets back at repository level.

## Documentation

- User-facing docs: `README.md` and `docs-site/` (English at `docs/`, Vietnamese at `docs/vi/`).
- Agent-facing usage: `skill/SKILL.md`.
- Implementation plans and reports: `plans/`. Isolated code-review reports go
  in `plans/reports/` (`code-reviewer-<yymmdd>-<hhmm>-<slug>.md`).

### Documentation impact (required for every change)

Docs are part of done. Before finishing any change, assess whether it changes
anything a user, operator, contributor or agent relies on: behavior, commands,
flags, `--help` text, defaults, provider/model capabilities, MCP tool or API
schemas and response shapes, auth, config or env vars, installation, error
codes, security, costs or limits, examples, and operational workflows.

When it does, update every affected living surface in the same PR:

- Public docs: `README.md` and `docs-site/src/content/docs/**`, published at
  <https://multix.zuey.me>. Change the English page and its `vi/` counterpart
  together. The build derives each page's agent-readable `.md` route and
  `llms-full.txt` from these sources; `llms.txt` is a hand-written index in
  `docs-site/src/pages/llms.txt.ts`, so update it when a page is added,
  renamed, removed or changes scope.
- Agent-facing: `skill/SKILL.md` and the task skills in `skill/<name>/SKILL.md`,
  and command `--help`/usage strings (`src/commands/**` and
  `src/providers/<name>/commands/**`) when a command's surface changes.
- Contributor/internal: this file, `.env.example`, and any active plan in
  `plans/` that the change makes wrong. Plans and `plans/reports/` from
  finished work are historical records: do not rewrite them to match new
  behavior.

Rules:

- Accuracy over volume. Check commands, options, model names, defaults, env
  vars, URLs, snippets and screenshots against the source, tests and the
  provider's official reference. Never document a model, price or behavior
  that the code does not implement or that you did not verify.
- No noise. A refactor, test-only or internal change with no observable
  effect needs no doc edit; say so instead of making an empty one.
- When `docs-site/` changes, run `npm run verify:docs` (see
  [Verification before review](#verification-before-review)); its output tests
  fail when an English page lacks its Vietnamese or Markdown counterpart.
- Every PR body has a short `Documentation impact` section: the docs paths
  updated, or `N/A` with a one-line reason. If publication or a doc update
  genuinely has to happen separately (a release or deploy step), link the
  tracked follow-up issue and state what remains. Never skip docs silently.
