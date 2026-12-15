---
description: "Sampled router traffic, tenant-stamped request lines, the request id every response carries, opt-in traces, and the event spine read through history, cause and effects."
---

# 12. Seeing what happened

The last chapter ended on reports that background work returns so that something can read
them. This chapter is about the reading. It covers what the platform records about a running
app, where each record lives, and which question each one can answer.

There are four instruments, at four different grains, and the most common mistake is to ask
one of them a question only another can answer:

| Instrument | Grain | Exact or sampled | Answers |
|---|---|---|---|
| **Traffic** | one datapoint per request, at the router | sampled | how much, how fast, how many errors |
| **Invocation logs** | one line per request, written by the app | exact while retained | what this request did, and what it printed |
| **Traces** | spans the runtime produces | sampled, opt-in | where outbound time went |
| **The spine** | one row per mutation, per delivery, per denial | exact; retention depends on the record | what happened to the data, who did it, and what it set off |

The first three describe *execution*, including background work. The fourth is about *meaning*, and it is the one that
cannot be rebuilt from anything else.

## Traffic: the router counts

Every request passes the router (chapter 3), so that is where it is counted. Once dispatch
returns, in a `finally` so errors count too, the router writes one Analytics Engine datapoint:

```
index:   [tenantId]
blobs:   [verticalSlug, scopeId, surface, statusClass, rayId,
          operation, problemCode, principalKind, level,
          entityTypes, route, processStates]
doubles: [durationMs, status, responseBytes, responseSize]
```

The router knows the tenant, scope, surface and status by itself. Which operation ran, how it
failed, who it ran as, which entity types it touched, which declared route answered and which
lifecycle moves it made are known only inside the app, so the platform's entry hands them
back on a response header, which the router writes into the datapoint and removes before the
response leaves. The Requests histogram and its facet counts are read from these fields. The
route is the app's declared route, never the raw path, so ids in a path cannot explode a
facet.

The last two doubles are the response's size, when the router could tell it without reading the
body: a `Content-Length`, the span of a range answer's `Content-Range`, or 0 for a response with
no body. A body with no length it can read is counted as unknown, beside the known bytes, rather
than measured by passing every byte through a counter. A datapoint written before the size was
measured carries neither, and reads as unrecorded rather than as zero bytes.

The index is the tenant, so every read of this dataset is a read of one tenant. The dashboard's
chart is a sampling-weighted `sum(_sample_interval)` with weighted quantiles for latency, run
through the Analytics Engine SQL API.

**The data is sampled.** It is the right instrument for "is this app getting slower", and the
wrong one for anything that has to be exact, such as an invoice (chapter 14) or proof that a
particular request happened. A sampled count is an estimate, and it presents itself as one.

## Logs: the app writes its own line

This is the instrument with the least obvious design, and the reason for it is a platform fact.

Workers observability is keyed on the **worker script**. An app's script serves *every*
tenant that installed it. And a trace does not cross the router's dispatch hop into the
app. So the router knows the tenant and cannot label the app's log lines with it,
and the app's log lines, unlabelled, belong to nobody in particular. A tenant's
Observability page would be either empty or someone else's.

So a line carrying the tenant is written from inside the app's script, and the platform
puts it there. At upload, the control plane adds its own entry module in front of the
app's. That module wraps the app's default export with `@substrat-run/vertical-host`'s
`withInvocationLog`, so every request the script's `fetch` handler serves is stamped, whether or
not its author thought about logging. Two kinds of script are uploaded unwrapped: one whose default
export has no `fetch` to wrap, and one built on an older kernel that writes the line itself (see
below). An app may also mount the same thing as middleware, first on its app,
and the scaffold does:

```ts
app.use('*', invocationLog({ routerSecret: (env) => env.ROUTER_SECRET }));
```

Doing both is safe. The middleware finds the platform's stamp on the request and steps aside, so
the request is still at most one line, and what the operation route learns about the request lands on
that line.

The stamp is internal: an id and a record for the request. What reaches Workers Logs is one JSON line
for each request whose router assertion **verifies**. A request with no assertion, or one that does
not verify, writes nothing (more on that below). The line is written in a `finally`, and a line that
cannot be written is dropped rather than thrown, so logging can never fail the request:

```
substrat: 'invocation'
tenantId, scopeId, vertical, surface
method, path          // the path only; the query string is dropped, so no OIDC code is logged
invocationId          // the request id: a ULID, also on the response header
status, threw, durationMs
level                 // error (5xx or a crash), warn (refused), info
operation, problemCode, principalKind
eventCount, eventTypes, entities   // what the operation itself emitted
logLines              // how many ctx.log lines it wrote
entityTypes, transitions, processStates   // what it touched, and the lifecycle moves it made
versionId             // the pushed version that served it
traceId               // the trace the request belongs to, across apps (below)
```

That makes the line a record of the request as well as its proof of tenancy, and the
dashboard's Requests view counts and filters it over the whole window.

Work that never arrives as a request writes the same line from the scope host, with one more
field, `kind`. A consumer's delivery is `consumer`, with the event type, the attempt and how it
ended: delivered, retrying, dead-lettered, or held inert on a copy of the scope. A schedule run
is `schedule`, with how late it started. A request's line has no `kind` at all, so every older
line still reads as what it was. The line keeps a failure's error code and none of its text,
since an error message can quote the event it failed on. This part ships inside the app's
own adapter, so an app writes it once it upgrades and pushes again.

Workers Logs indexes JSON fields, so `tenantId` becomes a filter. Reading a tenant's logs takes
two phases. The first finds that tenant's invocation lines. The second uses Cloudflare's own
per-request `$metadata.requestId` to fetch every other line the same request printed, including
a stack trace from code that has never heard of tenants.

Three details come from getting this wrong once:

- **The tenant comes from `readRoutedNode`, never from a header read directly.** A forged stamp
  would put text the forger chose onto another tenant's dashboard. So `routerSecret` is
  required: without it every assertion fails verification and **nothing is written**. From the
  outside that looks the same as no traffic, which is why a bare `invocationLog()` is refused.
- **When you mount it, it must be the first registration.** Hono composes handlers in registration order, so a
  mount below some routes logs part of the surface and stays silent for the rest, which reads
  as "no traffic on those routes". `lint:invocation-log` checks the *order*, not just that the
  mount exists. The scaffold template ships with the mount in place.
- **It is not retroactive.** A request that has already been served was never stamped, so there
  is nothing to backfill. An older *version*, though, is re-uploaded through the same entry when
  it is promoted or backed out to, so from then on it writes lines too.
- **A bundle whose older kernel writes the line itself is left alone.** That kernel predates the
  shared stamp and would not step aside, so wrapping it would log every request twice. Pushing
  on a current kernel moves it over.

Inside an operation, write your own lines with `ctx.log` rather than `console.log`:

```ts
ctx.log.warn('reply to {ticketId} bounced: {reason}', { ticketId, reason });
```

The host stamps that line with the same tenant, scope, operation and invocation id, and with the
template it was written from. Every line from that call site shares the template whatever the
values were. Those two facts are what a log read needs to find a line's tenant without
correlating it, to filter it by operation like a request, and to group lines into patterns
exactly rather than by guessing which free-text lines look alike. The Logs view counts these
lines together with request lines in its Level, Operation and Who facets, and a request's line
count says which request was noisy without opening it.

## One id, handed out

Everything above was joined by an id the platform minted and kept to itself. Now it hands it
out. Every response a routed request gets carries `x-substrat-request-id`, and every problem
document carries the same value as `requestId`. Nothing new was minted: it is the
`invocationId` the line already carried, the id on every event the request emitted, on every
`ctx.log` line, on its deliveries and the denials its operation raised, and on every outbound
call it made. An operation
reads it as `ctx.requestId` (chapter 4). The id stays inside one app. A peer call into
another app (chapter 8) is a request there with its own id, and its line records the caller's id
as `parentInvocationId` and the caller's scope beside it. So searching for one id finds what a
request did in its own app; following a call into another app means following that parent link.

That turns "it failed, here is a screenshot" into a lookup. The dashboard finds a request by
id, shows the requests related to it, and puts the id on a failure so the person reporting it
has something to quote. The CLI prints a failed control-plane call's request id as its last
line. Outbound calls appear on the request's timeline with host, path, status and timing, and
the egress hop marks a refusal of its own, so "the call never left" and "the call failed" stop
looking alike. The header is opaque, a ULID and nothing else, with no tenant or scope in it.

### One trace, across every hop

The request id stops at the app's edge. A **trace id** does not. Every request carries a
standard `traceparent`: the router continues a well-formed one under a span of its own and starts
a fresh one for anything malformed. Its trace id is written on the router's line, the app's line,
and the line of every peer call, store call and connector call the request makes, and a message
the delivery broker holds keeps the trace it was committed under. It is a correlation id and
nothing more: it is not signed, nothing decides anything by it, and no call to a third party
carries it.

**Follow its trace**, in Logs, answers one trace's hops inside one tenant, read
from where each is recorded: the router's and the apps' lines, the events in the lake those
lines name (and the events those caused, a few links further), and the broker's delivery points.
Each source says whether it was read, a hop that is owed but has not arrived is listed, and a
trace older than the logs' retention says *expired* rather than looking empty. One gap is named:
a connector call made from a platform intent is not yet joined to the request that raised it.

### The Logs view, as built

The dashboard's Logs page reads those lines in two modes. **Requests** draws a histogram you
can brush to zoom, with each version that went live in the window drawn as a dashed line, and
facets beside the stream:

| Facet | What it filters |
|---|---|
| Level, Operation, Who | request lines and `ctx.log` lines counted together |
| Path | the declared route that answered |
| Entity | the entity types a request touched |
| Process state | the lifecycle moves it made, such as `ticket: open → resolved` |
| Problem code | shown as "None in this window" rather than disappearing |

Free text matches the request id at either grain. An opened line links each record the request
touched to that record's own history, so a request and the rows it changed are one click apart.

The lifecycle moves come from `assertTransition`. Given the operation's context, it notes each
legal move, and the host reports at most eight entities per call after the commit, each from the
first state it left to the last it reached. Read `null` as **not recorded**, not "moved nothing":
a module that does not pass its context cannot be told apart from one that moved nothing. The
workorder and booking published modules pass theirs, so an app composing them gets the moves free.

**Locally, `substrat dev` records the same shape.** It runs the project's own dev script, prints
one compact line per completed request (id, operation, principal, outcome, problem code,
permission decision), and keeps the newest 256 as files under `.data/substrat-traces/`. SQL
parameter values and request and response bodies are deliberately not stored.

## Traces: opt-in, and narrower than the word suggests

Automatic tracing is set per push, from a sampling rate the control plane holds. In the test
environment everything is traced. In production an app is traced only when its owner sets a
rate for it, which is a setting per app. The platform measures each app's log and trace volume
per installation, which is what makes that a choice with a known cost (chapter 14). Nothing in the platform emits a span per
operation, permission check or published module call. What reaches the trace data is what the runtime
generates on its own, mainly outbound `fetch` and the Durable Object entry hop. The platform
reads it for one purpose: comparing a version's *observed* egress with its *declared*
allowlist (chapter 10).

A per-operation waterfall is designed and not built. That is part of why the next section
matters.

## The spine, read as an instrument

Chapter 5 described the outbox as the audit log. It is also the best observability data the
platform has. Every row is exact, typed, stamped by the kernel, and kept. The kernel ships
**sanctioned reads** over it, and the dashboard puts each one behind a button, so nobody has to
write SQL against the spine to use it.

**History.** `readHistory` returns one entity's events, newest first, with the fields a hand-rolled
`SELECT` would misread: the authorization chain, the impersonation stamp, the operation, the
deployed version. In the dashboard, opening a record under an app's **Data** tab shows this
timeline.

**Why?** Every event emitted while a delivery is in flight records `causedBy`, the id of the
event whose consumer emitted it. `walkEventCause` follows that link backwards. It says how the
walk ended (complete, cut, depth limit, or a missing link), so a short chain is never mistaken
for a complete one.

**What did it do?** `walkEventEffects` goes forward. It builds a tree from the delivery journal:
which consumers an event reached, whether each one handled it, is retrying, or gave up, and how
many attempts it took. This is where `_substrat_deliveries` shows up in the dashboard. It is not
a raw table of deliveries but the delivery rows hanging off the event that caused them.

**Same call.** This joins a data change to a request. The app host mints the
`invocationId` that the log line carries, passes it into `invoke`, and the kernel stamps it
on every event the call emits, including events that consumers emit in that call's
post-commit tail. `readInvocation` returns everything one call did. The same id is on the log
line and on the response, so a record's call and the request that made it are one search apart.

That join has limits, and they are exact:

- It exists only for operations reached over the app host's HTTP operation route. Seeds,
  internal calls and events from before the column existed carry `null`.
- The router's datapoint carries Cloudflare's `rayId`, not the `invocationId`, so traffic does
  not join to events.
- **Deliveries, and denials raised inside an operation, carry it now**, so those refusals and
  a consumer's attempt join to the request behind them. Denials from the attachment and
  capability paths, and rows written before the column, read `null`.

**Facets.** `facetEvents` is a small group-and-count over one scope's outbox. It filters by type
and time window, groups by type, actor, operation, version, entity type, PII class, invocation,
or one payload field, and returns counts per bucket. Each bucket carries `lastSeen`, the time of
its latest event. That tells a path that **stopped** (it has old events) from a path that
**never ran** (it has none). Erased payloads are counted separately rather than folded into a
"null" bucket. A payload grouping counts only events whose PII class is `none`; events classed as
personal data are withheld and counted in `withheldPersonal`. The class is per event, not per
field, so an event classed `none` that carries personal data anyway is still grouped. This is the
**Events** explorer. It is not the only way to read the outbox: the SQL console and the table
browse sit behind the same access and are deliberately not narrowed this way. They read the app's
data as stored, personal event payloads included, for the team that owns it, and every query is
recorded in the access log (chapter 13). Grouping by actor lists principals, which are
pseudonymous ids.

**Flow.** `substrat push` records what each module *declares* it emits and consumes. The dashboard
compares that with what the outbox *shows* happening. Triggers lead to modules, modules to event
types, event types to the outside world, and anything declared but never observed is drawn
dashed. Next to it, per-operation health joins emitted events with the denial log, grouped by
operation. That is where a role missing a permission key shows up before a user reports it.

Refused lifecycle transitions also have records. The process map can show where a
transition stopped and which guard refused it. Audit can include permission denials
beside allowed activity, with a link to the refused invocation. A failure to read
refusals is shown as missing evidence, never as proof that everything was allowed.

The platform can also sample which **declared output fields** a response actually
returned: present, null or absent. This is off unless the platform enables it. It
records declared field names rather than values, and the read aggregates by operation
and field. That helps distinguish an API field nobody receives from one merely present
in its schema; sampled coverage is not proof that a field is unused. HTTP and MCP use
the same observation surface.

## Absence is a signal too

Everything above records things that happened. The hardest failure to see is a job that never
ran, because that failure leaves no row anywhere.

Two mechanisms produce the row:

- **Freshness expectations.** A manifest can declare
  `freshness: [{ eventType, within: { hours } }]`. The platform sweep (chapter 11) checks each one
  and records a verdict. "No `invoice.sent` in 26 hours" becomes a fact instead of a hunch.
- **Sweep runs.** Every unit of sweep work is recorded, whether it was a schedule, a freshness
  check or a connector poll. The Schedules panel turns those records into four verdicts: *On
  schedule*, *Overdue*, *Never run*, and *No sweep data*. The last two are deliberately different.
  Module code cannot forge these rows: `ctx.requestPlatform` refuses the kind the platform uses
  to write them.

## Findings: from an occurrence to something to resolve

A log line answers what happened once. **Observability → Findings** keeps track of
problems that deserve follow-up: recurring operational failures, failed schedule
invariants and stale freshness expectations. They are detected when the evidence is
written, rather than by a separate periodic scan.

Each finding has severity, first and last seen times, evidence references and a
lifecycle. A team can acknowledge, resolve or reopen it; a recurring problem can name
the version under which it regressed. Suppress rules have a scope and an expiry, and
changes are audited. Retention resolves quiet findings as stale rather than deleting
their history. This is the useful next stop after “the logs show it failed”: who has
seen the problem, and whether it has been dealt with.

### A model reads the evidence, on request

A finding has an **AI explanation** toggle: a few sentences written from that finding's own
evidence, saying whose side the problem is on, the app's, the platform's or a supplier's. The
process map gets the same kind of note under its diagram. The interesting part is what does not
happen. A page load never calls a model, and writing happens only when someone asks. What
reaches the model is a field allowlist (kinds, severities, codes, counts, timestamps, versions,
up to three messages), never a row and never a tenant, scope, person or record id, and messages
are redacted first. Each paragraph carries an **AI** marker and a provenance line naming the
records it read, computed by the dashboard rather than claimed by the model.

**Ask**, in the dashboard's command overlay, goes further and stays read-only by construction.
Every declared GET route of the dashboard is one of its tools, called through the route's own
handler, as the person asking, with the route's own input schema. Because each handler checks
its own permission, the assistant has exactly that person's access, and a read the dashboard
adds later becomes a tool without anyone wiring it. Only GET routes are offered, and a test pins
the list to them.

## Where each one surfaces

For a customer's admin, in the **Dashboard**:

- **Observability** (a team page, filtered by app): *Pulse* for traffic, health and
  schedules; *Processes* for declared versus observed flow; *Logs* for lines, requests,
  patterns and event facets; and *Findings* for problems with a lifecycle.
- An app's **Data** tab: a record's history, with *Why?*, *What did it do?* and *Same call* on
  each event.
- An app's **Settings → Integrations**: the platform-request journal, meaning what the platform
  did with each intent the app raised.
- An app's **Overview**: a status band, a traffic sparkline, and release markers on the chart.

For Substrat operators, in the **Console**: the fleet views, plus *Operations → Failures, Issues
and Sweeps*. Failures are grouped into issues by fingerprint, so a thousand identical errors
appear as one row with a count.

One property holds across all of them. **Every read that reaches into a scope on a tenant's
behalf leaves an access-log row** that names what was read. Looking at data is itself recorded,
which is where the next chapter starts.

## What this does not give you

- **A raw outbox or delivery-journal browser.** Events are reached through facets and through
  records, and deliveries through the event that caused them. The spine's tables appear under
  *System* in the table browser, but on today's drain there is no dead-letter list across a
  scope. Finding every consumer that gave up this week is a query nobody has built into a view.
  An app whose deliveries run on the broker (chapter 5) has one: *Data › Dead letter*, per
  receiver.
- **Exact request counts.** Traffic is sampled.
- **Cross-scope event questions.** Every read above is one scope. "Across all forty branches" is
  forty reads, or it is the lake.

---

**Next:** [The audit trail and the lake →](/book/13-audit-and-the-lake)
