---
status: built
layer: plan
description: Piggyback Cloudflare; stamp only what Cloudflare cannot know.
---

# RFC: observability — piggyback Cloudflare, stamp only what Cloudflare can't know

> **Target architecture — this document describes today's shape.** The target changes where logs
> and meters are kept ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)),
> what a trace follows ([target §11](../target-architecture.md#11-tracing-and-the-local-run)) and
> whether a Durable Object's egress can be refused
> ([target §7](../target-architecture.md#7-isolation-scopes-as-facets)). Whether each change is
> decided, and how much of it is built, is in [target-architecture.md](../target-architecture.md)
> and only there. A marker below stands at each place this document describes something the target
> replaces.

**Status:** **built** — metrics and logs surface in the console. **Extends:** [master-plan.md](../master-plan.md) §5.3 (Tier 3
telemetry) and the "Observability per tenant" buy/build row. **Depends on:**
[orchestration.md](./orchestration.md) (WfP dispatch namespace, D-34 platform-held
credential), [dashboard-ui.md](../briefs/dashboard-ui.md) §4.9 (the cross-app screen this doc gives
a data source), [builder-plane.md](./builder/plane.md) (script → ownerTenant mapping).

## 1. Problem

Three audiences want request-level operational data, and none of them have it in-product:

- **Staff** have no fleet view — "is the router healthy, which app is erroring, who's
  burning CPU" — short of logging into the Cloudflare dashboard.
- **Builders** who `substrat push` an app have *no* path to its logs or metrics at all:
  the platform holds the Cloudflare credential (D-34), the builder never does, and there is
  no proxied read surface.
- **Tenant admins** saw the dashboard's Analytics screen, which was demo constants marked
  "Preview" (dashboard-ui §4.9 left the metrics source explicitly undefined). It is now the
  Observability page — team-level, with an app filter — reading the tenant grain below (#1447).

Meanwhile the platform already pays for observability it doesn't surface: every worker has
`observability: { enabled: true }`, and Cloudflare records per-script invocation analytics
regardless.

## 2. What Cloudflare already provides *(verified against docs, July 2026)*

Nothing is scoped to a dispatch namespace — a namespace is only a container for scripts.
Every resource below is **account-level**; per-script attachment happens in the upload
metadata the WfP uploader already builds (`packages/control-plane-api/src/wfp.ts`).

**GraphQL Analytics API** — `workersInvocationsAdaptive`: requests, errors, subrequests,
CPU-time percentiles (P50/P99) per `scriptName` + `status`, with a `dispatchNamespaceName`
dimension for user workers. Query windows up to one month, for dates up to three months
back. This is what powers Cloudflare's own Workers "Metrics" tab. Zero instrumentation.

**Workers Observability / Telemetry Query API** —
`POST /accounts/:id/workers/observability/telemetry/query` (+ `keys`, `values`, and
`live-tail` endpoints): invocation events, `console.log` output, uncaught exceptions, and
(early-beta) auto-instrumented traces. Filters on any structured field
(`$workers.scriptName`, `$metadata.*`, fields of JSON-shaped log lines), aggregations up to
P999. This is what powers Cloudflare's Observability tab. Retention 7 days (paid); billed
per event past the included quota. Enabled namespace-wide via the dispatch worker or per
user worker at upload.

One account may hold more than one environment, so the control plane's reads by script name
(`/observability/logs`, `/observability/metrics-series`, `/platform/do-namespaces`) answer for this
environment's own services: a script in one of its dispatch namespaces, or a platform worker of its
kind. Any other name is refused (`environment-services.ts`). A log line is judged as a metrics row is.
A line that names a dispatch namespace is this environment's when the namespace is. A line that names
none is this environment's only when its service is one of the platform's own workers here, which run in
no namespace. Any other line is left out, and the answer says so: it is marked incomplete, and it
carries the number of lines that named no namespace.

The staff counts over every app's lines (`/observability/peer-calls`, `/observability/log-counts`) hold to
the same rule in the query itself, so a page of groups is this environment's alone. What the control plane
writes (`deploy-build`, `up-call`) is read from this environment's control plane. The lines that name no
namespace and are no platform worker's are counted apart as `unplaced`: with any, a peer-call window is not
`clear`, and the app counts of that kind of line are not `complete`. What is taken from a count is read
before it and the whole last, so a line that arrives during the read can only add to `unplaced`. Both
reads also hold their rows to the number of lines this environment's namespaces and platform workers are
counted to have written. A log count that holds fewer, as with a line that names our namespace and no
service, is not `complete`, and a peer-call window that holds fewer is not `clear`.

**Workers Analytics Engine** — custom datapoints (1 index + 20 blobs + 20 doubles),
3-month retention, SQL-over-HTTP read API, adaptive sampling *per index value*. The
documented WfP pattern for per-user aggregates: "write/query events by script tag to get
aggregates over a user's usage."

**Logpush → R2** and **Tail Workers** — the firehose options. Both scale by total traffic,
not tenant count (one job / one consumer for all producers). Deferred; see §6.

## 3. The grain decision: script first, tenant only when forced

> **Post-#286 caveat.** "A script is an app" is no longer one-to-one. An app now
> owns *two* script schemes: per-version **archive** scripts (`<slug>-<ulid>`) that admit
> and probe a push but never serve, and one **stable serving** script (`<slug>`) that
> carries all production traffic and holds the scopes' DOs (routing dispatches on
> `scope.servingRef`). Invocation metrics therefore land under the bare `<slug>`, not the
> per-version ref — so the builder owner-narrowing must map the serving ref too, or the
> per-version view reads empty. See `apps/dashboard/src/authority.ts` `ownedServiceRefs`.

A script is a **app**, and one app's worker serves every tenant that installed
it. That makes script-grain data safe for exactly two audiences and dangerous for a third:

- **Staff**: script grain is the fleet view. Free via GraphQL.
- **Builders**: script grain *is* their product's health, and the registry's
  `ownerTenant` is the access-control mapping. Free via GraphQL + telemetry query.
- **Tenant admins**: showing an installer script-level numbers for a shared app
  **leaks other tenants' traffic volume**. Tenant-facing means tenant-keyed data, always.
  (A private pushed app with one installer is script ≈ tenant, but that's a
  coincidence, not a design.)

Tenant grain was deferred until one of three triggers fired: (1) a real tenant-facing
analytics page, (2) usage-based billing or quotas (the §9 meter), (3) a per-tenant support
filter. **Trigger (1) fired**, from the plainest possible direction: a team opened the
Observability tab of an app they had installed and found a sentence explaining that the
logs belonged to the app's builder. That is true at script grain and is not an answer
to "how is my app doing", which is a question about the installation rather than the code.

So the tenant grain is now **built**, and it is a genuinely separate path rather than a
filter over the reads above — see §4.5. It is also what the dashboard's Observability page
reads, in both its modes: one line per installed app across the team, or one app's traffic,
logs, events and schedules. An app's publisher gets the same tenant grain there, and
the page links up to the App for the fleet answer, so the two questions each have one
home. What a tenant admin wants from an "analytics" screen is still **business activity**
(jobs created, invoices sent), which is published module events / Tier 2 (master-plan §5.3) and
remains out of scope here; this is the ops half.

## 4. Design

**4.1 Piggyback all reads; the platform token never leaves the platform.** The control
plane (which holds the Cloudflare API token, D-34) grows thin read routes that proxy the
GraphQL Analytics API and the Telemetry Query API. The routes sit on a **provider-neutral
seam** (`ObservabilityReader` in `control-plane-api/src/observability.ts` — neutral
vocabulary: *service*, *namespace*, never *script*), with the Cloudflare reader as one
injected implementation (`cf-observability.ts`) — the `DeployVerticalFn`/`wfp.ts` pattern,
honouring master-plan §5.7: Cloudflare is the deployment target, not a dependency. An
APM/OTel backend slots in behind the identical routes later without touching any consumer. The console renders the staff fleet
view over them unfiltered; the dashboard renders the builder view with the query narrowed
**server-side** to scripts whose registry `ownerTenant` is the caller's tenant. The
narrowing lives in the proxy, same posture as `TenantNarrowedControlPlane` — never in the
client, never in the token.

The log read narrows to a **set** of services, not one: a builder's unit of interest is a
app, which serves from several deployed units at once (the stable serving script plus
per-version archives), so the dashboard's "all versions" asks for them together and the
seam answers one stream merged newest-first, capped at `limit` overall. Unowned refs are
dropped by the narrowing before the plane is asked, so a mixed set is a request, never a
claim — asking for someone else's service alongside your own simply omits it.

**4.2 Stamp the tenant dimension at the router — write now, read later.** The one fact
Cloudflare structurally cannot record is which *tenant* a request belonged to. The router
computes it on every request at hostname-resolve time, so the router writes one Analytics Engine
datapoint per dispatched request:

- **index**: `tenantId` (AE samples fairly per index value; dashboard queries are always
  tenant-scoped, so this is the pruning key)
- **blobs**: app slug, scope, surface, status class, ray id
- **doubles**: duration ms, status code, response bytes, response size code

The last two are #3709's, and say how many bytes of body the router handed back, when it
could tell without reading the body. It reads the response's own description of itself: a
`HEAD`, a 204, a 304 or a null body is 0; a 206 is the span its `Content-Range` names; anything
else is its `Content-Length`. A response with no length the router can read is **unknown**, and
so is a WebSocket upgrade (its bytes go over the socket) and a dispatch that threw. The router
does not count a stream by passing it through a counter: that costs CPU on every byte of every
response, and was left out on purpose. The code is `RESPONSE_SIZE` in contracts: `known`,
`unknown`, and `unrecorded`, which is 0 because Analytics Engine reads a double nobody wrote as
0 — so every datapoint from before the change reads as `unrecorded`, and none of the history is
counted as a known size of 0. The figure is the body as the app answered it, before
Cloudflare's edge may compress it for the client.

Unknown is not rare. workerd does not put a length it computed on a response's headers, across
a service binding or anywhere else: an app's `new Response(json)` reaches the router with
no `Content-Length`, and even a `FixedLengthStream` body shows none. What arrives with one is
what set it explicitly, which is what an app serving files does — an object from R2 with its
size written out, and every range answer, whose `Content-Range` always names its span. So the
measured bytes cover media well and JSON APIs poorly, and the read says how much of the traffic
it covers rather than guessing at the rest. The router's own refusals (its 404, 429, 502) write
their length out, so they are known.

One shared dataset — *not* per-namespace or per-tenant datasets, which buy no isolation
(reads go through the account-level SQL API regardless) and multiply query fan-out.
Isolation is the read proxy's `WHERE index1 = ?`, per 4.1. The write shipped first (a few
lines, negligible cost) so that when a §3 trigger fired there would be months of history —
which is exactly how it played out: the read path (§4.5) was built against a dataset that
had been filling for months, and answered its first query about the past rather than
starting a clock.

**4.3 Structured-log convention.** The router logs one JSON line per request carrying
`tenantId`, app, scope, and ray id. The telemetry query API filters on structured
fields, so this is what makes a future tenant-scoped *log* view possible (proxy injects
`tenantId = <session tenant>`; lines without the field are never shown to tenants). This
refines — does not replace — the master-plan convention "tenant/scope IDs on every trace
and error": the convention stands, the default backend is Cloudflare-native rather than an
external APM.

**4.4 Enable observability on pushed scripts.** The WfP uploader sets
`observability: { enabled: true }` in upload metadata so builder logs exist to query.
Namespace-wide enablement via the router covers the rest.

**4.5 The tenant read path (view 4), as built.** Two backends, because the tenant
dimension lives in neither of the ones views 1–2 read.

*Metrics* are one SQL read of the §4.2 dataset — **named per environment, defaulted
nowhere**. Production's router writes `substrat_router` and TEST's writes
`substrat_router_test`, so a dataset name baked into the reader is a TEST control plane
charting production's traffic as a tenant's own, with a successful query and no error to
notice (the same silent inheritance as #962's dispatch namespace). It is a checked-in
`vars` entry on the control plane, `ROUTER_ANALYTICS_DATASET`; unset ⇒ the reader carries
no `tenantMetrics` and the route 501s. The read is `WHERE index1 = <tenant>`, optionally
narrowed by `blob2` (scope) and `blob1` (app), grouped by scope and surface. Beside the
counts it sums the known response bytes and counts the requests whose size was known and
unknown (`responseBytes`, `sizedRequests`, `unsizedRequests`, #3709), each read only where the
size code says so; what `requests` holds beyond the two was routed before sizes were measured.
The dashboard shows the bytes in the app's surface table as **Served**, and beneath them the
coverage it derives from the same three counts: the known-size share of the requests the router
measured ("30 of 40 sized (75%)"), and, on a line of its own, the requests routed before sizes
were measured ("12 before sizing"). Those are history the router never judged, so they are left
out of the share rather than read as unknown, and no datapoint is reinterpreted. Counts
are **`sum(_sample_interval)`, never `count()`** — Analytics Engine head-samples under
load and reports each surviving row's weight, so `count()` undercounts a busy tenant by
the sampling factor, silently and in the flattering direction. Quantiles are
`quantileWeighted(q)(value, _sample_interval)` for the same reason.

The bucketed twin, `tenantMetricsSeries` (#1447), is the same SQL read with a time axis
— `toStartOfInterval(timestamp, …)` at the widths the script-grain series uses — grouped
by scope alone, so a team-level chart draws one line per app, and carrying the same two
weighted quantiles per bucket, because the chart plots latency and a whole-window
quantile cannot be unrolled into a timeline. It takes a **list** of scopes so "all my
apps" is one read — capped at `TENANT_SERIES_SCOPE_CAP` per ask, past which the dashboard
batches and merges — rides the same dataset switch (no dataset ⇒ absent ⇒ the route
501s), and refuses a page that reaches its row limit rather than returning a prefix: the
query orders ascending, so a truncated answer is missing its newest buckets, which a
zero-filling chart would draw as an outage. It is deliberately NOT the GraphQL
series `serviceMetricsSeries` reads — that dataset is keyed on the script, and no filter
on it produces a per-tenant number.

*Logs* are the telemetry query API in **two phases**, and the reason is the finding below.

> **A trace does not cross the dispatch hop.** The obvious design is to join the router's
> tenant-stamped line to the app's own lines by `traceId`, needing no code in a
> app at all. It does not work, and it fails in the direction that looks like success:
> a router line's trace reaches `substrat-control-plane` (a service binding, so the trace
> propagates) and never the dispatched app, while every app event is a trace of
> exactly **one** event. Verified from both directions against production before any code
> was written. So each app stamps its own line — `invocationLog()` from
> `@substrat-run/vertical-host`, mounted first, enforced by `pnpm lint:invocation-log`.

**The stamp is a verified assertion, not a header.** The middleware writes the line from
`readRoutedNode`'s answer, given the same `ROUTER_SECRET` and the same `ALLOW_DEV_NODE`
opt-out the app's own `nodeFor` uses, and writes nothing when verification fails.
Reading `x-substrat-tenant` directly would have been the #966 hole again: K-26's boundary
is that an app's script has no public route, which is a *deployment* fact with
`workers.dev` on by default, so an unsigned header is a claim. It matters more here than
almost anywhere, because the read path below treats a stamped line as PROOF that an
invocation belonged to a tenant and admits that invocation's other lines — which carry no
tenant of their own — on the strength of it. A forged stamp is therefore chosen text on
somebody else's dashboard, not merely a wrong row. `lint:invocation-log` refuses a mount
that passes no `routerSecret`, since that one verifies nothing and so logs nothing —
failing closed, and indistinguishable from the forgotten mount the gate already caught.

Phase one filters on `tenantId` to find the stamped lines. Phase two fetches everything
sharing their `$metadata.requestId`, which is what attributes an app's *own* output —
an exception, a `console.log` inside a handler — to the tenant whose request produced it,
since those lines carry no tenant of their own. The walk is capped (40 invocations × 20
lines): under-reporting a very busy window is survivable, a page that times out is not.

**An `error` read selects its own invocations**, because a level filter cannot: stamped
lines are pure JSON, so Cloudflare leaves `$metadata.level` unset on them and a level
filter drops every one — an error would then only ever arrive as a sibling of whichever 40
invocations phase two happened to expand. "An error" also arrives in three shapes, and no
one filter spans them:

| Shape | How the stamped line reads | How it is found |
|---|---|---|
| A failed response | `status >= 500` | tenant-filtered query |
| A crash that escaped `onError` | `threw: true`, `status: null` | tenant-filtered query — no comparison on `status` can match it |
| A `console.error` during a request that answered 200 | `status: 200` — nothing marks it | error-level query, searched account-wide |

The first two are the tenant's by construction. The third cannot be: an error-level line
carries no tenant, so its invocation is admitted only once phase two produces a stamped
line naming *this* tenant (and scope, and app, when the caller narrowed by them).
No stamped line, or somebody else's, and the whole invocation is dropped — the
conservative direction is the only allowed one here, since a line shown to the wrong
tenant is exactly what the grain decision exists to prevent. The trusted invocations also
spend the 40-invocation budget first, so a noisy neighbour's error lines cannot crowd a
tenant's own failures off their page.

Two details that are easy to get wrong and fail silently:

- Workers Logs indexes a `JSON.stringify`ed `console.log` as queryable **top-level**
  fields. The filter key is `tenantId` — *not* `$metadata.tenantId`, *not* `source.tenantId`.
  A filter on a key that does not exist returns `success: true` with zero events, which is
  indistinguishable from a tenant with no traffic. Same class of trap as the `otel` dataset
  name in `observedEgress`.
- An app's **successful** request emitted no log event at all before §4.2's line: the
  host logs only on a platform fault and the scope host logs nothing. An app's entire
  log presence was its crashes. The stamped line is therefore not only the correlation key,
  it is what gives the view any rows.

The narrowing is the same posture as everywhere else: the tenant comes from the session, a
builder principal cannot name another tenant in the query, and there is no "all tenants"
spelling in the seam — so a fleet-wide read is not one forgotten parameter away.

**Rollout is not retroactive.** The stamped line exists only in versions pushed after it
shipped, so an app keeps showing metrics (which come from the router and have months of
history) and no logs until its app is re-pushed. The empty state says so rather than
implying silence.

**4.6 The per-request record (#1746).** The stamped line is also where a request's
*business* facts live, so a reader can facet requests by what they did rather than by path.
It carries them as additive top-level fields, which Workers Logs indexes like `tenantId`:

| Field | Filled by | `null` / empty means |
|---|---|---|
| `level` | derived: 5xx or an escaped throw is `error`; a 4xx, or a 200 carrying a problem code (an MCP tool error answers in-band), is `warn`; else `info` | never null |
| `operation` | `mountOperations` and the MCP mount, from the name they dispatch to | a custom route, not a mounted operation |
| `problemCode` | the same mounts, `errorCodeOf` on the throw, before the app's own mapping | the call succeeded, or failed with nothing the kernel vocabulary names |
| `principalKind` | `ScopeStub.subjectKind`, decided by the door that minted the stub: `principal`, `connection`, `system`, `capability`, `vertical` | the stub is the app's own and does not say |
| `eventCount`, `eventTypes`, `entities` | `InvokeOptions.onEmitted`: the rows the operation added to the outbox, read after its commit and **before** the consumer drain | not recorded. `0` and `[]` are a fact: the call emitted nothing |
| `logLines` | `InvokeOptions.onLogLines` (#2762): ctx.log lines under the request's id, including the inline consumer tail; not console.log. Reported on a failed or rolled-back call too, and summed across an MCP batch's tool calls. The Requests view's **Lines** column; the line only, not a cube dimension or a router blob | not recorded: a route that is not an operation, an async line, a scope host that predates it. `0` is a fact |
| `transitions` | `InvokeOptions.onEmitted`'s `transitions` (#2762): the lifecycle moves the operation made, each `{ entity, from, to }`, at most 8 entities, first state left to last state reached. Noted where the move is decided: `assertTransition` handed the operation's `ctx` calls `ctx.noteTransition`, and a module notes a create itself (`from: null`). Dropped with a rolled-back `ctx.atomic`, never reported for a rolled-back call. Names only: a note whose type or states are not shaped like names is dropped. The line and the request read only, not a cube dimension or a router blob; its `processStates` is (the `state` facet) | not recorded: nothing was noted (the call moved nothing, or its module does not hand `assertTransition` its context, which cannot be told apart), a route that is not an operation, an async line, a scope host that predates it. `[]` only when every noted entity came back to where it started |
| `versionId` | the platform's `SUBSTRAT_VERSION_ID` binding | a local run, or a script pushed before the binding existed |
| `outputFields` | `mountOperations`' field walk (#1331): `{ present, empty, absent }`, the operation's declared output field names split three ways: carried with a value, carried as `null`, or not carried at all | **omitted, not `null`**: the walk runs only on a request the router armed (below), and an unarmed line stays byte-for-byte what it was. Also omitted for a failed call, an empty list, or an operation declaring no output fields. Set by `mountOperations`' routes and by the MCP mount's tool calls alike |
| `outboundCalls`, `outboundCallsDropped` | the platform entry's wrapped `fetch` (#2192, below): each call the request made, as host, redacted path, method, status, outcome, `durationMs` and `atMs` | **omitted** when the request made no call the recorder saw; `outboundCallsDropped` only when calls past the cap of 16 were counted instead of named |

`outputFields` is the observed half of field coverage, whose declared half (#1321) rides the
deploy manifest. The walk costs O(declared fields), never O(response): it asks the result
about each declared name and never enumerates the result's keys. It reads the top level only,
takes the first entry of a list or paged read, and stops at 200 names, the declared half's own
cap. It runs on the operation's result before `respond`, so an app that owns its envelope
is observed too. It records names from the declaration only, never a value and never a
response key the declaration does not name, since a key can be data. It reads property
descriptors rather than values, so no ordinary getter and no Proxy `get` trap runs. A Proxy's
`getOwnPropertyDescriptor` trap still can, and a throw from it leaves the response
unobserved. The page (`entries`) and a list's first entry are read the same way, and a page
held behind a getter is left unobserved. `present` means an own enumerable property, not a
guarantee that it serialised: an own accessor counts as present without being called, even
though calling it could give `undefined` or throw. An inherited or non-enumerable property
counts as absent.

Names only is not the same as saying nothing. `outputFields` is derived from ONE response's
data. It sits on a line that also carries the tenant, the scope and the path, and a path can
name a record (`/customers/{id}`). So the line can disclose a fact about one identified
record: that its `phone` is null, or that it has no `terminated_at`. The line is read under
the same tenant filter as everything else on it, which keeps that fact inside the tenant
it came from. Any store built from it must still **aggregate per (operation, field)**, as
counts over a window, and never keep the per-request buckets. The question field coverage
asks is "is this field ever returned", and a count answers it without holding a fact about
any one record.

**Outbound calls (#2192).** A request that failed because of an upstream answer used to show
one `request` span, with the call that failed nowhere on it. The platform entry now records
every `fetch` the request makes, the way it records store calls (#2245): the request runs in
the entry's `AsyncLocalStorage`, and on the first request the entry puts a recorder in front
of `globalThis.fetch` (`vertical-host`'s `outbound-calls.ts`) that adds each call to whichever
request is current. Outside a request it hands the call straight on. Inside one it passes the
arguments on untouched, calls the runtime's `fetch` on `globalThis` (the only receiver workerd
accepts), and hands back the runtime's own response or rejection; a recorder fault is
swallowed, never the call's. The egress worker is not involved: it has no request id, and its
lines are outside the app's script family the tenant read is scoped to. A refusal by the egress
policy is recognised on the caller's side from `x-substrat-egress: refused` and recorded as
`refused`, so it no longer reads as the destination's own 403.

What a call records: host (with port), path, method, status (`null` on a rejection), outcome
(`ok`, `http-error`, `refused`, `timeout`, `aborted`, `failed`), the time to the response
headers, and its offset from the request's start (`atMs`, which places it on the slide-over's
axis without comparing two clocks). A `failed` call names its error's class (`TypeError`),
never its message, which can carry a URL. Never a header, a body, a query string, a fragment
or userinfo. The path is redacted segment by segment, and the rule is default-deny: a segment
is kept only when it is at most 40 characters and lowercase words (at most 4 parts, each at most
16 letters, joined by `-` or `_`), optionally with a short file extension (`me.json`), an integer of at most 10 digits, or a
version token (`v1`, `v2.1`). Everything else is written `[redacted]`: every UUID and ULID, any
segment that mixes letters and digits (`oauth2`, a capability-URL token like `ab1cd2e`), any
segment with an uppercase letter, so a mixed-case or digit-bearing owner or repository name
(`/repos/Acme/name2`) is redacted too, and any longer number. An id in a path is not needed
to diagnose a failed call; the host, method, status, outcome and the path's shape are.
**Limitations.** These are written as they are:

- the host, always, so a secret carried in a subdomain survives;
- a lowercase-letter word of up to 16 letters per part, whatever it means to the destination
  (`deadbeefcafebabe` reads as a word);
- such words with a short extension, whose up to 5 characters may hold digits (`token.ab123`);
- an integer of up to 10 digits.

Calls to the scope-store transport are already named in `storeCalls` and are not recorded
twice. Sixteen calls are named and the rest counted, so the
line grows by at most a few kilobytes; no new store, event or dataset is added.

Not covered: a `fetch` made inside a Durable Object (a consumer, a schedule, the drain — no
request is current there, the same place the egress worker does not reach); a `fetch` still
running when the line is written (`waitUntil` work); and a reference to `fetch` that a bundle
captured while its modules were evaluated, because the app's import is evaluated before
the entry's own code runs. A call is attributed to the request whose `AsyncLocalStorage`
context it runs in, the same property store calls have: a call that one request started and
another request's code continues (a promise shared across requests in module state) lands on
the line of the request it ran under. Bare `fetch(…)`, `globalThis.fetch(…)` and the kernel's
`globalFetch` are all covered. The opt-in response-body snippet for a non-2xx answer the issue
proposed is not built.

**Arming (#1923).** The walk is armed per request by the router, never by a binding: a
binding changes only on a push, so turning it off would mean re-pushing every app. The
router reads `FIELD_COVERAGE_SAMPLE_RATE` (a decimal in `(0, 1]`; absent, unparseable,
negative or above one is off). On a request inside the sample it mints a dispatch id (a
ULID), sends it as `x-substrat-field-coverage: <id>` beside its assertion, and writes the same
id as `fieldCoverageId` on its own request line, next to the tenant and app it resolved. The
draw happens once, so a retried dispatch is the same request, with the same id. The stamp
(`withInvocationLog`, or the `invocationLog` middleware) honours the header only when its
value is a ULID and the request's router assertion verifies, with the same secret and dev
opt-out as the line's tenant, and writes the id on the line beside `outputFields`. The router
strips every inbound `x-substrat-*` header, so a caller cannot send it through the router, and
a caller that reaches a script another way holds no secret. An unsampled request pays one
header read. A version skew in either direction reads as off. The walk only reads: an armed
response has the same status, headers and body as an unarmed one, and a walk that throws
leaves the response unobserved, never failed.

**Reading it (#1923).** The report is app-asserted, like `operation`. An app can
mislabel its own responses, and its code can log a line shaped like the platform's naming any
tenant. So the one sanctioned reading is `tallyFieldCoverage` (`control-plane-api`), and it
attributes a report by the ROUTER's line, never by the app's:

- one tenant, the caller's, and one app, with no every-tenant spelling;
- a report counts only when its `fieldCoverageId` matches a router request line, read from the
  router's own scripts only (`ROUTER_SCRIPT_NAMES`, by `$metadata.service`), that names this
  tenant and this app; each id counts once. Workers Logs name a line's writer by script name
  alone, with nothing that tells a dispatch-namespace script from a top-level worker, so the
  platform's script names (`PLATFORM_SCRIPT_NAMES`, in contracts) are reserved: an app slug
  that would deploy under one is refused at registration and at deploy, and the tally refuses
  an app whose own scripts would be named like the router's;
- app lines from the app's own script family only;
- reports refused whole when malformed, duplicated, past the declared half's 200-name cap, or
  (given the declaration) naming a field or operation it lacks;
- counts per (operation, field) with the number of responses behind them, never a path,
  scope, id or time.

The residual is narrow: an app can mislabel the report of a response it actually served for
that tenant. Every per-event read (tenant logs, service logs, request records) withholds
`outputFields` and `fieldCoverageId`, so the report is never readable beside one request.
The field-count view (the app page's Data → Schema, beside Field coverage) reads the existing
Workers Logs lines through the tenant-scoped tally, narrowed to the one installed app by the
`scopeId` on the router's own line and grouped by the sampling rate on that same line. It labels every count
**app-asserted** and shows the window and rate (or “rate unknown” for older router
lines). A zero is “not observed returned in the sample,” never proof of no use. An
Analytics Engine store for longer retention is follow-up work; it needs a platform-owned
dataset and a trusted attribution path before the view can read it.

**Recorded limits of field reads (#1331).** The Schema view now puts fields with zero
sampled returns under each operation and calls out operations where more than half of
their declared fields have zero sampled returns. These are candidates within each
sample-rate group, not evidence that a consumer never read a field; a list or page checks
only its first entry, so later entries can still return a zero-listed field. Four further asks
remain for a source that can support them:

- Declaration-age sorting needs a reliable first-declared date for each field. The
  current `model.json` and `outputSurface` carry names, not introduction dates;
  reconstructing one from retained version manifests would be incomplete for older
  versions. Add the sort when model/spec history can supply that date.
- Single-app coupling needs a tenant-wide, scope-attributed field aggregate. Today's
  tally deliberately reads one installed app, so it cannot tell whether exactly one
  app returns a field. Add the comparison when that aggregate exists.
- Field exemplars need a safe field-to-request read. The tally returns counts only,
  and request/log reads withhold `outputFields` and `fieldCoverageId`; linking to a
  generic operation log would not identify a response that returned the field.
  Add links when an exemplar contract preserves that relationship.
- Consumer read counts need an explicit consumer-side observation point. The current
  walk records fields returned by the app before serialization, which cannot
  tell whether a caller used them. Rename or extend the measure if consumer read
  telemetry is introduced.

The MCP door is walked with the same function and the same rules (#1923). A tool's walk is
derived from its operation's declared `output` when the tool list is derived, the switch is read
once per request, and the result is walked before it is serialised into the tool result. A batch
names its last tool on the line, so every tool call resets the report first: an earlier tool's
fields, or an HTTP call's, never ride a later tool's line. A failed call carries none, including
one whose serialisation threw after the walk.

`entities` and `eventTypes` are distinct values from at most `EMITTED_REPORT_CAP` events,
in emission order; `eventCount` is the uncapped count. Only the operation's own emits are
named. Its consumers' follow-on events share the invocation id on the spine but are their
work, a rolled-back sub-transaction's emits are gone with it, and a failed call or an
idempotent replay committed nothing, so none of them is reported. The
`emittedReportContractSuite` holds both adapters to exactly that, across the DO hop too.

The storage decision is deliberately *this line*, not a new store. Analytics Engine would
have meant a dataset binding on every pushed script and a blob budget that cannot hold a
list of entity refs, and the Tier-2 lake answers minutes late. Workers Logs is already
tenant-filterable on this line and aggregates server-side, so facet counts and a level
histogram can be computed over a whole window instead of from the 40 × 20 sample. The price
is its 7-day retention. Module code's own log lines inheriting the same fields is a
separate step (`ctx.log`).

**The read.** Three tenant-grain routes take one shared query — tenant (forced from the
principal, as on `/tenant-logs`), window, and facet filters (`level`, `operation`,
`principalKind`, `problemCode`, `surface`, `status`; repeated values are alternatives) — so
the histogram, the counts and the list beside them always describe one set of requests:

| Route | Answers |
|---|---|
| `/observability/tenant-request-volume` | per-level counts per bar; `buckets` is a count (default 90), and the width comes back in the answer |
| `/observability/tenant-request-facets` | the top values of each facet, each counted with every *other* filter applied, plus the total |
| `/observability/tenant-requests` | the stamped lines as request records, newest first |

Lines written before the fields existed have no `level` and are counted as `unrecorded`, so the
histogram's total still matches the traffic chart. A count the backend took from a sample comes
back with `estimated: true`. All three are optional on the seam and 501 when absent, never an
empty answer that reads as "no traffic".

**Free text (#2762).** The list also takes `search` (1–200 characters): a request matches when
its operation, path or request id contains the text, or — spelled `POST /orders` — when its
method is that method and its path contains the rest. A method word alone (`get`) is only ever
the plain substring. The two counting routes **refuse** `search` with a `400`
`validation_failed` whose `reason` is `search_not_counted` (`REQUEST_SEARCH_NOT_COUNTED`):
their counts come from the cubes below, which hold no request id and no path, so no count
could honour the text, and an ignored filter would read as counts of the matching requests.
With a search set, the histogram and the facet counts are unavailable by design, and a client
says so rather than drawing an empty chart.

**How the counts are taken (#1877).** The first version aggregated raw log events at view time —
one `calculations` query per read, filtered on fields inside our own JSON. On production, at
demo volume, the grouped time series timed out after 30 s (a gateway 504), and a Lines page took
5 s: every read scanned the whole account's logs, on every view and every click, against one
account-wide quota. So the reads are now computed from **cubes**, behind the unchanged routes:

- **Every read is scoped to the app's script family** (`$metadata.service`), resolved by the
  route from the directory: the app's stem, which covers its serving script (#286), every
  per-version script (`<stem>-<ulid>`) and a jurisdictional one (`<stem>-eu`). A family rather
  than today's script, because a scope moves between them — a preview onto each push's script,
  a legacy scope on a rebind, any scope on `adopt-serving` — and a read of today's script alone
  would draw silence before the move. That is the scan boundary, and a trust boundary: a line
  counts only if one of the app's own scripts wrote it.
- An `AggregateSource` (`aggregate-source.ts`) answers **counts for one script and one span,
  grouped by tenant and every facet, cut into a grain** (10 s, 1 min, 5 min or 1 h, following the
  window). The histogram, the facets and the patterns are computed from those cubes by
  `aggregateReads` (`aggregate-reads.ts`) — once, whatever the source — and the caller's
  tenant is applied before anything else, since a cube holds every tenant of its script.
- **Logs never change**, so a closed span's counts are final. `cachedSource` splits a query into
  blocks of twelve grains; a block that closed more than five minutes ago (Workers Logs ingests
  late) is counted once and kept — in `ObservabilityCacheDO`, one object per script, via
  `sqlCubeStore` — and only the open span is read live. Grouping by tenant is what makes that
  pay: the first viewer of a block counts it for every tenant on the script.
- A span whose answer is full (2,000 groups) is **split in two** and each half counted, rather
  than paged: the telemetry API does not promise a stable order between pages. Only a single
  grain that is still full is paged, and that cube is marked incomplete so it is never kept.
- The aggregate reads refuse a call with no script list — a cube is counted per family, and an
  empty answer would read as "no traffic".
- A telemetry timeout reaches the caller as a 504 saying so, and a throttle as a 503.
- The contract suite (`aggregate-reads.test.ts`) runs the same cases over the source answering
  directly and through the cache, so a new source cannot change what the numbers mean.

**From the router's datapoints (#1904).** Cold windows did prove too slow: a first view of three
days counted seven 12-hour blocks, each a scan whose cost grows with traffic, and answered 504.
So the request cube (not the patterns) has a second source, the router's Analytics Engine
dataset, behind the same seam:

- The platform entry (`withInvocationLog`) hands the request's `operation`, `problemCode` and
  `principalKind` back on `x-substrat-invocation-record` — only on a request the router vouched
  for. The router writes them as blobs 6–8, files its own `level` (blob 9, from the status and
  that problem code) and strips the header before the response leaves. The index stays the
  tenant the router resolved, so an app can at most mislabel its own operations.
- The source reads one tenant (`index1`), grouped by every facet and the grain, weighted by
  `_sample_interval`. Analytics Engine samples per index, so a quiet tenant's counts are exact
  and a busy one's are estimates, flagged `estimated`. A family is `stableDeploymentRefFor` of
  the app slug (blob 1), so no new field names it. A query that names no tenant is
  refused, and so is an answer that saturates the row limit rather than shown as a prefix.
- Only datapoints written after the router change carry blobs 6–9, so the control plane's
  `REQUESTS_FROM_ROUTER_SINCE` names the instant it was deployed. `cutOverSource` reads a
  window's part before it from the cached telemetry cube and the rest from Analytics Engine;
  unset, everything comes from Workers Logs as before.
- Log patterns stay on the telemetry cube (a request writes many `ctx.log` lines), and so does
  the Lines list: sampling cannot find one request.

**The `entity` facet (#2762).** A request's events can be about several entity types, and a cube
groups by one value per line. So the line carries `entityTypes`: the distinct types, sorted and
joined with `,` (`joinEntityTypes` in contracts), so one set of types is one cube value. The
same value rides the record header and becomes blob 10. The reads split it back, and a request
is counted under **each** of its types, so the facet's counts may add up to more than the total.
Ticking two types still counts a request that touched both once, since the filter is per row.
The list read matches a type as a whole member of the set, escaped, then re-checks each record.
Datapoints from before the router change have an empty blob 10, and lines from before a
app's re-push carry no `entityTypes`; both are counted, under no entity type. Adding the
dimension bumped `REQUEST_CUBE_SHAPE`, which moves the cached request blocks to new keys. A
block stored before the bump has no entity dimension, so it is recounted once, never served. A
new request dimension does the same: a field on the row, a group key in both sources, a bump.

What the facet does not see:

- The line's `entityTypes` is not capped, but the header and blob 10 are (128 characters, cut
  between types). Past the cap, the Analytics Engine facet and histogram drop the trailing types
  while the request list still matches them, so the two can disagree for such a request.
- Types come only from the first `EMITTED_REPORT_CAP` (20) events an operation emitted, so a
  request is not listed under a type whose events came after them.
- A type is the text of an entity ref before its first `:`, so a type that itself holds a `:` is
  cut to its prefix, and one holding a `,` is left out.
- Every dimension in the `GROUP BY` multiplies the cube's rows by the combinations that occur.
  The Analytics Engine read still refuses past its 50 000-row limit rather than truncate, and the
  telemetry read still splits a full span.

**The `path` facet (#2762).** A request that reached no operation (a 404 probe, a discovery
document, an app's own handler) has no `operation`, so no other facet can select it. The raw
path cannot be a cube dimension: it has no bound. So the line carries `route`: the method and the
pattern the answering route was registered under (`GET /api/lists/:id`), never what was called.
Its values are the app's route table times a fixed set of methods: `GET`, `HEAD`, `POST`, `PUT`,
`PATCH`, `DELETE`, `OPTIONS`, and `OTHER` for any method outside them, since the method is the one
part a caller chooses. vertical-host's `invocationLog` reads it off Hono's request instance
(`matchedRoutes`, `routeIndex`) after the chain has run, when the route index points at the
handler that responded. It does not use `hono/route`'s helper, whose module-local symbol a second
copy of Hono in a bundle would not share. An app called from another that also mounts the
middleware sets the route first, and the more specific route is kept. That index, not the
last match, is the reason a catch-all middleware registered after a handler does not displace the
handler's pattern. A request no route answered names the wildcard it fell through (`GET /*`).
Only that middleware sees the Hono context, so it writes the route onto the record even when the
platform's entry stamped the request, before the entry writes the line and the header. It assigns
rather than fills in, so a value a handler wrote into the record is replaced and the facet stays
bounded to the route table; the field is read-only to the type for the same reason. An upgrade
(101) carries no record header, since the router answers one as it came and could not strip it,
and the read refuses a `path` value that is not `<METHOD> <pattern>`. The value
is capped at 128 characters like every record field, rides the header as `route`, and becomes
blob 11. The facet is `path`, but the line's own `path` is the called path, so the list read
filters on `route`. A non-Hono worker and a vertical-host from before it write `null`. It bumped
`REQUEST_CUBE_SHAPE` to 3.

**The `state` facet (#2762).** The process state a request moved an entity to: the line's
`transitions` name each entity by id, which no cube may hold, so the line also carries
`processStates`, each move as `<entityType>:<state reached>` (`ticket:resolved`), distinct, sorted
and joined with `,` (`joinProcessStates` in contracts). It is a set read exactly like `entityTypes`:
the reads split it, a request counts under each move, and the list matches one move as a whole
member and re-checks it. Its values are bounded by the model, the declared entity types times their
declared lifecycle states, and a request reports at most 8 moves. The `from` state is left out: the
Result column shows the whole move from the line, and the facet answers "which requests moved
something to this state". Written on an async line too, where the moves themselves are not, since a
type and a state are declared names. It rides the header as `processStates`, capped at 128
characters between two moves, and becomes blob 12; the read refuses a value that is not one
`<type>:<state>`. A line or datapoint from before an app's re-push carries none and is counted
under no state. It bumped `REQUEST_CUBE_SHAPE` to 4. As with `entity`, the line's value is not
capped while the header and blob 12 are, so past 128 characters the Analytics Engine facet and
histogram drop the trailing moves while the request list still matches them; a single move longer
than 128 characters is left out of the line's value too, since no read could take it.

**The Lines counts (#2762).** The Lines mode has a level histogram and `operation`, `principalKind`
("Who") and `level` facets, from `/observability/tenant-log-volume` and `/observability/tenant-log-facets`.
They count the lines that carry their tenant: each request's own line (the request cube, one row
per request) and every `ctx.log` line (the pattern cube). Both carry all three fields, and their
levels together are `debug`, `info`, `warn`, `error` and `unrecorded`. An app's `console.log`
and the runtime's lines carry no tenant. The list reaches them through their request, but no
count can, so they are listed and never counted, and the page says so. A `template` narrows the
counts to that pattern's `ctx.log` lines. `search` and `invocationId` narrow the list to a
message or one request, which no cube holds, so the counts refuse them with `search_not_counted`.
The dashboard does not ask for counts under the `log` level, since only console lines are `log`.

The list, `/observability/tenant-logs`, takes `operation` and `principalKind` as repeated
alternatives. They go into its tenant-filtered queries: a request's line must match, and its
other lines come with it, and a `ctx.log` line matches on its own fields. An account-wide
`console.error` candidate is admitted only when its request's line matches them too. Its
`level` stays one value. A request line is listed at the level it is counted under, which is the
line's own `level` (written by `invocationLevelOf`). So a 409 is a warning, a 501 is an error (still
labelled "capability absent"), and an error read selects `status >= 500`. A line from before the
field is counted `unrecorded`, so it is listed with no level and no ticked level selects it. The pattern cube gained `principalKind` for this, which moved its
cached blocks to new keys (`PATTERN_CUBE_SHAPE` 2), so each is recounted once.

**4.6a Async work's lines (#1901).** A request's line is written around the worker's `fetch`,
which trusts a tenant only from the router's assertion. Work that never arrives as a request
used to write nothing: a consumer delivery, its retries and its dead-letter, and a schedule run
the sweeper's alarm drives. So a consumer that failed every attempt showed only as a
dead-letter count. The **scope host** writes these lines instead, since it runs the dispatch
for a scope it was asked about by tenant (`async-invocation-log.ts`):

- One line per unit of work, built by the request line's own builder (`invocationLine`), so
  the two share one grammar. The line adds `kind: 'consumer' | 'schedule'`. A request's line
  carries **no** `kind`, and a reader treats absent as `request`, so every older line keeps
  its meaning. `method`, `path` and `status` are `null`: no caller received anything.
- A consumer's line (a module consumer, an executor, or an imported event's handler) names the
  consumer as `operation` and carries `eventType`, `eventId`, `attempt` and an `outcome`:
  `delivered`, `retrying`, `dead-lettered`, `inert` or `routed`. `inert` is a copy's delivery
  (#2005): journaled terminal with no handler run, at `warn`, so it never reads as success. A
  throw is `error`. A dead-letter without one (an undecodable event, a version the consumer
  does not take, an event the producer withheld) is `warn`.
- A schedule's line names the schedule's operation and carries `dueAt` and `latenessMs`
  against the host's clock (both `null` on a first run), with `outcome` `ok` or `failed`.
  Not-due and switched-off schedules write nothing.
- **Ids, names and codes only.** No payload and no error text: a handler's message can quote
  the event it failed on. The kernel `errorCode` of a thrown error is kept as `problemCode`;
  the message stays on the delivery journal row the `eventId` names.
- **`ctx.log` lines join it.** A unit run in a call's tail logs under that call's id, so the
  call's drill-down shows its consumers. A unit run outside any call (a sweep's retry, an
  import, a seed) logs under an id minted for it, which its handler's `ctx.log` lines carry
  too. The spine's own `invocation_id` columns are untouched: an event emitted outside a call
  still records none (#1525).
- **Bounded.** A pass writes at most 100 unit lines (`ASYNC_LINES_PER_PASS`), then one
  `outcome: 'suppressed'` line counting what it withheld per `<kind>:<outcome>`
  (`suppressedBy`), at the worst level among them. A dead-letter storm is named in the line
  that stands in for it.
- **Both adapters** write the same line. The SQLite host takes an `invocationLineSink` (the
  console by default), so a scenario can assert it.
- **Reads.** The Requests view gains a `kind` facet. The telemetry cube groups by `kind`, so
  the histogram, facets and patterns count async work with no other change. The router's
  datapoints meter requests only, so past `REQUESTS_FROM_ROUTER_SINCE` the cube is the
  router's requests **plus** a telemetry cube of the async lines alone (`asyncRequests`,
  filtered on `kind`). `request` is a value no line spells, so the Requests list matches it
  in the query by what every request line carries and no async line does — a `method` — and
  narrows before its limit, so a window full of consumer lines still pages its requests.
- **Entities.** An async line counts what a run emitted (`eventCount`, the declared
  `eventTypes`) and never names the entities: an entity id is the app's data. Its
  `entities` is always `[]`.
- **Ships with the app, not the platform.** This is scope-host code, which an app
  bundles. An app writes these lines from the release of its adapter that has them, on
  its next push after upgrading — unlike the request line, which the platform's entry adds
  at upload (#1893).

**4.7 Module log lines and patterns (#1746, #1747).** Module code logs through `ctx.log`
(`module-log.ts`): one JSON line with `substrat: 'log'`, stamped by the host with the tenant,
scope, operation, invocation id and subject kind, and carrying the template it was written
from. The tenant-log read takes these lines **directly** — they carry their own tenant, so
there is nothing to correlate — with every filter in the query, and folds them into the same
page as the stamped lines by event id. A `template` filter answers one pattern's lines. A read
narrowed by app alone leaves them out: they carry no app to match.

`/observability/tenant-log-patterns` groups the same lines by template, from the pattern cube
(template, level and operation per grain, the same source and cache as the request counts),
giving each template's count, level split and a small histogram, and its share of every
matching line. Grouping is by equality on the recorded template, not text
mining, so a pattern is exactly the lines written from one template — two call sites that
share a template share a pattern. A line written with
`console.log` has no template and is in no pattern.

**4.8 Findings and evidence decisions (#1748).** The tenant-scoped findings store opens
Recurring findings from ops failures, Invariant findings from failed schedule runs, and
freshness Drift findings from stale sweep verdicts. It keeps the lifecycle, suppression rules,
the latest five codes, and a version-change likely cause. The dashboard inbox links a code to
that app's **filtered Requests** view, narrowed by operation when known. This is a recent-log
drill-down: the dashboard accepts a window of at most 72 hours, and Workers Logs retain seven
days. An old finding may therefore have no matching request in the view. A finding without an
app scope shows its code as text because the link cannot be tenant-narrowed to one app.

The remaining evidence work is **not-now**, with these triggers:

- **Baseline-based Drift detection.** The router's Analytics Engine datapoints live for about
  three months. The daily request rollup (#2501) now keeps request totals and status-class
  counts per tenant, app and scope, but no operation or problem-code history and no
  sub-day onset. Its retention is currently unset (no pruning); the rollup only runs where
  its dataset and reader are configured, and a newly enabled store cannot be assumed to
  contain a baseline. Revisit a daily 5xx-rate detector after complete, settled days have
  accumulated and its baseline, minimum volume, threshold, sampled-day policy and missing-day
  behavior are agreed. It must skip incomplete or saturated days rather than read their
  absence as zero. Detect on a closed-day write with bounded per-scope work, not a scan of raw
  logs on every inbox read.
- **Evidence series.** Ops-failure rows last 90 days and sweep-run rows 14 days, whereas a
  finding lasts 180 days. A recent occurrence chart could be aggregated from the retained
  rows, but it could not represent the full finding lifetime, and a baseline comparison has
  no chosen baseline yet. Revisit when a concrete view needs the series; choose its window and
  completeness label first. A full-life series would need bounded daily counters with an
  explicit retention and volume budget, not a claim that old raw rows still exist.
- **Sample request references.** Neither an ops-failure record nor a sweep-run record stores
  the invocation id of a tenant request. The recent Requests read has ids, but matching by
  time and code would guess which request caused an occurrence. Revisit when the evidence
  producer can write a tenant-bound invocation id and time, with a small sample cap and a
  drill-down window that says when the underlying logs have expired.
- **Deploy-onset cause.** The current cause means a resolved finding reappeared under a
  different version; it does not assert that a rollout caused it. The finding lacks a
  current-cycle onset timestamp, and deploy markers in the installed app's traffic read are
  publisher-only. Revisit an “onset after rollout” claim when both the cycle onset and a
  tenant-visible, authorized deployment marker are available. Compare their times only then;
  version inequality alone is not timing evidence.

Declared-vs-observed checks remain read-time dashboard derivations. Turning one into an
Invariant finding needs a recorded evaluation at a defined cadence, so the detector has a
writer and an occurrence to attach to; a page view is not that occurrence.

**4.9 Traces are a per-app setting, and the egress report says when nothing was watched (#3358).**

Workers traces are switched on per **script**, at upload (`observability.traces.head_sampling_rate`),
so the dial follows the unit Cloudflare samples: an **app**, never a tenant. One serving script
serves every tenant that installed the app (K-33), so a per-tenant rate is only expressible for a
private app with one tenant, and is not offered.

- **The setting.** Two rates on the registry row, `traceSampling` (the serving script) and
  `previewTraceSampling` (each version's archive script, where its previews and forks run), set by
  the app's owner (`POST /verticals/:slug/trace-sampling`, the dashboard's Settings → Tracing) and
  audited as `setVerticalTraceSampling`. A push never touches them.
- **The default is a floor.** The control plane's `VERTICAL_TRACE_SAMPLING` (serving) and
  `VERTICAL_PREVIEW_TRACE_SAMPLING` (previews; unset follows serving) are the environment's
  defaults, and an upload declares the **higher** of the app's rate and the default
  (`effectiveTraceSampling`). TEST sets `1`, so every TEST script traces everything whatever an app
  asks for (owner decision 2026-11-24). Production sets neither, so a production script traces
  only when its owner asked. A rate of 0 uploads no `traces` block at all.
- **When it applies.** The rate is read by the upload, in `deployVerticalScript`: the serving
  script at its next promote, a preview script at the push that creates it. Nothing re-uploads a
  script when the setting changes.
- **Logs are not this dial.** Workers Logs stay at 100% (owner decision 2026-11-24): head sampling
  drops whole requests, and the request a customer is looking for is the one that must be there.

**The egress report (D-61) needs the spans, and says when it has none.** `observedEgress` reads
`fetch` spans only, so an untraced script answers with no rows, which used to render as "reached
nothing undeclared". The reader now asks one more question of each script whose fetch read came
back empty: did it record **any** span in the window (`anySpan`, one event in the `otel` dataset
with a span name)? A script with none is listed in `unobserved`, its `byService` row carries
`spansRecorded: false` and no `unused` hosts, and the console says "not observed" instead of
showing a clean cell. Both narrowings in that probe err toward *not observed*: a wrong dataset
name answers empty, which reads as "no spans", never as clean. The report also asks about the
**serving script** first, which it did not before: since #286 that is what production serves, so a
production call was never compared with the declaration at all.

**4.10 Log and trace volume, measured per app and installation (#3358).** Cloudflare bills
observability for the account (from 2026-12-01: per GB ingested, the uncompressed event with the
attributes it adds, plus storage), so the volume is measured here before anyone can be charged
for it. With `OBSERVABILITY_VOLUME_ROLLUP=on` (and `CLOUDFLARE_COST_ROLLUP=on`) the daily cost
rollup (#3316) also reads each closed day the telemetry still holds whole (7 days,
`OBSERVABILITY_RETENTION_DAYS`):

- **Logs**: one `calculations` read of `cloudflare-workers`, grouped by script, `tenantId` and
  `scopeId`, answering a count and `sum($metadata.eventSize)` — "size of the stored telemetry event
  in bytes", so volume is **measured in bytes**, not estimated from counts. Both figures are
  weighted by the sample interval, as the API weights them; Workers Logs run at 100%.
- **Spans**: the same read of `otel`, grouped by script alone.
- **Attribution**: the stamped request line names its tenant and scope (§4.3), so an app's
  line is that installation's (`line`) when it names a scope the directory holds and that scope's
  own tenant. Both are fields of the line, so neither is believed alone, and an app's own line
  cannot charge a tenant by naming it. Every other line, and every span, is the script's (`script`:
  the app's owner on the day), as CPU is; the platform's own scripts stay `platform`.
- **A day is whole or absent.** A full answer (2,000 groups) or a timed-out one is split by time
  and the halves added. A one-hour span still full leaves that day without observability
  (absent, never zero). A failure throws, so the day is read again, and once the day leaves the
  7 days it is read without observability and its other rows land.
- **Not billed yet.** The four dimensions map to no billed dimension (`COST_DIMENSION_BILLED`):
  who pays for a listed app's lines, its publisher or the installing tenant, is a pricing
  decision still open. Each row carries both the installing tenant and the app, so either
  answer can be priced from the rows already kept.

If volume ever needs reducing, trim what our own code writes; never head-sample logs.

**4.11 Following one trace (#3628).** Since #3368 every line the platform writes for a request
carries the W3C trace id it ran under: the router's request line, each app's invocation line
(a peer call's callee writes the caller's trace), and each broker point. The join the finding
above ruled out — through Cloudflare's own trace — is not what this reads: each side stamps the
id itself, so the join is an equality on a field both lines hold. `GET /observability/trace`
(`trace-view.ts` in `@substrat-run/control-plane-api`) answers one trace's hops in one tenant, in
order, with each hop's app, scope, outcome and duration and no payload, from three sources:

- **Workers Logs**: the apps' invocation lines with the tenant and the trace ANDed on, from the
  tenant's own scripts only (§4.5's trust boundary, #1877), and the router's request lines from the
  router's scripts only. A line names its outbound and store calls; those are hops too.
- **The lake** (`kernel.events`): the events of the invocations those lines name, and then the
  events those caused, through the gateway (`queryLakeTraceEvents`: the tenant the first conjunct
  of every query, a row of another tenant fails the read whole), envelope only. The second half
  follows the lake's own link, `caused_by` (#1237): a consumer's emission, in its own scope or
  another of the tenant's apps, names the event that set it off, so a round reads the events whose
  cause is one the last round found, up to three rounds, inside the same window and one budget of
  500 events. That reaches a hop no log line names: a consumer whose line carried no trace, or has
  not arrived. A chain the rounds or the budget cut says `incomplete`, never that it ended. Such an
  event names its cause (`causedBy`, with the event's own `eventId`), and the dashboard puts it
  under the event it names. Its app is the tenant's own scope's, never a name the row supplies.
  Read only when asked (`events=lake`), which the dashboard asks for a member holding
  `dashboard:read-event-lake`, never for a builder's credential; recorded in the access log
  (K-24) before it answers, with how many events the causes reached.
- **The broker's points** (#3474): from the Analytics Engine dataset named by the control plane's
  `BROKER_ANALYTICS_DATASET`, with the tenant (the index), the trace (blob 7) and the tenant's own
  apps (blob 1) ANDed on. The same setting is what the uploader binds on every pushed script as
  `SUBSTRAT_BROKER_TELEMETRY`, so the dataset written and the dataset read cannot differ. The app
  is held to the tenant's because a script's own code can reach the binding (#862): a point names
  its tenant on that script's word, which is the line §4.5 draws for log lines. A point naming
  one of the tenant's apps from another script still lands, and only with the trace id.

  Named in both environments (target architecture §11): `substrat_broker` at the top level of
  `apps/control-plane/wrangler.jsonc` for production and `substrat_broker_test` under `env.test`,
  beside the router's `substrat_router` / `substrat_router_test`, so test points stay out of
  production's. It takes effect at the control plane's next deploy; until then the broker writes no
  points and the source reads `not-configured`. **To name it in another environment**: add
  `"BROKER_ANALYTICS_DATASET"` to that environment's vars, then deploy the control plane.
  `pnpm lint:broker-dataset` (in CI) holds the edit first: each environment's name is a dataset identifier, no other writer's dataset (the
  control plane's router, connector-call and scope-work settings, any app's
  `analytics_engine_datasets` binding, in any environment) and not another environment's. The
  control plane applies the same rule when it reads the var (`brokerDatasetReadiness`): a refused
  name is bound nowhere and read nowhere, and the trace's broker source says `not-configured` with
  the reason. Nothing is created by hand: Analytics Engine makes
  the dataset at the first point written. A script gets the binding at its next upload or serve,
  so traces from before an app's next push have no broker points, and the source says `read` with
  none. Turning it off is removing the var: the reader stops at once, and scripts keep writing
  until their next upload.

The window is the request's time, from five minutes before to an hour after (a broker's retries).
A tenant's credential reads its own tenant (`?tenantId=`, pinned); staff name any. **A gap is said,
not drawn**: each source answers `read`, `not-configured`, `not-permitted`, `failed` or `expired`, and a hop
owed but not arrived is listed with its counts — the router reached an app whose line has not
arrived, a call emitted more events than the lake holds yet, the broker took more messages than it
has finished with. The dashboard opens it from a request in Logs ("Follow its trace"), as a panel
stacked over the request, so it adds no tab.

**How long a trace can be followed.** The lake keeps the events and their causes for good. What
ties a trace to its invocations today is the lines, which Workers Logs keep for
`OBSERVABILITY_RETENTION_DAYS` (7). A trace whose window ended before that answers `expired` for
the lines and for the lake, and reads neither; one whose window starts before it is read and says
`incomplete`. The trace id itself is on the outbox row now (target architecture §11): both scope
hosts stamp `trace_id` on every event a call emits, its consumers' included, beside
`invocation_id`. The trace comes from what the call carried (`InvokeOptions.traceId`, which the
hosted coordinator fills from the request before the call crosses into the scope's object), or
else from the request now running. A job's or a process's step runs later, outside that request, so
it calls the scope under the trace of the call that started the run, and so does what undoes a step
(D-92). A seed, an internal call or an alarm-driven drain records none. The drain lifts it onto the drained event (`traceId`), and the events stream's schema
(`scripts/lake/outbox-stream-schema.generated.json`) carries the column. A stream's schema cannot
be updated, and a stream refuses a row whose keys differ from its own, so the column reaches the
lake only once an environment's events stream is recreated from that file. Every environment's
stream has been, so the control plane writes it into every row (a setting turned it on during the
recreate and is gone). The trace read takes a trace's events from the lake by that id
(`traceEvents: 'lake'` on the API): the events carrying the
trace id are read beside the invocations the lines name, and their causes followed the same way, so
a trace past the lines' retention, or whose lines failed, still answers its events, and the lake
source says `read` with what it cannot find: an event recorded before the column, which only a line
leads to. Without it (an API host that does not pass `traceEvents`), the lake is found through the lines alone, and says `expired` with them. The broker's own
delivery events (retries, pauses, dead letters) have a stream that carries each one's trace id
(#3472, `scripts/lake/broker-delivery-stream-schema.generated.json`), and a broker records them only
where the app's script binds `SUBSTRAT_BROKER_DELIVERY_LAKE`. An app cannot bind it itself: push
refuses every binding named with the platform's `SUBSTRAT_` prefix, and `pipelines` is not among the
binding types an app may declare (`ADMISSIBLE_BINDING_TYPES`). The uploader supplies the
`pipelines` binding when `BROKER_DELIVERY_LAKE_STREAM` is ready. `BROKER_DELIVERY_LAKE_APPS` can
limit it to a comma-separated list of exact registry app IDs, such as `acme/todo`. Both the app's
version scripts and its serving scripts use that selection. A blank selection preserves the
stream setting's fleet-wide behavior. An invalid selection refuses the whole list. Production
configuration selects one pilot app. The binding is applied when that app is uploaded or served again.

The setting is `<stream id>@<schema identity>`. The identity is the sha256 of the generated schema
file (`scripts/lake/schema-identity.mjs`); `lint:lake-schema` writes the one this build ships into
`packages/control-plane-api/src/broker-delivery-stream.generated.ts`. The control plane binds the id
only when the two identities agree (`brokerDeliveryLakeReadiness`), so a stream created before the
broker's table last changed is never handed rows it was not made for. A malformed value, the
placeholder id or another identity binds nothing and is logged once per isolate. Absent or bound to
something that is not a stream, the binding is unbound to the broker, which then records none of its
delivery events, as before this setting existed. `pnpm lint:broker-delivery-lake` (CI) refuses the
same values in `apps/control-plane/wrangler.jsonc`, and refuses the setting in any environment but
production, since the lake has no test twin.

Before a control-plane deploy, the Pipelines preflight also reads the configured stream from the
deployment's Cloudflare account. It checks the live schema and Worker binding against the same
declaration as provisioning. A confirmed mismatch stops the deploy. A credential that cannot read
the stream produces a warning with the result of the lookup.

To configure a pilot stream:
1. `node scripts/lake-provision.mjs --lake delivery --apply` creates the stream, checks it against the
   generated schema, and prints its id and the identity. `scripts/env-provision.mjs` does not do this
   step, because it provisions only the streams the control plane's own deploy overlay binds.
2. Publish the id as the repository variable `CF_PIPELINE_BROKER_DELIVERY_STREAM_ID`
   (`node scripts/secrets.mjs github`).
3. A PR sets `"BROKER_DELIVERY_LAKE_STREAM": "${CF_PIPELINE_BROKER_DELIVERY_STREAM_ID}@<identity>"` in
   production's vars. For a pilot, set `BROKER_DELIVERY_LAKE_APPS` to the app's full registry ID in
   the same PR. `tools/wrangler-config.mjs` resolves the stream ID at deploy and refuses to deploy
   while its repository variable is unset. The binding is applied at the app's next upload or
   in-place serve. To remove it from an existing script, remove the stream setting or narrow the
   list and serve the script again. Existing version scripts keep their binding until replaced or
   reaped. Clearing the app list while the stream is set makes all apps eligible.

The binding shares the app's script, so the app's own code can write to that stream too. The setting
is the decision to accept that, and the PR that sets it is where the decision is made. The counts'
`SUBSTRAT_BROKER_LAKE` has no setting yet and stays unbound.

Proving the pilot, one controlled event from commit to the lake, was
[broker-lake-pilot.md](broker-lake-pilot.md), now a record: the pilot is signed off, and its
read-only check is removed.

## 5. What each audience gets, in build order

| # | View | Source | Cost |
|---|------|--------|------|
| 1 | Staff fleet overview (console) | GraphQL Analytics proxy | proxy route + screen |
| 2 | Builder metrics + logs/traces for owned apps (dashboard) | GraphQL + telemetry query proxy, owner-narrowed | proxy narrowing + screen |
| 3 | Router AE datapoint (no UI) | §4.2 | a few lines, ships with 1–2 |
| 4 | Tenant analytics / debug — **built** | AE SQL read proxy + telemetry with tenant filter | proxy + the installed-app Observability tab |

Live tail is a cheap follow-on to 2 (the API has first-class endpoints for it).

## 6. Explicitly not chosen

- **External APM SaaS as the system of record** (Datadog/Sentry/Better Stack). Two
  grounds: (a) no observability SaaS does end-user multi-tenancy, so the tenant-scoping
  proxy — the actual work — gets built either way; (b) shipping every tenant's logs to a
  third party undercuts the jurisdiction story (K-7/K-32) before Regional Services lands.
  The master-plan's "APM vendor swappable" stance survives as the §4.3 convention: because
  tenant/scope ride on every log line and AE datapoint, an APM backend can be added behind
  the same proxy later without touching producers.
- **Logpush → R2 firehose.** The archival/compliance path (R2 supports EU-jurisdiction
  buckets), wanted only when someone needs raw log retention beyond 7 days. Not a query
  backend.
- **Tail Workers.** Only if a per-tenant "recent exceptions" store is demanded beyond what
  telemetry-query filtering provides. Revisit, don't pre-build.
- **Per-tenant request charts from script-grain data.** Forbidden, per §3 — it leaks, and
  §4.5 is not an exception to this: it reads a dataset the router keys on tenant, which is
  a different source, not a filter over the script-grain one. Deriving a tenant number from
  `workersInvocationsAdaptive` stays forbidden.

## 7. Open questions

1. **Workers Logs residency** — Cloudflare's observability store offers no jurisdiction
   control we could find. Same vendor we already trust for the data plane, so far softer
   than an external SaaS, but it belongs in the eu-jurisdiction accounting (K-32) before
   `jurisdiction: 'eu'` is sold as covering telemetry.
2. **Traces maturity** — early beta; billing live (shared quota with logs). Treat as a
   bonus surface in view 2, not a dependency.
3. **AE pricing at GA** — limits verified July 2026. View 4 is built and reads this
   dataset per page view, so the pricing page is now a live cost question rather than a
   pre-build one.


## MCP requests

The invocation line of a request to an MCP endpoint carries `mcp`: the `protocolVersion` it named
in its header, the JSON-RPC `method`, and the `errorCode` answered, if any (#4841). A refusal can
then be told apart from a client probing for a version. The first two are the client's own words, so
a value not shaped like a revision's date or a method name is written as `other`.

## Authentication diagnostics

A request's invocation line may carry `authChecks`, an ordered list of checks with
`stage`, `outcome`, and `reason`. These are fixed vocabularies from
`@substrat-run/contracts/auth-diagnostics`; no token, cookie, subject, email, issuer or
audience value, exception message, or stack is recorded. The list keeps the first 16
checks; `authChecksDropped` counts later checks. Dashboard request details show the
same list. Local traces include the checks as summary log steps at request completion.

The stages report what the shared code actually knows:

- `bearer`: signature/claims verification and the app's bearer/delegation policy.
  `issuer-invalid`, `audience-invalid`, `token-expired`, `signature-invalid`, and
  `token-not-for-app` identify distinct refusals. Discovery and key-resolution failures
  have outcome `error`, since they do not establish that the credential was invalid.
- `session`: a verified session, or `session-invalid` when a presented cookie could not
  be verified before falling back to bearer authentication.
- `mcp-audience`: the endpoint's resource precheck refused the bearer. This precheck
  precedes signature verification; it never proves a token's authenticity.
- `mcp-caller`: the app's resolver returned a scope stub, refused with 401/403, or failed.
  A preceding accepted `bearer` followed by `caller-refused` locates a rejection after
  credential verification. It does **not** infer whether the app's custom policy refused
  an unmapped identity, missing membership, or another rule. A typed refusal also fills
  the existing `problemCode`; an untyped MCP resolver 401/403 is classified as
  `unauthenticated`/`forbidden`.

An absent list means **not recorded**, not accepted. Providers record into the active
request's host-installed sink, shared by registered symbol across bundled package copies.
The host uses its existing AsyncLocalStorage context; no request-local context means no
recording. A provider cached across requests never captures the first request's record.
Diagnostic failures cannot change authentication, and diagnostics are not sent in the
public response or used to admit a caller.

Rollout needs the control plane deployed with the regenerated platform entry, the
updated `vertical-auth` and `vertical-host` in the app, then a re-push. Updating the dashboard only adds a reader; it cannot
recover reasons from old deployments. Deploy the updated dashboard to show the checks.

## Rows per method on the control plane's objects

Cloudflare reports the rows a Durable Object reads and writes per class, not per method. The control
plane's own objects (`ControlPlaneDO`, `TenantDirectoryDO`, `DirectoryRegistryDO`, `PlatformDrainKickDO`)
count them per entry with the meter the scope objects have (`platform-object-work.ts`, `scope-work.ts`):
each RPC method the class has, its alarm, and the constructor's work at a cold start (`wake`), from the
runtime's own cursors, plus the key-value rows (one per key; a `list` by what it returned). Alarms are not
counted. A method that calls another is one entry, the outer, and two calls interleaved across an `await`
are not booked on each other. Where the runtime gives no `AsyncLocalStorage`, everything is `unattributed`:
the control plane has the flag `nodejs_als` for it in `wrangler.jsonc` (both environments), which gives `node:async_hooks`
alone and no other node builtin, and its worker hands the class to the meter (`object-work-als.ts`); a test holds both.

It writes no row and waits for nothing: a point is one `writeDataPoint` when the entry ends, a dataset that
throws drops the point, and a call that touched no row writes none, so there is at most one point per call.
The dataset is the scope-work one (`SCOPE_WORK_DATASET`), bound as `PLATFORM_OBJECT_WORK` in
`apps/control-plane/wrangler.jsonc`, in both environments; without the binding an object counts nothing.
A point has the scope-work layout: `blob1` is the class, `blob3` the object, `blob5` is `platform`, `blob6`
the origin (`platform`, or `wake` for the constructor), `blob7` the method, `double1` rows written,
`double2` rows read, `double3` statements and key-value operations; the tenant (`index1`) is empty, and an
object is tied to a tenant by its id when that is needed. The tenant's own read of the dataset
(`GET /meters/scope-work`) leaves `platform` out.

Which methods read and write the most, per hour, and per call (Analytics Engine SQL, over the scope-work
dataset; a call is a point, so `calls` counts the calls that touched a row):

```sql
SELECT
  toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS hour,
  blob1 AS class,
  blob7 AS method,
  sum(_sample_interval * double1) AS rows_written,
  sum(_sample_interval * double2) AS rows_read,
  sum(_sample_interval) AS calls,
  sum(_sample_interval * double1) / sum(_sample_interval) AS written_per_call,
  sum(_sample_interval * double2) / sum(_sample_interval) AS read_per_call
FROM substrat_scope_work
WHERE blob5 = 'platform' AND blob6 != 'access' AND blob7 != 'cold-start' AND timestamp > now() - INTERVAL '24' HOUR
GROUP BY hour, class, method
ORDER BY rows_written DESC
LIMIT 50
```

Cold starts are booked apart. Each construction writes one point of entry `cold-start` (no rows), and the rows its
constructor ran are the `wake` entry's. The cold starts per hour and what each cost, per class:

```sql
SELECT
  toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS hour,
  blob1 AS class,
  sumIf(_sample_interval, blob7 = 'cold-start') AS cold_starts,
  sumIf(_sample_interval * double2, blob7 = 'wake') AS wake_rows_read,
  sumIf(_sample_interval * double1, blob7 = 'wake') AS wake_rows_written,
  wake_rows_read / cold_starts AS read_per_cold_start,
  wake_rows_written / cold_starts AS written_per_cold_start
FROM substrat_scope_work
WHERE blob5 = 'platform' AND timestamp > now() - INTERVAL '24' HOUR
GROUP BY hour, class
ORDER BY wake_rows_read DESC
```

Everything the constructor runs is `wake`: the methods it calls (the schema, the read model) are not entries of their own, and its `blockConcurrencyWhile` work (a schema bookmark, the backfill check) is booked there too; rows it reads in work it starts without that call are `unattributed`.

Order by `rows_read` for the reads. Group by `blob3` (and keep `class`) to see which object, and drop
`method` to compare with Cloudflare's per-class totals. A difference is what runs before this code is
deployed, the rows an alarm's own scheduling bills, and what happens in the constructor before the first call
of an object that no entry ran (`unattributed`). A count is the cursor's `rowsWritten`, index entries and the
rows a trigger writes included.

### Whose reads the access rows record

`recordAccess` above says how many access rows the directory writes, not whose reads they record. Beside the
method meter, `ControlPlaneDO` counts every access row per (who, method) in its own memory and writes one point
per pair each minute (`platform-access-pairs.ts`). That covers a host's call, a summary's row (`summarizedReads`),
and the rows the object writes itself inside another method (`identityTenantPage`, `deploymentPage`).

- **Who** is a code, never an id: one of the platform's own actors (`SW` sweep, `CR` connection relay, `CJ`
  credential resolver, `CB` connector OAuth, `SV` service, `PN` persona issuer, `BDR1` builder reader, `CN` nonce,
  `CD` landing, `WR` lake sealer, `MN` mail-in, `reconcile` for both reconciles), `other` for any other platform
  actor, and `person` for everyone else, staff included. No tenant, scope, principal or parameter is written.
- **The method** is the access log's own (`AccessLogMethod`), or `other`.
- **Bounded by one invocation's points:** Analytics Engine takes at most 250 data points per invocation, and
  points past that may be lost; a minute is written in one invocation beside the method meter's point. So
  a minute writes at most 200 points: the first 199 pairs it sees, and `over`/`over` for every row of any
  further pair, so a minute's counts always sum to its access rows. A method outside the access log's list is
  counted as `other`. The minute the object has not written when it is evicted is lost.
- **Reading `over`.** A large `over`/`over` share means more than 199 pairs were busy in a minute. The hour's
  total stays true, but the per-pair figures undercount by that share: a ranking of pairs, or one who's or one
  method's total, is a lower bound then, and only the hour's sum and the share itself are exact.
- **Layout:** `blob6` is `access`, `blob7` the method, `blob8` who, and `double4` the rows. `double1`–`double3` are 0,
  so these points add nothing to the rows above. Leave them out of the method query (`blob6 != 'access'`), as it does.

The hour's pairs, with their access rows:

```sql
SELECT
  toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS hour,
  blob8 AS who,
  blob7 AS method,
  sum(_sample_interval * double4) AS access_rows
FROM substrat_scope_work
WHERE blob5 = 'platform' AND blob6 = 'access' AND timestamp > now() - INTERVAL '24' HOUR
GROUP BY hour, who, method
ORDER BY hour DESC, access_rows DESC
LIMIT 100
```

Their sum per hour equals the access rows the directory wrote that hour, apart from minutes lost to an eviction.

