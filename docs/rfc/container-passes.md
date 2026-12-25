---
status: accepted
layer: plan
description: "Heavy work, such as an hour of ffmpeg, as a job run (#1577) whose pass the platform runs in a container it supplies, instead of the companion service #3752 sketched. One record in the scope, a pass started from an operation, a container per pass with no authority and no network of its own, images built by the platform from the release, metering per tenant priced as cost with markup. Proposes D-85 and D-86 (a public read egress class). Design only; five spikes come first."
---

# RFC: heavy work as a job run with its pass in a container

> **Target architecture — this RFC is a source of the target.** It proposes the rows marked D-85 in
> [target §2](../target-architecture.md#2-inside-an-app-scope-worker-store) and D-86 in
> [target §8](../target-architecture.md#8-egress-credentials-and-connectors). What this document says
> is built, or not built, was true on the day it merged; the current state is in
> [target-architecture.md](../target-architecture.md) and only there.

**Status: accepted.** The owner chose the direction on 2026-12-02 (a job run with a container
placement rather than a companion service, and the public read class for egress) and ratified D-85 and
D-86 on 2026-12-03. The build departs from this text in three places, which the records' **As
ratified** sections carry: the pass's code travels in the release (`substrat-passes.js`) and reaches
the container over the door, instead of as an image layer; a pass's file access is its job's declared
`permissions`, seated for `system:<module>`; and the public read is built for a container pass first.
The spikes of §8 ran as one, on the production account in an isolated namespace, and are written up in
[spikes/container-passes](../../spikes/container-passes/README.md). **Answers:** #3752. **Builds on:** #1577 (job runs),
D-73 (placement is a registration fact), D-66 (the platform builds every release), D-46 and target §8
(the one exit), K-62 (no outside call inside a transaction), K-69 (work starts from the owning
object's alarm), #3316 (cost per tenant).

## 1. Problem

A vertical sometimes needs work its worker cannot do. The case that raised it is an audio app: it
encodes episodes with ffmpeg, and it imports a podcast by reading the feed at an address the user
pastes and downloading the audio wherever that feed points. A worker has neither the runtime nor the
wall time for an encode, and `substrat.outbound` cannot declare "any host", which is right for the
worker.

The app solved both with a separate deploy: a Cloudflare Worker and Container, called over HTTP with
one-job HMAC tokens, deployed by hand on a personal account, its address and secret copied into every
install's settings. In production it was never deployed. Every import and every encode stayed
`requested`, the screen said "Reading the feed…" forever, and no gate could see it: not
`push --check --strict`, not the scenario suites, not the console's reconcile view. The platform did
not know the work existed.

#3752 asks for a declared companion service that `substrat push` deploys. This RFC keeps the ask's
goals (one push, no public address, no shared secret, a declared egress policy, per-tenant cost, a
version that cannot depend on something missing) and reaches them another way.

## 2. What already exists

| Part | Where | What it gives this design |
|---|---|---|
| Job runs (#1577) | `packages/kernel/src/job-run.ts`, `scheduler.md` §6 | The record: one `_substrat_job_runs` row in the scope with status, cursor, counters, attempts, last error; coalescing per `(module, job, instance)`; a pass per claim under a lease (#2034) that is taken over, and charged, when its holder dies; a `failed` end with the reason kept. No consumer drives it hard yet. |
| File links | `ctx.attachments.mintDownloadUrl`, `mintUploadUrl` | A scoped, expiring way to hand bytes to code that holds no scope. |
| The one exit | D-46, `apps/vertical-egress`, target §8 | Where every outbound request is judged and metered. |
| Container cost per tenant | `packages/contracts/src/container-labels.ts`, the #3316 rollup | Cloudflare's container usage read per label, attributed `container` to a tenant. |
| Supplied classes in an app's script | the supplied sweeper (#1902), `tools/platform-entry-emit.mts` | The platform already puts its own Durable Object class into an app's upload. |

Cloudflare facts this design rests on, read in its documentation on 2026-12-02:

- A Workers-for-Platforms user script may bind Containers, as a Durable Object class.
- With the `durable_object` scheduling policy, a container's images are a named map uploaded with the
  Worker version, at most 100 per script, each a digest-pinned reference in the account's own
  registry. Docker Hub, ECR and GAR are not accepted under that policy.
- `ctx.container.start({ enableInternet: false, labels })` starts a container with no route out and
  with up to ten labels, which `containersUsageAdaptiveGroups` groups by. `interceptAllOutboundHttp`
  and `interceptOutboundHttps` hand its HTTP(S) to a `WorkerEntrypoint`; nothing else leaves.
- A Durable Object alarm handler runs for at most 15 minutes. An RPC has no wall limit while the
  caller stays connected.
- Container usage is kept 31 days; the Workers and Durable Object datasets 90.
- Push credentials for the registry (`wrangler containers registries credentials --push`) are not
  scoped to a repository.

## 3. Direction (D-85)

### 3.1 One record, a new placement

The work is a job run. A container is where a pass of it runs, beside the in-process handler a job
registers today. Coalescing, the cursor, attempts, the lease, takeover and the terminal record are
#1577's, unchanged. What is new is how a pass leaves the drive and how its outcome comes back.

### 3.2 Declaring a job

What the job is belongs to the model, because a permission key starts it and an app reads its
result:

```ts
// spec/model.ts
jobs: {
  'import-feed': {
    payload: z.object({ showId: z.string(), url: z.string().url() }),
    result: z.object({ episodes: z.number().int() }),
    start: { permission: 'shows:import' },
  },
  encode: {
    payload: z.object({ episodeId: z.string(), sourceId: z.string() }),
    result: z.object({ audioId: z.string(), seconds: z.number() }),
    start: { permission: 'episodes:edit' },
  },
}
```

Where and how it runs belongs to the package, versioned with the code and shown at admit, as
`outbound` is:

```json
"substrat": {
  "jobs": {
    "import-feed": { "placement": "container", "entry": "jobs/import-feed.ts", "runtime": "node22", "instance": "lite",
                      "passDeadline": "PT30M", "egress": { "publicRead": { "maxBytes": 1073741824 } } },
    "encode":      { "placement": "container", "entry": "jobs/encode.ts", "runtime": "node22-ffmpeg", "instance": "standard-2",
                      "passDeadline": "PT2H", "egress": { "hosts": [] } }
  }
}
```

The names are illustrative. Admission refuses a job the model declares and the package does not
place, or the reverse, in the words `lint:model` would use.

### 3.3 Starting a run

An operation starts or joins a run in its own transaction:

```ts
assertAllowed(await ctx.check('episodes:edit', ref));
const run = await ctx.jobs.start('encode', { instance: episodeId, payload: { episodeId, sourceId } });
```

`ctx.jobs.start` checks the job's declared key, parses the payload with its schema, and writes or
joins the `_substrat_job_runs` row in the operation's transaction, as the attachment upload already
does for its text run, and arms the scope's due alarm for it in the same transaction, as `scheduleDue`
does for a schedule (#3540). The row and the alarm commit with the data that asked for them, or not
at all. No pass over scopes is needed to find the run: the scope wakes for it (K-69). Host code keeps
`host.startJobRun` for runs nobody's operation starts.

### 3.4 Driving a container pass

The drive is the scope's own (K-69): the scope's due alarm claims a due run and begins its pass under
the lease, exactly as `runDueJobRuns` does today. For a container placement it then **hands the pass
off** instead of invoking a handler:

1. It calls the container object the platform supplies in the app's script, named for the pass
   (`<scope>:<run>:<lease owner>`), with the run's id, the lease owner, the payload, the cursor and the
   version. The call returns once the container has started, well inside the alarm's 15 minutes.
2. The object starts the container with `enableInternet: false`, the cost labels (tenant, app, scope),
   the job's instance size and the version's image, and registers its intercepts (§3.5).
3. While the container runs, the object renews the pass's lease through the scope's job door every
   third of the lease. A step's memo and a counter go through the same door, conditional on the lease,
   as an in-process pass writes them.
4. When the process exits, the object writes the outcome under the lease: the cursor, `done` and the
   result on success; the error on failure, which charges the attempt and sets the backoff. Past the
   job's `passDeadline` it destroys the container and fails the pass.
5. A container or object that vanishes stops renewing. The lease expires, the run is due again, and
   the next drive takes it over and charges the attempt, which is #2034's rule unchanged. A container
   that outlives its lease learns at its next renewal and destroys itself; the pass name carries the
   lease owner, so a takeover never meets the old container.

A run therefore always ends on its record, and the attempts and backoff are the job's existing
`ExecutorRetryPolicy`.

### 3.5 Inside the container

The pass's code is a module exporting one handler, bundled by the platform's build:

```ts
export default containerPass<typeof model.jobs.encode>(async (pass) => {
  const source = await pass.files.open(pass.payload.sourceId);
  const audio = await pass.step('encode', () => encode(source));        // memoised per pass
  const out = await pass.files.put({ target: episodeRef, name: 'episode.mp3', body: audio });
  pass.count('seconds', audio.seconds);
  return { done: true, result: { audioId: out.id, seconds: audio.seconds } };
});
```

The pass context is #1577's `JobPassContext` carried over the platform's intercept, without
`scope()`. It reaches:

- **its run**: payload, cursor, `step`, `count`, the outcome;
- **its files**: `open` through a download link minted for an attachment the payload names, `put`
  through an upload link minted for the targets the job declares, both expiring with the pass;
- **models**: the platform's model access, on the tenant's model ledger, as `substrat dev` reaches it
  (#3420);
- **the network**: only what the job's egress admits (§6).

Each of these is a hostname the platform intercepts (`run.substrat.internal`, `files.substrat.internal`
and so on), so the container holds no token, no credential and no scope stub. It writes to its scope
only through its outcome. A pass that needs to change data does it in the operation that consumes the
run's end (§3.6). The container's code is the least trusted thing the platform runs, and it is given
the least.

### 3.6 Ending

When a run reaches `done` or `failed`, the transaction that writes the outcome also writes one event
to the scope's outbox, naming the run, its job and instance, the status, counters, result and last
error. It travels like any event (K-74), and the app consumes it with an ordinary consumer, which is
where it marks an episode published or shows the import's error. Nothing polls, and the screen that
said "Reading the feed…" forever reads a run that is `failed` with a reason.

### 3.7 Images

> **Amended at ratification (D-85, As ratified 1).** No image is built per release. The runtimes below
> are the only images, built once by the platform and pinned by digest; the pass's bundle travels in
> the release as `substrat-passes.js` and the container fetches it from the door when it starts. The
> rest of this section is the proposal as it was argued.

The platform curates the runtimes (first `node22` and `node22-ffmpeg`, later Python), each built from a
Dockerfile in this repository and pinned by digest. The release build (D-66) bundles each job's entry
the way it bundles the worker, and adds the bundle to the runtime as one OCI layer: a tar and a
manifest, pushed to the platform's registry over its HTTP API, with no Docker daemon. The digest is
recorded on the version and named in the upload's image map. An image is deleted when no retained
version names it. A runtime the platform patches reaches an app at its next release, or at a re-layer
the platform starts without the app's bytes changing.

The case that raised this is exactly that shape: Node 22, ffmpeg and the app's own TypeScript.

An app's own Dockerfile comes later, built by the platform's build too (§9, phase 5).

### 3.8 Where the container class lives

In the app's own script, supplied by the platform entry as the sweeper is (#1902). The image map is
part of a Worker version, so the image is versioned with the code that starts it, and a gradual
rollout cannot pair new code with an old image. One platform-wide container script would hold at most
100 images for the whole fleet and would tie every app's release to a platform deploy.

### 3.9 Metering and price

Two sources, each with its job:

- **The pass record.** The row is opened in the scope, under the lease, before the container starts:
  tenant, app, scope, run, job, lease owner, instance type and start. Each lease renewal stamps it,
  egress verdicts add their bytes per host, and the pass's end closes it with the end and the exit.
  A container object that vanishes leaves its row open. The drive that takes the run over closes it
  first, in the same transaction as the takeover, at the last renewal stamp and with the exit
  `lost`, so the vanished pass is counted up to the last moment it was known to run, and the new pass
  opens a row of its own. A closed row leaves the scope for the usage ledger (K-70), and outlives
  Cloudflare's 31 days. It drives
  what the tenant sees per job, the quotas and the limits. It knows memory and disk exactly (they are
  billed as provisioned for the time the container runs) and estimates CPU, which Cloudflare bills
  as active CPU only it can measure.
- **Cloudflare's container usage.** Each container is started with `containerLabels(tenant, app)` plus
  the scope, so the existing #3316 rollup attributes it `container` to the scope's tenant, the
  installing tenant for a listed app. That is the cost the tenant is invoiced on, under the markup
  schedule the rollup is priced from at read. It also bounds the pass record: a vanished container
  that ran past its last renewal stamp is billed by the rollup, whatever the record undercounts.

The container object's own Durable Object cost is small and per object id; until the directory
records pass object ids it stays `unmapped` like a sweeper's.

### 3.10 A local run and self-hosting

The contract has no Cloudflare in it: a payload, a cursor, steps, files, an egress policy and an
outcome. `substrat dev` runs a pass as a local process of the same bundle, or in Docker with the same
runtime image when Docker is present, with the pass door served over loopback and egress held by the
egress worker's own matcher, as local connectors already are (target §11). The pure SQLite host takes
a container runner as a host option, so a self-hosted install and the escrow exit run passes in any
container runtime.

### 3.11 A run belongs to the version of its definition it started in

A job's declaration carries a definition version, and a run records the one it started under, beside
its payload. That is Track C's rule for a process ([broker-and-tenant-isolation.md](broker-and-tenant-isolation.md)
§5.8), applied to every run, because a run's cursor outlives the release that wrote it:

- A release that does not bump the definition lets a running run carry on with the new code at its
  next pass. Within a definition version the payload, the cursor and the result change additively
  only (K-65), so the new pass reads what the old one committed.
- A release that bumps it keeps the previous definition's pass (its entry and, for a container, its
  image) until no run of that version is live. Old runs finish on the latest code of their own
  version; new runs start on the new one.
- A release that changes the payload, cursor or result shape without a bump is refused at build, as a
  re-emitted surface that differs is refused (D-76).

The run-end event carries the definition version, so a consumer that changed its reading of the
result knows which shape it holds.

### 3.12 Track C's process is a job run

Target §6 describes a write that waits as a **process**: steps committed one by one, progress saved
in the scope's SQLite. That is the record #1577 already keeps, and a second step journal in the same
scope would split "what is running and why did it stop" in two, the mistake §7 rejects for heavy
work. So Track C, when it is built, builds its process on `_substrat_job_runs` and
`_substrat_job_steps` rather than beside them. What a process adds to a run is its own, not a second
record:

- **a starting person.** A run started by `ctx.jobs.start` records who started it. A process step
  acts as that person, re-checked at every step (target §6); a run without one acts as
  `system:<module>`, as today.
- **a hold** on the entity the process addresses, until the run ends or the hold expires.
- **an answer**: the operation that started the run answers 200 when the run ends in time, and 202
  with the run's status address otherwise.

Coalescing, the cursor, attempts, the lease, takeover, the terminal record, the run-end event and the
definition version (§3.11) are shared. This RFC builds none of what a process adds; it only fixes
where Track C puts it.

## 4. Limits and admission

- **Concurrency per `(tenant, app)`.** A pass takes a slot before its container starts; with none
  free, it is deferred without an attempt, as a door's "not now" defers a pass today. Which object
  holds the count (the broker per `(tenant, app)` of K-74, or one of its own) is a question for the
  build.
- **Instance sizes** are Cloudflare's named types, capped per plan.
- **`passDeadline`** is declared per job, at most a platform maximum.
- **Admission** shows the job table at admit: placement, runtime, size, deadline and egress, beside
  the permission diff, so a listed app's admitter reads what its jobs may reach.

## 5. What this does not do

- **A long-lived service.** A model server, a browser pool, anything that holds connections open is
  out of scope. The container object could later run a pass that serves requests until its deadline,
  without a new record, but no case needs it yet.
- **Non-HTTP egress.** A container has none: only HTTP(S) can be intercepted, and nothing else leaves.
- **Fan-out and workflows.** #1577 is not a workflow engine, and this does not make it one.
- **GPUs.** Cloudflare Containers offer none today.

## 6. The public read (D-86)

The import reads an address only the user knows, so it needs egress no allowlist can name. D-86 adds a
**public read** to the version's egress declaration: `GET` or `HEAD` without a body, no credential the
platform holds or a header carries (the exit drops `authorization`, `proxy-authorization`, `cookie` and
`set-cookie`, no credential binding may name it, and a bound credential's value anywhere is refused; a
secret the app's own code puts in a URL is not recognised, and the record says so), a public host by
name only (no IP literal, internal name or platform host,
redirects judged hop by hop), a response cap the version declares under the platform's, a daily budget
of requests and bytes per `(tenant, app)`, and every verdict metered as `public-read` with host and
bytes, shown to the tenant.

It is one class for an app's worker and a container pass alike, judged in the one exit. A container's
requests reach the exit only through the platform's intercept, so for a container the rule holds
whole, without the Durable Object gap D-46 records for a worker.

## 7. Alternatives considered

| Alternative | Why not |
|---|---|
| A companion service, as #3752 sketches: a worker and container of the app's own, deployed by push and called over HTTP | Keeps the property that failed: the platform does not know the work exists, so a missing or broken service is silent. Adds a hand-written entry where target §2 generates it (D-76), a second egress path beside the one exit, and a Cloudflare-shaped contract a self-hosted install cannot run. |
| A new job concept, apart from #1577 | Two answers to "what is running and why did it stop". #1577 already has the lease, takeover and terminal record heavy work needs. |
| The broker's messages as the record of the work | A message is delivery, not state: it has no cursor, no coalescing and no run an operator can read. The run's end travels as a message (§3.6), which is the part delivery is for. |
| One platform-wide container script | At most 100 images per script for the fleet, and every app's release becomes a platform deploy. |
| The pass's code copied into a generic container at start | A per-start cost on every pass, and no immutable digest per release. A layer added at build costs nothing per start. |
| Images built by the tenant's CI (GitHub Actions) | Breaks D-66 for the least reviewable bytes in a release, works only for GitHub projects, and needs a registry push credential Cloudflare scopes to the whole account. CI stays the trigger: it runs `substrat push`. |
| The app's Dockerfile built by the platform from the start | The builder runs in a container with no Docker daemon; building there needs rootless BuildKit or Docker-in-Docker, unproven on Cloudflare (spike 5). The curated runtime covers the first case without it. |
| ffmpeg compiled to WebAssembly in a worker | A worker's memory and CPU limits do not fit an hour of audio. |
| Cloudflare Workflows for the orchestration | Duplicates the run record #1577 already keeps in the scope, and ties the contract to Cloudflare, which a self-hosted install and the escrow exit cannot run. |

## 8. Unknowns, and the spikes that settle them

All five need the TEST account; none can run against production.

1. **A supplied container class in a dispatch-namespace script, uploaded through the API**, with the
   `durable_object` scheduling policy and a named image map, started per pass. Cloudflare documents
   the binding for user scripts; nobody here has uploaded one without wrangler.
2. **A layer added and pushed from the build**: a tar on a pinned runtime, pushed to the registry over
   its HTTP API from the builder, and its digest named in the upload; and deleting an image no version
   names.
3. **Cold start** of `node22-ffmpeg` on `lite` and `standard-2`, which sets what a pass costs before it
   does anything.
4. **The container's intercept handing a request to the one exit** with the tenant attributed, and the
   public read's rules applied there.
5. **Rootless image builds in a Cloudflare container**, for the later Dockerfile step only.

## 9. Phases

1. **Records.** D-85 and D-86, this RFC and the target rows (this PR).
2. **Spikes 1–4** on TEST, each answered in `spikes/` with the commit that held the code (D-82).
3. **Kernel, both adapters.** `ctx.jobs.start` in an operation's transaction, arming the scope's own
   due alarm so the run is driven from it (K-69) and never from the scope sweeper's pass, the run's
   end event, the definition version on the run (§3.11), the
   container placement in a job's registration, the detached pass with lease renewal through the job
   door, and a contract suite every host passes. The pure host runs passes through a local runner.
4. **Hosted.** The supplied container object, the curated runtimes, the layer in the release build,
   the intercepts, D-86 in the exit, the pass record on the usage ledger, the labels in the rollup and
   a meter priced with markup, and the runs and their usage in the dashboard.
5. **Then.** The audio app moves its import and encode onto jobs and removes its hand-deployed encoder
   and its interim error screen; an app's own Dockerfile, built by the platform (spike 5).

## 10. Open questions

1. Which object counts concurrency per `(tenant, app)`: the K-74 broker, or one of its own? K-86 (proposed) caps a
   job's passes per scope instead, which needs neither; a count across a tenant's scopes of one app stays open.
2. The default daily public read budget per `(tenant, app)`, and whether a listed app's public read
   needs the admitter's explicit tick.
3. The platform maximum for `passDeadline`, and which instance sizes each plan allows.
4. How a release learns that a definition version still has live runs before it drops that
   version's pass (§3.11): a count each scope reports through the run-end event, or a check at
   promote against the scopes the version serves.
