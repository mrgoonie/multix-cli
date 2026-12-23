---
title: Workflows
description: Run several multix commands as one graph on a multix server. Independent steps run at the same time, the whole price is known before the first step, and a run survives restarts without paying twice. CLI, MCP, REST API and dashboard.
---

A workflow is a file named `multix.workflow.json` in one of your
[skills](/guides/mcp-server/#author-your-own-skills). It lists multix commands and
says which step uses the result of which. A multix server runs it for your
account, with your saved keys.

There are two versions of the file:

- **Version 1** is a list. Steps run one after the other. It is described in the
  [MCP guide](/guides/mcp-server/#skill-workflows) and works as it always has.
- **Version 2** is a graph. A step waits only for the steps it uses, so the rest
  can run at the same time. This page is about version 2.

## Write a graph

This one makes a picture, a video from it and an edit of that video, in two
formats, and music that waits for nothing:

```json
{
  "version": 2,
  "description": "A short film in two formats",
  "inputs": { "subject": { "type": "string", "required": true, "max_length": 200 } },
  "matrix": { "ratio": ["16:9", "9:16"] },
  "concurrency": 3,
  "steps": [
    { "id": "still", "command": "gemini generate", "matrix": ["ratio"],
      "options": { "prompt": "{{inputs.subject}}", "aspect-ratio": "{{matrix.ratio}}" } },
    { "id": "clip", "command": "openrouter image-to-video", "matrix": ["ratio"],
      "options": { "model": "meta/muse-video-2", "prompt": "waves", "resolution": "720p" },
      "inputs": { "ref-image": "{{steps.still.image[0]}}" } },
    { "id": "edit", "command": "media optimize", "matrix": ["ratio"],
      "options": { "output": "cut.mp4" },
      "inputs": { "input": "{{steps.clip.video[0]}}" } },
    { "id": "music", "command": "elevenlabs music", "options": { "prompt": "calm" } }
  ]
}
```

| Field | Meaning |
|---|---|
| `inputs` | What a run is given, as in [version 1](/guides/mcp-server/#skill-workflows). |
| `matrix` | Up to 3 named lists of 1 to 10 values. |
| `concurrency` | Steps that may run at the same time, 1 to 4. Default 2. |
| `on_failure` | `stop` (default) or `continue`. See [When a step fails](#when-a-step-fails). |
| `steps` | 1 to 10 steps in any order: `id`, a `command` or a [`route`](#let-a-step-choose-a-provider), `args`, `options`, `inputs`, `needs` and `matrix`. |

Values may hold:

- `{{inputs.subject}}`: an input of the run.
- `{{steps.clip.video[0]}}`: the first video that `clip` made. The kinds are
  `image`, `video`, `audio`, `model` and `document`. A kind the step never makes,
  or the input never takes, is refused when you publish.
- `{{steps.clip.outputs[0]}}`: the first file of any kind.
- `{{matrix.ratio}}`: this copy's value.

Using a step's output makes a step wait for it. To wait without using its output,
name it in `needs`: `"needs": ["music"]`. Passing files between steps needs
[output storage](/guides/mcp-server/#output-storage).

### Repeat steps with a matrix

A step with `"matrix": ["ratio"]` runs once per value, as `still.1` and
`still.2`. With two axes it runs once per combination. Steps that share an axis
are joined value by value: `clip.2` uses the picture of `still.2`. A step without
the axis can take every copy in a list value: `["{{steps.clip.video[0]}}"]`.

A graph may have at most 30 steps once every copy is counted. A graph that is too
large or whose steps wait for each other in a circle is refused when you publish,
before anything can be spent.

## See the plan and its price

```bash
multix workflow plan storyboard --input subject="a red bicycle" \
  --max-cost 5 --cost-policy estimate
```

`storyboard` is one of your own private skills; for a team skill, give its full
`skill://team/…` address. The commands need `MULTIX_API_KEY`, and
`MULTIX_REMOTE_URL` for a server of your own.

A plan starts and records nothing. It lists every step with its command,
provider, model, settings, dependencies and the kind of file it makes, and adds up
the price. Each price is proven, estimated or unknown; an unknown one is shown as
unknown, never as zero. The plan also says whether the run would start under your
cost cap:

- `strict` (the default) accepts proven prices only.
- `estimate` also accepts estimates, counted at their high end.
- An unknown price never fits a cap.

## Allow it, then run it

Your account must allow a workflow before it runs. The permission covers one
revision and one digest of the file. After any change you give it again.

```bash
multix workflow describe storyboard          # the steps, revision and digest
multix workflow authorize storyboard --revision 1 --digest sha256:… \
  --max-cost 5 --cost-policy estimate
multix workflow run storyboard --input subject="a red bicycle"
```

`authorize` needs an API key with the
[`workflows:authorize` scope](/guides/rest-api/#scopes). An agent cannot give this
permission over MCP. Read the steps first.

Before the first step starts, the server checks the price of the whole graph
against your cap and holds it in your
[budgets](/guides/usage-and-budgets/#budgets). Two runs started together cannot
both use the same remaining money.

`run` waits up to 30 minutes by default (`--wait-timeout <seconds>`). With
`--no-wait` it prints the run and returns; continue with
`multix workflow status <run> --wait`. A run moves on only when something reads
it, so keep reading until it is `succeeded`, `failed` or `canceled`.

How many steps really run at once also depends on the server's job limit per
account ([`MULTIX_MAX_JOBS_PER_ACCOUNT`](/guides/mcp-server/#configuration),
default 2). Steps above it wait.

## When a step fails

- **`stop`**: no new step starts. Steps that are already running finish, and you
  keep their files.
- **`continue`**: only the steps that needed the failed one are skipped. The
  others go on.

Either way the run ends as `failed`. `result.partial` is `true` when some steps
succeeded; their outputs stay in the run. `multix workflow cancel <run>` stops the
run and its jobs.

### Unclear charges

A connection can break just as a paid step starts or ends. multix does not try
such a step again as a new purchase. If the job turns out to exist, the run picks
it up. If your usage shows that the job ran but its record is gone, the step fails.
If nobody can tell whether it cost money, the step is listed in `unresolved_steps`,
and the steps after it do not start. Open its job in
[your usage](/guides/usage-and-budgets/), or check at the provider, before you run
the workflow again.

### Repeat a request safely

Send an `idempotency_key` with a start. Repeating it with the same key and inputs
returns the first run (`replayed: true`) instead of starting a second one; the
same key with other inputs is refused. The CLI always sends one and prints it when
the answer was lost. Reading a run twice, or restarting the server during a run,
does not start a step twice either. The server keeps 50 runs: a key whose run is no
longer kept, but which your usage still shows, is refused, so use a new key.

## Run it again

A new run without the old key generates and pays for everything again, and its
files are new. To use what you already have, ask for it:

```bash
multix workflow run storyboard --input subject="a red bicycle" --reuse
```

A step is reused only when an earlier result in your
[media library](/guides/media-library/) had the same request. The step must name
its `model` and the key needs `library:read`. A reused step costs nothing and
names the run it came from. Without `--reuse`, nothing is reused.

## Let a step choose a provider

Instead of `command`, a step may have a `route`: one model on the providers you
list, chosen by a [routing policy](/guides/provider-routing/).

```json
{ "id": "clip",
  "route": { "task": "image-to-video", "model": "seedance-2.5",
             "providers": ["fal", "atlas"], "policy": "priority" },
  "options": { "prompt": "waves", "duration": 5, "resolution": "720p" },
  "inputs": { "image": "{{steps.still.image[0]}}" } }
```

- The route is part of the file, so the digest you allowed covers it. A run never
  uses a provider or model that is not in it.
- Options are `prompt`, `duration`, `resolution`, `aspect-ratio`, `audio` and
  `region`; inputs are `image` and `end-image`. They take links, not library
  references you pass as a run input.
- `"fallback": true` (with `max_attempts`, at most 3) tries the next provider, but
  only after a refusal that proves nothing was bought. It needs a cost cap in your
  permission, a server with
  [fallback turned on](/guides/provider-routing/#enable-fallback-on-a-server) and
  its usage ledger.

## Keep a record

```bash
multix workflow record <run>
```

The record holds the workflow's digest, each step's provider, model and CLI
version, hashes of requests and files, receipt ids, costs, and which step used
which file. It holds no keys and no signed links. Library ids appear only when the
library knows the file; otherwise they are `null`. In the
[media library](/guides/media-library/#how-a-file-was-made), the files of one run
are linked in the same way.

## Where to run workflows

| Where | How |
|---|---|
| CLI | `multix workflow describe`, `plan`, `authorize`, `revoke`, `run`, `status`, `record`, `cancel`, `list` |
| MCP | [`multix_workflow`](/guides/mcp-server/#skill-workflows); it cannot authorize |
| REST | [`/api/v1/workflows` and `/api/v1/workflow-runs`](/guides/rest-api/#workflows) |
| Dashboard | Open the skill: **Show price**, allow, run and follow the steps |

On a [self-hosted server](/guides/self-hosted-server/), runs need job execution
(`MULTIX_LOCAL_JOBS=true` or the Kubernetes executor). An account has at most 5
active and 50 stored runs. A run that has not moved on for 24 hours expires: the
next read, list or start ends it as `failed`, and no more steps start.
