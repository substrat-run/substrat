# The kernel and an app's modules as a loaded facet: the spike

Evidence for [#3466](https://github.com/substrat-run/substrat/issues/3466), the first spike of Track B in
[broker-and-tenant-isolation.md](../../docs/rfc/broker-and-tenant-isolation.md) (§6.5, *"the kernel in a
loaded isolate"*). Only the findings are kept here. The experiment code is not: it ran from commit
`4121db2f8` on the branch `ao/substrat-258/scope-facet-kernel` (the commit before the one that added this
file, so it stays reachable from this PR's history without being merged as code). **What was run** below
says what it did.

**Only the local half has run.** No Cloudflare account was used. The deployed half (a dispatch namespace of
the spike's own on a test account, three runs, then the account's usage) is written and dry-run checked,
and waits for a test-account credential. Every answer that only the edge can give says **not shown**
below.

## The answers

| Question (#3466) | Verdict | Figure |
| --- | --- | --- |
| The JavaScript kernel plus an app's modules run as a facet, unchanged | **Holds** (local) | The adapter's `defineScopeDO(MODULES)` over demos/todo, driven by the platform's own `CloudflareScopeHost` through a namespace shim, provisions, invokes and keeps its rows. 10 of 12 checks passed in all six runs; the two others are the concurrency question below |
| Cold start, first call on a fresh (release, tenant, app) id | **Measured locally, not shown on the edge** | Provision (load + construct + migrate + seat): 215, 255, 392 ms; minified bundle 204, 187, 256 ms |
| Cold start of an existing scope under a new release id (a rollout, or an isolate the runtime dropped) | **Measured locally, not shown on the edge** | First operation: 208, 212, 724 ms; minified 213, 150, 196 ms. Rows kept (21 before, 21 after) in every run |
| Warm call | **Measured locally, not shown on the edge** | `todo/create-list` median 1 ms (0–18), `todo/my-lists` median 3 ms (2–8), 20 each, every run |
| Memory | **Not shown in the isolate; a local estimate only** | `process.memoryUsage()` reads all zeros inside the facet. workerd's resident memory grew 65.6, 54.5, 35.9 MB per newly loaded id (minified 37.2, 28.5, 27.8 MB). The control, ten more objects on an id already loaded, moved −13.1 to +5.5 MB per object, so the per-id figure is good to a few MB, no better |
| Two objects with one loader id share an isolate | **Holds locally (6 of 6 objects in one isolate, every run). Not shown on the edge** | D-70 saw two objects with one id reach two isolates in all six deployed runs. The edge is what decides this |
| Another tenant's scope never shares an isolate with the first | **Holds** (local) | A different id per tenant: a different isolate in every run. This is by construction of the id, so it holds wherever the id separates (D-70 showed it does, within one object, on the edge) |
| Cloudflare bills per loader id or per isolate | **Not shown by measurement. The documentation answers it** | The pricing page counts "each unique Dynamic Worker created in a day", identified by "its Worker ID and code". Isolates are not mentioned. Same id and code invoked many times is one. A bill on the test account, compared with each run's ids and isolates, is what would confirm it |
| Facet and parent run concurrently | **Not shown** | Locally the supervisor's own ping finished only when its facet's 300 ms spin did. So did the control, a ping to a *different* object, so local workerd runs everything on one thread and cannot answer. The docs say nothing either way |

Six runs of the sequence: three counted local runs, each of the unminified bundle and then the minified
one, about five minutes apart, on 2026-11-29 between 00:06 and 00:16 (Europe/Madrid). The laptop was shared
with other sessions: load average 9–14 on 10 cores for runs 1 and 2, and 22–28 during run 3. Run 3's
unminified figures (392 and 724 ms) are the outliers, and they are the loaded machine, not the facet.

### Where the cold start goes

A provision on an id **already loaded** (another scope of the same tenant) took 30–111 ms, against
187–392 ms on a fresh id. The difference, roughly **150–200 ms locally, is loading the isolate**:
evaluating a 2.5 MB bundle (1.3 MB minified) and constructing the class. The rest is the kernel's own work,
migrating the todo module and seating the owner. The first operation after a provision took 5–8 ms. So a
JavaScript kernel loads about ten times faster than D-70's Python graph release did on the edge (2.1–3.2 s),
but this is a local figure and the edge has not been measured.

### What was measured beside the questions

- **Rows survive an abort and new code.** `ctx.facets.abort` followed by a load under a new release id
  ran the new code over the same facet storage: 21 `todo_lists` rows before and after. D-70 showed the
  same for a store driver.
- **The env is what the supervisor passed.** The facet saw `SUBSTRAT_VERSION_ID` and nothing else.
- **No network.** `fetch()` in the facet throws workerd's *"not permitted to access the internet"*.
- **One object, one id: one isolate. A new release id: a new isolate.** Every run.
- **Upload size.** The script uploads 4.8 MB (1.1 MB gzipped): the 2.5 MB scope bundle as a Text module
  and a 2.4 MB supervisor. The supervisor is that large because it carries the whole adapter for
  `CloudflareScopeHost`. A real build would split the host from the scope class, which today sit in
  one package.

## What the documentation does not say

Read on 2026-11-29: [Durable Object Facets](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/),
[Dynamic Workers pricing](https://developers.cloudflare.com/dynamic-workers/pricing/),
[limits](https://developers.cloudflare.com/dynamic-workers/platform/limits/) and the
[2026-08-28 changelog](https://developers.cloudflare.com/changelog/post/2026-08-28-durable-objects-dynamic-workers-limit/).

| Topic | What the docs say | What they leave open |
| --- | --- | --- |
| Billing | Per unique (Worker ID, code) per day, 1 000 a month included, then $0.002 per Dynamic Worker per day. CPU billing covers startup time too | Facets are not mentioned on the pricing page. Facet storage presumably bills as Durable Object storage; not stated |
| One id, one isolate | "Use `get()` so the Worker stays warm"; an existing facet "is reused" | Whether one id may run in several isolates (D-70 saw it does, across objects), and whether objects of one id ever share one |
| Concurrency | A Durable Object may have at most **10 distinct Dynamic Workers with in-flight requests** (4 before 2026-08-28). "A Durable Object shares one I/O context across all concurrent requests" | Whether a facet and its supervisor run on one thread, and whether the supervisor answers while its facet computes |
| Alarms, WebSockets, hibernation in facets | Hibernation is named only in `get()`: the callback runs when the facet "has hibernated" | Alarms and WebSockets in facets are not documented at all (the no-network spike found facet alarms refused locally) |
| Limits | Concurrency only | Code size of a loaded worker, memory per isolate, CPU per call, facet storage size, cold start |
| Status | The facets page does not mark facets as beta | The beta status the RFC relies on is from Cloudflare's launch post, not the reference page |

The ten-in-flight limit matters to the shape. One supervisor holding one scope facet uses one. A supervisor
that also held a broker facet, or loaded a second release during a rollout, would use more. It stays well
under ten in the RFC's shape, but it is a hard limit the design has to count.

## What was run

Local workerd 1.20260730.1 through Miniflare 4.20260730.0 (the pin store-facets and scope-no-network
used), Node 24, macOS arm64.

- **The facet's code.** `defineScopeDO(MODULES, {}, { permissions })` from `@substrat-run/adapter-cloudflare`'s
  built `dist`, over demos/todo's `MODULES`, bundled by esbuild into one ES module. The only addition was
  a `probe()` method reporting a per-isolate tag (set at module scope), the env's keys, `process.memoryUsage()`,
  a `fetch()` attempt and the `todo_lists` row count, and a CPU spin with no I/O for the concurrency check.
- **The supervisor.** A SQLite Durable Object, one per scope, the script's only executed class. It loaded the
  bundle under the id `<release>:<tenant>:todo` (RFC §6.3) with `globalOutbound: null` and
  `env: { SUBSTRAT_VERSION_ID }`, then ran it as the facet `scope`. A new release aborted the facet first.
  It drove the facet with the platform's own `CloudflareScopeHost` (CP-less), whose `scope` namespace was
  a shim with `idFromName`, which refuses any scope but its own, and `get()`, which returns this facet. The host
  needed no other change: provisioning passed todo's `ROLES` and `ENTITY_GRANTS`, and invoking passed
  a verified email, as a hosted call does.
- **The sequence**, per run, with a fresh release id:
  1. provision a scope on a fresh id;
  2. `todo/join`, `todo/create-list`, then 20 timed writes and 20 timed reads;
  3. probe the facet twice;
  4. a first operation under a second release id, with its rows counted;
  5. five more scopes of the same tenant, each its own object on the same id, probed for their isolate;
  6. one scope of another tenant;
  7. the concurrency check, with its control;
  8. ten scopes of ten new tenants, then ten more scopes of a loaded tenant, with workerd's RSS read around each.

  Times are the supervisor's `Date.now()` around the awaited call (it advances across I/O), and the
  round-trip from outside.

The same commit holds the deployed half: the supervisor's `wrangler.jsonc` (`no_bundle`, the bundle as a Text
rule), a dispatcher, `probe.mjs` (12 objects on one id, so isolates would far outnumber ids if they spread, as
D-70 saw), and a runbook. It pins the account on every command, uses a namespace of its own,
`substrat-spike-scope-facet-kernel`, puts every route behind a random token, and ends by deleting the script,
the dispatcher and the namespace and listing namespaces to confirm. `wrangler deploy --dry-run` accepted it
(the Worker Loader binding and the Text module both listed). It was not uploaded.

## Not shown, and what showing it needs

All four need the deployed half on a **test** account: one with Workers for Platforms that is not the account
hosting production.

- Cold start, warm call and memory **on the edge**, and any `exceededMemory` / `exceededCpu` outcome.
- Whether objects with one (release, tenant, app) id **ever share an isolate on the edge**. D-70 saw none share,
  across six runs.
- Whether the **bill** counts ids, as the pricing page says, or isolates. The day's Dynamic Worker count
  can be compared with the runs' `loaderIdsThisRun` (3 per run) and `distinctIsolatesObserved`. Usage shows some
  hours after a run, so it is read the next day.
- Whether a **facet and its supervisor run concurrently** on the edge.

Outside this spike, and the subject of #3466's other questions: an alarm committed with an outbox row, alarms and
WebSocket hibernation through the supervisor, and a script isolate running only platform code.
