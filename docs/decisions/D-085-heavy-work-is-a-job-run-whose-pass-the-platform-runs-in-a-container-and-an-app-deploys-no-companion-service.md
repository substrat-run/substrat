---
id: D-85
date: 2026-12-02
layer: plan
title: "Heavy work is a job run whose pass the platform runs in a container, and an app deploys no companion service"
status: accepted
aliases: []
amends: []
tracking: ["#3752"]
---

# D-85 — Heavy work is a job run whose pass the platform runs in a container, and an app deploys no companion service

> **Proposed 2026-12-02**, from [rfc/container-passes.md](../rfc/container-passes.md). The owner
> chose this direction on 2026-12-02 over the companion service #3752 sketched, and **ratified it on
> 2026-12-03**, with the three departures **As ratified** records at the end, which the build and the
> spike ([spikes/container-passes](../../spikes/container-passes/README.md)) settled. Built in #3752:
> the placement, the detached pass and its door, the supplied pass box, the curated runtimes and the
> release's pass bundle. The pass record is built in the scope, behind a switch that is off. Its way to
> the usage ledger is built to the lake behind the same switch: each close is a kernel-authored
> `job.pass-ended` event in the transaction that writes it, with the pass's egress per host; the claim
> that takes a vanished pass's run over, and an erasure that settles its run, close its record as `lost`
> at its last stamp in that transaction and announce it; a scope copy closes the records it carried
> unannounced, since they are the source's passes. The control plane's pass ledger reads the events
> back from the lake behind a setting that is off. **The price** is the owner's decision of 2026-12-08:
> Cloudflare's list price for what the instance provisions for the pass's duration, marked up as
> `priceOf` (`packages/contracts/src/markup.ts`) applies the markup schedule's rate, list price ×
> (1 + percent / 100): twice list price at the default 100 %, list price for a preview at 0 %. It is a
> per-pass reading of the usage the #3316 rollup already bills, never added to it. A preview bound to a version restores that script's pass
> application if the operator's cleanup reaped it (#4107), behind a setting that is off by default and set
> in TEST and production.
>
> **Owner decision 2026-12-08: the 202 ([#3475](https://github.com/substrat-run/substrat/issues/3475)).** An operation that waits may answer 202 with a status address, and only an operation declared to wait does; every other operation answers as it does today ([rfc/broker-and-tenant-isolation.md](../rfc/broker-and-tenant-isolation.md) §5.4). No record is added for it: the answer is the one this record already gives the run.

**Work an app's worker cannot do, such as an hour of ffmpeg, is a job run (#1577) whose pass the
platform runs in a container.** The run is the record: the row in the scope's `_substrat_job_runs`,
with its status, cursor, counters, attempts and last error, coalesced per `(module, job, instance)`
and leased per pass exactly as today. A container is a **placement** of a pass, beside the in-process
handler, and which one a job uses is a fact in its registration, as D-73 makes placement for a
connector. No second record of the work exists, and no service of the app's own receives it.

**An app declares the job and the platform deploys everything that runs it.** The model declares
what the job is: its payload and result schemas and the permission key that starts it, so it appears
in `model.json` and `PERMISSIONS.md`. The app's package declares where it runs, versioned with the
code as `outbound` is: the placement, a runtime, an instance size, a pass deadline and its egress.
The app writes the pass's body and nothing else: no worker in front of it, no HTTP surface, no
callback address, no shared secret, no address copied into an install's settings.

**An operation may start or join a run inside its own transaction**, checked against the job's
declared key, so the run exists exactly when the data that asked for it commits (K-62 holds: nothing
waits). **A run that ends, done or failed, puts one event in the scope's outbox in the same
transaction as its outcome**, naming the run, its job and instance, its status, counters, result and
last error, so the app learns the outcome as it learns any other.

**The pass runs in a container object the platform supplies inside the app's own script**, one
instance per pass, so the image the pass starts is the image of the version that started it and no
container ever holds two tenants' work. The drive claims and begins the pass as today and hands it to
that object, which starts the container, renews the pass's lease while it runs and writes the
outcome under the lease. A container that dies stops renewing, its lease expires, and the next drive
takes the run over and charges the attempt; a pass past its deadline is stopped and failed. A run
therefore always ends on its record, done or failed, with the reason written.

**The container holds no authority over its scope.** It reaches its run's payload, cursor, steps and
counters, the files the run names (through links the platform mints, `ctx.attachments`), and the
platform's model access, all through hostnames the platform intercepts. It holds no scope stub, no
credential and no token, and writes to the scope only through its outcome. Its network is the job's
declared egress through the platform's one exit (target §8): none by default, declared hosts, or the
public read of D-86. A container is never started with internet access of its own.

**The platform builds the image, from the release's source (D-66).** A pass runs on a runtime the
platform curates (Node, Node with ffmpeg, later others), and the app's bundled pass code travels in
the release and reaches the container at start (**As ratified**, 1). The runtime's digest is pinned by
the platform, in a reviewed diff. An image built by the tenant's own CI is not accepted. Building a Dockerfile the
app supplies is a later step, also in the platform's build.

**A pass is metered per tenant, and priced as the platform's cost with its markup.** Each pass has a
record in its scope (instance type, start, end, exit, egress bytes per host), opened under the lease
before the container starts, stamped at each renewal and closed when the pass ends; a takeover closes
a vanished pass's record at its last stamp before it opens its own. That record drives what the
tenant sees, quotas and limits. Each container is started with the labels the
cost rollup reads (`containerLabels`, #3316), so Cloudflare's own container usage is attributed to
the scope's tenant, which for a listed app is the installing tenant. The invoice is that cost under
the markup schedule the rollup is priced from.

**A run is driven from its scope's own due alarm (K-69).** Starting a run arms the alarm in the same
transaction, and the scope wakes to claim it. No pass over scopes drives a run started this way, and
none is added for it.

**A run belongs to the version of its definition it started in.** A job's declaration carries a
definition version and a run records it. A release that does not bump it lets a run carry on with the
new code at its next pass, and within a definition version the payload, cursor and result change
additively only (K-65). A release that bumps it keeps the previous definition's pass, entry and image,
until no run of that version is live, so old runs finish on their own version. A shape change without
a bump is refused at build.

**Track C's process is built on this record.** When an operation that waits becomes a process
(target §6), its steps, progress and outcome are a job run's, in `_substrat_job_runs` and
`_substrat_job_steps`. What a process adds (the person who started it, re-checked at every step; a
hold on the entity it addresses; the 200 or 202 its operation answers) is added to the run, never kept
in a second journal.

**The contract is not Cloudflare's.** A pass is a payload, a cursor, files, an egress policy and an
outcome, so a local `substrat dev`, a self-hosted pure host and the escrow exit run the same pass in
any container runtime.

## Why

**The companion service fails where the incident failed.** #3752's app ran its whole life with no
encoder deployed: every job stayed `requested` and nothing said so, because nothing on the platform
knew the work existed. A service called over HTTP keeps that property, however it is deployed: its
health is a second thing to watch. A job run cannot be forgotten. It ends `done` or `failed` on a
record in the scope, a dead pass is taken over by its lease, and a release whose image did not build
is not a release, because the image is built in it.

**The record already exists, and inventing a second is the expensive mistake.** #1577 built exactly
what heavy work needs (coalescing, a cursor, attempts, leases with takeover and a legible outcome)
and nothing yet drives it hard. A parallel "job" concept would split the platform's answer to "what
is running and why did it stop" in two. Making the container a placement keeps one answer and
follows the rule the platform already chose for connectors: the contract is fixed, where it runs is
registration.

**Everything else the issue asked for falls out of the platform owning the runner.** The app reaches
the work without a public address or a shared secret because the platform carries the call. The
egress policy is the platform's because the container has no network except through the exit. Cost
is attributable per tenant because the platform starts the container and labels it, one instance per
pass. A version that depends on work that is not deployed cannot exist, because the work ships in
the version.

**The image map decides where the container class lives.** Cloudflare uploads a Worker version with
its container images and allows at most 100 per script, so one platform-wide container script would
cap the fleet at 100 images and couple every app's release to the platform's. In the app's own
script the image is versioned with the code that starts it, which also keeps a gradual rollout from
pairing new code with an old image.

**A scope wakes for its own run because the target removes the pass.** Today a run is driven by
the scope sweeper, the scheduled pass K-69 replaces and whose phases are not to grow. Arming the
scope's alarm from the start, as a due schedule already does (#3540), costs a tenant at rest nothing
(D-79) and puts no new work in that pass.

**A cursor outlives the release that wrote it.** A run of an hour, or one waiting out a backoff, is
still running when the next release lands, and its committed cursor is in the shape the old code
wrote. Tying the run to its definition version, as Track C ties a process, means a release either
reads that shape (additive, no bump) or leaves the old pass in place until its runs are done (a
bump). Without the rule a breaking release would fail every run in flight, or worse, misread it.

**One journal, because the second would be the expensive mistake again.** A process and a job run
are both steps committed one at a time, with progress in the scope and a terminal outcome. Deciding
now, while Track C is unbuilt (#3475), that the process is a run with a person, a hold and an answer
added costs nothing, and keeps the platform's answer to "what is running and why did it stop" in one
place.

**Building from source keeps D-66 true for the bytes that matter most.** An image is the largest and
least reviewable part of a release. Accepting one built elsewhere would leave the release checks
blind to it, work only for projects on GitHub, and need a push credential to the platform's registry
that Cloudflare scopes to the whole account. A curated runtime plus one layer of bundled code covers
the case that started this (Node, ffmpeg and the app's own TypeScript), builds without a Docker
daemon, and lets the platform patch a runtime once for every app.

## As ratified

Ratified 2026-12-03 with three departures from the proposed text, each settled by the build:

1. **The pass's code travels with the release, not as an image layer.** `substrat push` bundles each
   container-placed job's entry for Node 24 into one module of the release, `substrat-passes.js`, and
   the platform's pass box serves it to the container over the door when the container starts
   (`GET /bundle`). No image is built per release: the curated runtimes are the only images, built
   once by the platform (`tools/pass-runtimes.mjs`) and pinned by digest
   (`packages/control-plane-api/src/pass-runtimes.ts`). It keeps what the layer was for (the bytes
   come from the release's source, built by the platform's push) and needs no build service, no
   registry push per release and no Docker daemon anywhere a release is made. The managed
   `cloudflare/debian-trixie` image (Node 24) runs `node24` with no image of the platform's at all.
2. **A pass's file access is its job's declared keys, held as `system:<module>`.** A job declares
   `permissions` beside its payload, each key its module's own, and provisioning seats them for the
   module's system principal as it seats a schedule's, under the same kill switch. A pass reads and
   writes its module's files with those keys, never as the person who started the run, so what a
   container may touch is in the permission diff, not in who clicked.
3. **The pass's end is announced by the scope that writes it.** The container's exit is not an
   outcome: `monitor()` resolved some twenty seconds after the process had exited in the spike. The
   pass commits or fails through the door, under its lease, and the scope writes `job.run-ended` in
   that transaction, carrying the run's `result`.

**Operator prerequisite.** The upload creates the pass box's container application with the control
plane's Cloudflare API token (`CF_API_TOKEN`), and lists the account's applications when the name is
taken. Both need **Account → Containers → Edit** on that token. `pnpm env:provision` mints the token
with it, and `node scripts/secrets.mjs status --env <env>` probes for it read-only. A token without
it fails the first push of a vertical declaring a container-placed job, and the error names the
permission (#3814).

