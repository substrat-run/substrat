---
status: built
layer: plan
description: The platform scheduler.
---

# The platform scheduler — the timer nothing has yet

> **Target architecture — this document describes today's shape.** The target changes what starts
> recurring work: the owning object's alarm, never a pass over every tenant
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)), with a broker
> owning delivery ([target §5](../target-architecture.md#5-delivery-the-broker)). Whether each
> change is decided, and how much of it is built, is in
> [target-architecture.md](../target-architecture.md) and only there. A marker below stands at each
> place this document describes something the target replaces.

**Status:** **built** — design A (the sweep pass) runs in `apps/control-plane`. Depends on: [connections.md §2.1](connections.md) (the retry driver),
`HostAdmin.listConnectorState` / `sweepScriveReconciliations` (landed), `drainDue` (landed).

## 1. The gap

Two pieces of work are correct, tested, and **have no caller on a timer**:

| Work | Unit of work | Finds its work via |
|---|---|---|
| Executor retry | `host.drainDue(tenantId, scopeId)` | `listScopes({ status: 'active' })` |
| Connector reconciliation | `sweepScriveReconciliations(door)`, one connection's return door; each row is one `reconcile` call (#3377) | `listConnections({ provider })` |

Both are "run every so often, per unit, do the due work, record health." Neither holds a timer,
by design — a timer is a deployment concern, and inventing one per feature would scatter the same
cron across the codebase. This doc is the one home for it.

> connections.md §2.1 item 4 already named this: *"There is no queue, cron trigger or `alarm()`
> in any wrangler config today, and `alarm()` on the ScopeDO is unused. That is the natural fit
> on Cloudflare."* This is that piece, generalised past retry to cover connector sweeps too.

## 2. Poll or push? (both — poll is the substrate)

The tempting framing is "poll now, replace with webhooks later." That is the wrong shape. **A
webhook is a cache invalidation, not a fact** (connections.md §5): Scrive's callbacks are
unauthenticated and the rule is *re-fetch `documents/{id}/get`, then write*. So even with push,
the thing that runs is still `reconcileScriveDispatch` — a `get` and a record-back. Push does not
replace the reconcile; it only **triggers it sooner**.

That makes the long-term architecture concrete:

- **Poll is the durable floor, kept forever.** Webhooks get lost, providers have outages, replay
  windows expire, a capability URL gets rotated. A reconcile sweep on a timer is the source of
  truth that survives all of those. This is the Stripe model: reconcile is authoritative,
  webhooks are an optimization.
- **Push is a latency layer added on top when latency justifies it** (connections.md §5, #96).
  A webhook handler resolves `(tenant, scope, connection, instance)` from its capability URL and
  calls `reconcileScriveDispatch(door, instanceId)` — the *exact* call
  the sweep already makes per row. It is a faster trigger for the same driver, not a second code
  path.

So: **do not change from poll to push. Add push beside poll**, sharing one reconcile. The
decision that matters is not poll-vs-push; it is *where the poll timer lives* (§3 vs §4).

## 3. Design A — one sweep pass on a timer (landed, minus the call site)

> **Target architecture — the target retires this as the thing that does the work.** Nothing
> iterates over every tenant on a schedule. Each phase of the pass moves to the owning object's
> alarm, and the pass shrinks to a check
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)).

> **Landed.** The unit of work is `runPlatformSweep(host, options)` and the node/long-lived
> trigger is `startPlatformSweeper(host, { intervalMs, … })`, both exported from
> `@substrat-run/kernel` ([platform-sweep.ts](../../packages/kernel/src/platform-sweep.ts)). Bounded
> concurrency, per-unit error isolation, and a report; tested with fakes (kernel) and end to end
> against SQLite with the real Scrive connector (connector package). What remains is a **call
> site** in a deployment, and the topology below is why that is not trivially "in the control
> plane."

`runPlatformSweep` does both halves in one pass — drain every active scope's due executor
deliveries, then reconcile every live connection — discovering its work from the directory:

```ts
const report = await runPlatformSweep(host, {
  actor: SERVICE_ACTOR,
  fetch,                                   // sanctioned egress for connector sweeps
  sweepers: { scrive: sweepScriveReconciliations },  // provider → sweeper (§3.1)
});
```

Cost is bounded by *outstanding* work, not total: the sweep skips ledger-complete rows without a
provider call, and `drainDue` is a no-op on a scope with nothing due. A quiet fleet costs two
enumerations and a lot of no-ops per pass.

### 3.0 Where it runs — NOT the control-plane worker

The obvious home looks like the control-plane worker (it builds a host, has a `SERVICE_ACTOR`).
It is the wrong one: **the control-plane's `ScopeDO` is module-less** (`defineScopeDO([], {})` —
*"nothing domain-shaped runs here; the real scope DOs live in the app's deployment"*). Its
host's `SCOPE` binding is that empty DO namespace, so its `drainDue` reaches no real scope and its
`getConnectorScope(…).invoke('protocol/record-signature')` reaches a DO with no protocol module.
Both halves of the sweep must run **in the app's own runtime**, whose host bundles the
published module modules and whose `SCOPE` namespace holds the live scopes. The directory reads
(`listScopes`/`listConnections`) still resolve against the shared control-plane DO from there, so
the app runtime has everything the pass needs.

So the call site is:

- **Node runtime (today).** The scrive app runs on `@hono/node-server` + SQLite (e.g.
  `demos/meridian`). One line in its server boot: `startPlatformSweeper(host, { actor, fetch,
  sweepers, intervalMs: 120_000 })`, and `stop()` on shutdown. `startPlatformSweeper` reschedules
  only after each pass settles, so passes never overlap.
- **Cloudflare runtime (when an app deploys to Workers) — landed.**
  `definePlatformSweeperDO` (`@substrat-run/adapter-cloudflare`) is the trigger: a singleton
  Durable Object whose `alarm()` runs one `runPlatformSweep` pass and re-arms itself only after
  the pass settles — the workerd analogue of `startPlatformSweeper`, with the same non-overlap
  guarantee. An **alarm rather than a cron** because a hosted app is pushed into a
  Workers-for-Platforms dispatch namespace, where `triggers.crons` is not honoured — a DO alarm
  is the only timer such a deployment can own, and it needs no wrangler config (it self-arms via
  `ensureArmed()`, called from provisioning or fire-and-forget per request). Where a cron IS
  available (standalone deploy, own account), point `scheduled()` at `ensureArmed()` — the §4
  safety-net shape, recovering a lost alarm rather than doing the work. Exercised end to end in
  workerd (real alarm → real pass → real directory) in
  `packages/adapter-cloudflare/test/platform-sweeper.test.ts`.

Both call the *same* `runPlatformSweep`. The blocker to a live call site is not the driver — it is
that no scrive app is deployed yet, and the one node app (`demos/meridian`) does not
register the connector or create a Scrive connection, so a sweep there would find nothing to do.

### 3.1 The seam that keeps the scheduler generic — the injected registry

`runPlatformSweep` takes `sweepers: Record<provider, ConnectorSweeper>` as an argument and imports
no connector; a connection whose provider has no sweeper is skipped and counted. The deployment
that owns the call site assembles the map (`{ scrive: sweepScriveReconciliations }`) — the one
place that legitimately depends on its connectors.

Longer term this belongs next to `registerConnector` on the host: a connector registers its
dispatch handler *and* its reconcile sweeper together, and the pass asks the host "sweep every
connection you have a sweeper for." Then a new connector is one registration, zero call-site
edits. `ConnectorSweeper` is already the shape that seam would use.

### 3.2 Where Design A runs out

- **Serial fan-out on one pass.** Iterating the whole fleet in one invocation hits CPU/wall-time
  limits and lets one slow provider delay everyone. The `concurrency` cap bounds in-flight work,
  but the ceiling is still "one runtime, one pass, whole fleet."
- **No locality.** The work for scope *X* runs in a runtime that holds none of *X*'s state; every
  `drainDue` is a fresh DO round-trip.
- **Coarse cadence.** One global interval for every tenant and provider.

Good enough for the current fleet (single-digit tenants, one connector). Not the end state.

### 3.2.1 One connection's sweep must not take the pass with it (#3324)

The first bullet above happened. One connection's sweep downloaded more through the control
plane's cron isolate than the isolate holds. The reset left no log and no sweep row, so the next
pass ran the same sweep again. The connector phase ran before the drains, the failure digest and
the directory backup, so for three days none of them ran either. What holds now:

- **The connector sweep runs last.** The control plane calls `runPlatformSweep` with
  `sweepConnectors: false` and runs `runConnectorSweep` at the end of `scheduled`, after the
  digest, the hostname reconcile, the backup and the prunes. A sweep that still exhausts the
  isolate now loses only the connections in flight.
- **An attempt is on record before the work.** Each connection's sweep writes a
  `connector-attempt` row (outcome `started`, no tenant) before its sweeper runs, and waits for
  the write to land. An attempt with no `connector` row after it is one the pass died in. That
  connection is waited out, 30 minutes after the first such attempt and doubling with each in a
  row up to a day, and each retry files a staff ops-failure, so the digest names it.
- **Each connection gets a share of the pass.** The `fetch` a sweeper is handed refuses past
  32 MiB of response bodies or 10 minutes (`budgetedFetch`). Bytes are counted while a body
  streams, so one response is never read past the share. A sweep that spends its share fails its
  own row; the others continue.
- **An operator can pause one connection.** `CONNECTOR_SWEEP_PAUSED` on the control plane is a
  list of connection ids. Each is skipped with a `skipped` row saying it is paused until its id
  is removed. Set it with `wrangler secret put` so it takes effect at once and survives deploys.
  Revoking a connection also stops its sweep, but that is terminal for the tenant.

Running each connection's sweep in its own invocation (a queue message per connection, or a
connector script per provider, `docs/rfc/connector-scripts.md`) would bound one connection's memory
on its own. It is not done here; the PR for #3324 sets out its cost.

### 3.2.2 Each connection's own alarm (K-69, step 4.2; #3376)

Behind a switch, connector sweeps run from their own alarms. `CONNECTOR_SWEEP_OWNER` on
the control plane says who sweeps: unset (the default) or `pass` is §3.2.1 as written;
`connection` hands each connection to its own Durable Object (`ConnectionSweepDO`, one per
connection, `apps/control-plane/src/connection-sweep.ts`).
`connection:<id>` selects one live connection. The others stay with the pass. When the selected
connection's alarm is unavailable, the pass still takes it. After its run is recorded, the
`connector-sweep-pilot` log names the connection ID, `alarm` or `pass`, and the outcome. To return
the pilot to the pass, remove the selection. Its object checks the current selection on the next
alarm and clears itself without polling the provider.

- **The object decides only when.** Its alarm runs the pass's own `runConnectorSweep` for its one
  connection, with the pass's options. The attempt rows, the crash back-off, the per-connection
  budget, the landings and `CONNECTOR_SWEEP_PAUSED` all hold unchanged.
- **All connections together are bounded too.** Each has 20 minutes a day of its own
  (`guaranteedMs`); above that they share 320 (`commonMs`), the same in every environment, so a day
  costs at most 20 minutes times the connections plus 320. One more instance of the sweep class
  (`common`) counts it. A run inside the guaranteed time is never refused; one above it reserves its
  share first and settles it after. With the common part used up the connection waits for the next
  day, and with it only reserved by open runs, for its next interval. A `connector-limit` row names
  each connection that used it; `GET /ops-failures` says when an environment sweeps more than 60
  connections (the bound was sized for 70 in all, both environments together).
- **A day is bounded.** One connection's object starts at most 200 runs in a UTC day and is active
  for at most 80 minutes, or 160 where its connector declares long passes (`sweepLongPass`); the
  three numbers are `CONNECTION_SWEEP_DAILY_LIMITS` in the control plane. At either limit nothing runs until the next 00:00 UTC; the cursor and the data are kept. A run is
  charged as 15 minutes before it starts and corrected when it ends. A `connector-limit` row
  (`GET /sweep-runs`) says when it starts again; it is a notice and no sweep's outcome, so no reader
  of `connector` rows sees it. And the pass does not take over a connection at its limit whose object it cannot
  reach. A person's connection test and a scope's sync call do not go through the object.
- **One connection's sweep is its own invocation.** A slow or failing one holds no other behind it,
  and the pass no longer carries that provider's download while the alarm is reachable.
- **It re-arms by its own clock.** The next run is the provider's interval (`sweepEveryMinutes`,
  else 15 minutes) after this one ends, or the time the sweep itself said is worth another try: a
  crash back-off's end, or a poll interval's. A connection waited out for either does not wake to be
  waited out again.
- **A sweep that provably achieves nothing is waited out, under both owners.** One that throws, one
  whose every binding the connector says failed whole, or one with nothing to poll and a declared
  landing that cannot be made is run again once at the usual cadence; each after it doubles the wait
  from the provider's interval, up to six hours, or one hour for a provider that takes payments. A
  connector that does not say is never waited out, and neither is a connection where anything lands.
  The pass counts what commits through the door it hands a sweeper, whatever the sweeper answers or
  throws, so a read through that door counts too. An app's own connector lands in its own deployment,
  out of the pass's sight: its per-scope sweep is waited out for a failure before the call, or where
  the app's host answers that the sweep had begun nothing in its scope (`nothingLanded`: no landing, no
  operation, no upload, and no provider request still open). A connector that invokes an operation
  before it calls its provider, if only to read, never says it.
  A success, an OK connection test, or a change to what it ran against (the release, a binding, a
  grant, a stored credential) ends it. A fix made only at the provider, or by a platform deploy, is
  none of these: it waits out the step unless someone presses Test connection. Only the scheduled
  sweep is held: a webhook, and a poll asked for, run as before. Nothing is written while it waits,
  so the failed row stays the newest, and every sweep that does run files its failure. Here the alarm
  keeps its interval and the run is skipped, so a change is seen at the next wake.
- **A connection can wait for a person.** An app's own connector answers a sweep with a code for what a
  person has to do at the provider (`ConnectorWaitsForPerson`: the sign-in ended, an approval is
  needed, something on the account). Where every binding the pass polled says so, it is not filed as a
  failure: the connection's error line says what is waited for and since when, the sweep row reads
  `skipped` and is written once, and from the second such answer in a row the connection is swept once
  a day, or once an hour for a provider that takes payments. Everything that ends the wait above ends
  this one, and so does any use of the connection that works, since that clears the line. A pass where
  some bindings wait and others landed or failed is recorded as any failed pass.
- **An app's own connector can say how often it is swept** (`sweepEveryMinutes` in its declaration, 15
  to 1440). After a sweep that went well, the next is held until the interval has passed. Kept with the
  hold is what that sweep ran against: the credential's generation, the bindings, the grants and the
  versions the app's installs run, or the environment's own where it owns the connection. A difference
  in any of them ends the hold at the next pass. A connection's first good sweep only notes the
  interval, so the one after it runs at the usual cadence. Nothing is held after a sweep that failed, or
  one whose connector has more to read. Where a connection's bindings run versions that declare
  different intervals the shortest counts, and one that declares none means no hold. The wake itself
  stays on its usual cadence: the alarm keeps its own interval, and a held run only reads the directory
  to compare. It calls neither the app nor the provider, and writes only what every wake does: the next
  alarm, its note in the due index where that check is on, and the access log's one entry for those
  reads. The numbers in the platform's own registrations stand above it.
- **A connector can declare that it is never waited out** (`sweepNeverWaitedOut` on its
  registration). Its failing sweeps then run at its usual cadence however often they fail, and
  nothing about a wait is written. The crash back-off above still holds for it. Fortnox and Planima
  declare it.
- **Nothing at rest (D-79).** A revoked or missing connection clears its object and arms nothing.
  So does every object when the switch is turned off: each clears on its next wake without
  sweeping, and the pass sweeps again. That is the revert.
- **The pass checks.** It calls each selected live connection's object once (`ensure`), which arms the alarm
  if nothing is armed and never sweeps. The `connector-wake-check` log line, on every checked pass,
  counts `held` (armed, on time), `started` (nothing was armed, so the check armed it), `overdue`
  (armed for more than an hour ago, so armed for now) and `fallback` (the object could not be
  reached, so the pass swept that connection itself, as in §3.2.1). After the first pass, `started`
  should stay at the number of new connections.
- **The evidence outlives the logs.** Where the tenant due index is bound, each selected connection's
  sweep outcome is also a receipt in its evidence, under the path that ran it: `connector-alarm`,
  or `connector-pass` for the pass's fallback. Each checked pass's counts are one `connector-wake`
  record (`checks`, `held`, `started`, `overdue`, `fallback`). They sit beside the copy probe's
  receipts, are kept 90 days and are read by staff at `GET /tenant-due/evidence`. The alarm covers a
  selected set when that read shows `connector-alarm` outcomes at the provider's interval, no
  `connector-pass` receipt after the first arm, and `connector-wake` with `started`, `overdue` and
  `fallback` at zero. With the switch unset, nothing is recorded.
- **The walk's replacement (#3376), behind `CONNECTOR_SWEEP_CHECK`.** Unset (or `walk`), the pass
  walks every connection as above. Set, each connection's object notes in the tenant due index when
  its alarm is next due after every check and arm, and `null` when it clears (rows of its own, never
  a tenant's, by the same stamp rule); a connection a tenant stores is armed at that write; and every
  pass first reads the connections the index holds overdue past the hour, at most five pages of 100,
  and `ensure`s those (`connector-index` in the evidence: `selected`, `held`, `started`, `overdue`,
  `failed`, `truncated`, `readFailed`). Under `compare` the walk still runs on every pass after that
  read, so whatever it still finds `started` or `overdue` is what the index missed. Under `index` it
  runs only on the pass in the first quarter of each hour, as the fallback, and an object the index
  read could not reach waits for it. Connections the platform mints (mail-in) are never upserted, so
  the walk is what arms them.
- **First runs are spread** over five minutes by connection id, so the pass that hands every
  connection over does not start every sweep in the same second.
- **One read per connection (#3376), with or without the switch.** A namespaced connector whose
  serving version declares `sweepsConnection` is called once per run for every scope the connection
  is bound to (`sweep-connection`), and the platform lands its answer in each scope
  ([vertical-connectors.md §6.1](vertical-connectors.md)). A platform connector is already called
  once per connection; reading its provider once for every binding comes with its move onto the call
  contract (#3377).

The pass still walks the connections in this phase. Replacing the walk with the safety net's query
over a due index (rfc/tenant-scale.md §7.4) is the follow-up, once `started` has been watched.

**The tenant due index (#3540), the safety net's first half.** A tenant's due-work object (reaps,
copy cleanup, hostname steps, lifecycle retries) can note its earliest due row, after every arm, in
one index object per environment (`defineTenantDueIndexDO`, adapter-cloudflare), and `null` once it
holds nothing. The index keeps one row per tenant, ordered by that time, so the tenants whose earliest
row is more than an hour gone are the head of one index range: `overdue` reads it a bounded page at a
time (100), and `lag` counts it (up to 1 000) with the oldest wait. A note carries a stamp read from
the object's clock: a note older than the row's is dropped, so notes arriving out of order leave the
later one standing; a clear keeps its stamp, so a late arm cannot bring the tenant back; and a reset
object's next note is newer than any it sent. A note that fails is logged and never thrown, so the
object's alarm and rows, and the pass's handoff check, stand without the index. Nothing binds it yet.

**The nudge (#3540), the safety net's second half, built and `switched`.** `runTenantDueNudge`
(adapter-cloudflare) reads the index's selection a page at a time, oldest first, up to `maxTenants` (500)
a run, and asks each selected tenant's due-work object once to `recheck` itself. The selection is a
hint, so the object judges afresh: it refuses a tenant it does not hold, drops a kind its deployment no
longer owns unrun (as its alarm would), arms the alarm only when it is missing or a row is overdue (the
handoff check's rule), leaves an alarm earlier than its rows alone, and notes what it found, which
removes an index row that was ahead of or behind its object or stood for an object holding nothing. It
runs no row: the alarm does. A tenant met twice in one run, because its own re-check moved it past the
cursor, is skipped; a re-check that throws is counted and named, and the run goes on. What it cannot
see is a tenant whose note never landed and whose alarm was then lost. By default the object notes
after the arm.

The control plane runs it wherever it binds the index, at the head of every
`*/15` pass and before the handoff checks, with K-69's defaults: rows overdue past the hour, at most 500
tenants a pass. It logs one line a pass, `{"tenantDueIndex":"nudge","lag":{…},"selected":…,"armed":…,…}`,
the index's lag as the nudge found it and what the nudge did; a nudge that fails as a whole is logged and
the pass goes on. The handoff checks stay as the **reserve**: running after the nudge, they rescue only
what it did not reach, which is exactly what their coverage line counts and names. With no index bound
(a local run, a test), no nudge runs. Its switch, `TENANT_DUE_INDEX_NOTES`, was on in production from
2026-12-09 and was removed after the wait.
Running it every pass rather than hourly is this wiring's choice, not K-69's: the hour is the bound a row
must pass, and a nudge over an index whose selection is empty reads one index page.

**K-69's order, the note before the arm (#3540).** A due-work object given
`indexOrder: 'note-first'` notes first and arms after. The control plane can try that order for one
tenant by naming its exact ID in `TENANT_DUE_INDEX_NOTE_FIRST_TENANT`, or for every tenant with the
value `all`. Either way it takes the
per-tenant path, so every arm requires a fresh acknowledgment. Clearing the setting
restores arm-first, keeps the stamp floor and clears what was previously recorded
as acknowledged coverage. The reserve pass still checks handoffs.

The object records in its own storage the newest note
the index took (`kept`, answered once the index row is written), and sets its alarm only for rows at or
after an earliest the index took. So any alarm it holds is one the index knows about, and a lost alarm
is in the selection within the overdue bound.
- A note that fails, or that the index calls `stale`, is tried once more from a fresh read
  (`indexNoteAttempts`). If it still fails, it is reported, the rows are kept, and an arm the index does
  not already cover is withheld; an alarm already set stands. A re-check whose note fails throws, so the
  nudge counts it and asks again.
- Every invocation notes again: the next `ensure`, the alarm, a re-check. So an index that lost the row
  gets it back, and a note written whose reply was lost is replaced by a newer one.
- A note's stamp is taken with the read it describes, and never goes backwards in one object, even on a
  host whose clock is behind the last taken note's. So a retry cannot overwrite a newer state.
- A clear sets no alarm, so it goes first and its note follows. If that note fails, the index keeps an
  earlier row, which the nudge's re-check clears. The clear leaves a tombstone where the taken note was
  recorded: no earliest, at the clear's stamp. So a note taken before the clear whose reply arrives
  after it is never recorded, and the object cannot arm on it while the index holds `null`. The same
  stamp is also kept in memory, so the refusal holds after a reset wipes the tombstone. The tombstone
  is the one key an empty object keeps, as the index keeps a cleared tenant's stamp.

What is left is an object whose first note failed: it holds rows, and neither an alarm nor an index row.
In both orders the pass's handoff check, whose every `ensure` notes the tenant again, is the fallback
for that, and is not retired by the nudge. Nothing binds the order: the control plane's object keeps
the default.

**The coverage reading (#3540): what the index covers of what the check rescues.** The handoff
check can be retired only on evidence that the index, read by the nudge, finds every tenant the check
finds. The control plane binds the index (`TENANT_DUE_INDEX`, class migration `v11`), its due-work
objects note into it after each arm, and
each handoff site of the pass (reaps, copies, custom-domain steps, platform-hostname heals, lifecycle
deliveries) reads the index for its tenants **before** it hands over, since each `ensure` notes its
object as it leaves. `ensure` says what the object held before the check: the earliest row's time
(`heldEarliestAt`), the earliest of those rows once the check had lowered any of them to an earlier
deadline the directory gives (`heldDueAt`), and whether an alarm stood for its rows (`unarmed` when
none did). A tenant the check **rescued**, a lost alarm or a row past the hour, is then judged
(`tenant-due-coverage.ts`) against `heldDueAt`, the deadline it is actually due by: `covered` when the
index held an earliest at or before it, so the nudge's selection would have named it within its bound;
`late` when it held a later one (a note on an earlier row was lost, or a lowered deadline whose own
handoff never landed never reached the object, so the index still holds the old one);
`missed` when it held nothing or a cleared row; `unread` when the read failed. Work the check
*started*, rows no object held, is counted apart (`unheld`): no index can cover it, and the site says
whether it is the event path's miss or a heal the pass still owns. Each site logs one line,
`{"tenantDueIndex":"coverage","site":…,"rescued":…,"covered":…,"late":…,"missed":…,"unread":…,"unheld":…,"named":[…]}`,
naming up to 20 of the tenants not covered. The check is retirable once, across a period the owner
sets, `late`, `missed` and `unread` stay at zero and `unheld` is explained site by site. The switch
retires nothing: with it on the check still runs on every pass and rescues every tenant the nudge left.

**The evidence kept (#3540): what a watch period reads.** Workers Logs keeps those lines a week, and
the watch period is the owner's, so the same readings are also kept in the index object, in tables of
its own beside `tenant_due` (`tenant-due-evidence.ts`). Behind the same switch, each handoff site
records its coverage reading and the nudge records its report (`record`): a tally per UTC day and
source (the site, or `nudge`) that each reading adds to, and the tenants each named, one row per day,
source and tenant with the latest verdict and how many readings named it: a rescue the index did not
cover (`late`, `missed`, `unread`), or a re-check the nudge could not make (`failed`). At most 100
tenants are named a day per source and the rest are counted as `namedDropped`. The index keeps 90 days
and drops older ones on the next record. A record that fails is logged and never fails the pass.
`GET /tenant-due/evidence?since=&until=` (staff only, the staff client's `readTenantDueEvidence`) reads
up to 90 days back: each day's tallies per source, the totals, `reserve` (the coverage verdicts summed
over every site, which is what retirement is judged on) and the named tenants. The route reads wherever
`TENANT_DUE_INDEX` is bound, switch on or off, so a watch period's evidence outlives the switch, and
answers 501 on a control plane with no index. It is a read: retiring the reserve is a person's call
on it.

**A lost wake, per app (#3540).** While `INTENT_DRAIN_NET` selects an app, in `compare` or `on`, every pass
logs an `intent-net-unwoken` line (`intent-net-unwoken.ts`): for each such app, how many scopes' requests it
judged, how many requests are more than five minutes old and no wake of their scope ever asked about, and the
first ten of those scopes. The comparison's `missed` does not show them, since the pass runs such a request
long before the hour `missed` starts at. `young` counts the ones not yet five minutes old: most are seconds
from their wake, but one lost that late is run by the same pass, so only zero in both is clean. A pass that
found some also adds to the evidence above, under `intent-net-unwoken`: the counts, and the tenants. The scope
ids are on the line alone. Two things to know when reading it: a wake record that cannot be read counts as
never asked, so such a pass can name a scope whose wake was fine, and only the first page of a scope's queue
is judged, so for a long one `requests` is a floor. A scope that is archived, or whose tenant is suspended, is
not judged and not in `read`. Under `on` the pass reads only the listed scopes and the day's visits, so a zero
covers an app once each of its live scopes was visited.

**What the intent drain's net costs a day (#3540).** The same table keeps, under the source
`intent-drain-net-day`, two counts per UTC day for the apps `INTENT_DRAIN_NET` names, read at the same
route (`scope-due-day.ts`). Each has a daily limit, an option of `defineTenantDueIndexDO` with a default
of 10 000:

- `calls`: one per scope the pass asks for its intents on the net's account, which is the overdue rows
  and the daily canary. A pass reserves every row it read and a whole canary batch before it asks any,
  and corrects that to what it asked at its end, on the day it began. A pass that is killed therefore
  counts too much, never too little. It may begin while the day is under the limit, so a day ends at most
  one pass's reservation over it, overlapping passes included. At the limit, or when the day cannot be
  read or recorded, the pass walks every scope. Counted too are the calls only the net makes: those the
  pass makes to scopes' drain objects after its walk, in `compare` as well, to correct, clear or note a
  row. They are reserved as a batch just before they are made, and at the limit none is made and the rows
  stand (`correctionsHeld`). Not counted is what the walk without the net would have called for as well,
  since that work costs the same either way: what a drain does once it has asked its scope (running and
  settling its intents), and a drain after the scope's schedules.
- `indexWrites`: one per note or clear that changed a scope's row, added in that row's own transaction,
  whichever object sent it. It is never over its limit: past it both are refused and no row changes.

While a limit holds, a pass that would leave scopes walks every one of them instead, which costs what a day
without the net costs, and the two counts stand still. `limitWalks` counts those passes, whichever limit it
was, so a day at a limit reads as how many passes the net was off.

A refused clear only has its scope asked again. A refused note leaves a scope with work that no row
lists, so from the first one the index is **incomplete**: every pass walks every scope (`fellBack:
incomplete`), also after the day has turned. The mark is a row of the same table, so a restart of the
object does not lift it. Only a whole walk does: it claims the mark before it starts, has every active
scope of the named apps with work pending noted again, and ends the mark if no note was refused and no
other walk began meanwhile. A scope whose intents that walk could not tell is noted as due since ever, so
the next passes ask it, each ask a call in the count, until it answers, also when its version changes meanwhile; with more than 50 of those the passes go on walking. Each walk
of an incomplete index logs what it did as `renoted`. With the setting unset nothing is counted, and the
clears of what it left behind go on uncounted.

**Copy cleanup is every tenant's alarm's (K-69, #3540).** A copy-ledger write in the directory hands the
tenant's copies to its due-work object, and the alarm wipes each eligible source and claims each expired
move. The pass sweeps no copies: it only checks that each tenant with a copy due within the horizon has
its alarm armed (`checkTenantCopyAlarms`). There is no switch and no probe any more. `SCOPE_COPY_OWNER`
went first. Then `SCOPE_COPY_OWNER_TENANTS` and `SCOPE_COPY_OWNER_PROBE`, with their `copy-*` receipts and
the directory's `scopeCopyHandoff` line, were retired once the cleanup ran from the alarm for every tenant.
Receipts already kept still read back at `GET /tenant-due/evidence` until their 90 days run out. A
`scope:<scopeId>` copies row an object still holds from the probe is dropped unrun. The direct path was
first proven in production on one scope on 2026-12-04, and has run for every tenant since 2026-12-11.

### 3.2.3 One pass at a time, and each slot once (#4189)

A cron slot can be delivered a second time after its pass finished, together with a later slot. Two
passes then read the same pending work and both do it, and a mail is sent before its intent is
settled, so it can be sent twice. `scheduled` therefore claims the pass first, in one instance of the
drain object's class (`apps/control-plane/src/scheduled-pass.ts`). A slot no newer than the last one
started, or one that arrives while a pass runs, does nothing and logs one `scheduledPass: 'skipped'`
line. The claim is released when the pass ends and otherwise ends after 13 minutes, so a pass that
exhausted its isolate never costs the next slot. A claim that cannot be asked for runs the pass.

### 3.3 The CP-less app's own timer (#461) — landed

A **CP-less dispatch app** (scope-local-permissions.md §8 stage 3 — what `substrat push`
deploys) can run neither shape above: `runPlatformSweep` finds its work via
`admin.listScopes`, and a CP-less host has no directory to ask. Nor can the control plane
run the pass *for* it wholesale — the scope DOs live in the app's own deployment.
Before #461 that composed into schedules that parse, declare, grant, and never run.

`defineScopeSweeperDO` (adapter-cloudflare) closes it with the same alarm mechanics as
`definePlatformSweeperDO`, minus the directory: a singleton DO keeps a **roster** of the
deployment's scopes — the platform tells it exactly which ones exist, via
`/internal/provision` and `/internal/reconcile` (`noteScope`) and `/internal/delete-scope`
(`forgetScope`) — and each alarm pass runs every rostered scope's `drainDue` and
`runDueSchedules` through the deployment's own host. Forks stay off the roster by
construction (a snapshot target is never *provisioned*), which preserves the platform
sweep's "no recurring side effects off a preview copy" rule without needing fork-ness to be
locally knowable. The alarm lapses on an empty roster and re-arms on the next `noteScope`,
so an idle deployment costs nothing. Scopes provisioned before the sweeper shipped join on
their next platform reconcile.

"Next platform reconcile" means #1172's phase of the control plane's sweep, the one
automatic reconcile. It re-runs a scope's provision when the version whose code **runs** on
the scope differs from the one its provision last ran against (`runningVersionOf`, #1653).
For a scope on its app's stable serving script that is the version the script serves,
not the scope's pointer — and the difference is the whole of #1653. A promote re-serves the
script in place, so every install runs the new code at once; it moves the pointers only of a
**private** app's own scopes (`adoptAndRebindOwnedScopes`). A **listed** app's
installs keep their tenants' pointers, which move on Update. Compared against the pointer,
the phase never saw those installs, so they joined the roster only on Update or on a manual
**Re-run provisioning**. Compared against what runs, they are reconciled after every promote,
and the tenant's pointer — and so their Update offer — is left alone.

A popular listed app puts thousands of installs behind at once, so the phase takes at
most `provisionReconcileBatch` per pass (the control plane's `PROVISION_RECONCILE_BATCH`,
default 50; `0` pauses it). The window starts at a random point in the behind set, so installs
that fail on every pass cannot hold the same slots and starve the healthy ones. An app
with no `/internal/reconcile` answers 501 and is counted `unsupported`, apart from the
failures. Forks never enter: the phase filters with `isPrimaryScope` (`forkedFrom` unset
**and** `kind !== 'preview'`), the directory being the only oracle for fork-ness. Enrolling
from request traffic would have closed the same gap and opened a worse one — a PR preview is
a fork of production data, restored rather than provisioned and then routed — so the roster
stays platform-fed.

**On wake, beside the batch (K-69, step 5 of [rfc/tenant-scale.md](../rfc/tenant-scale.md) §7.5).**
The roster stays platform-fed; what changes is when a scope on it is reached. The first time a scope
object runs its migration pass on a version it has not asked about, it writes one
`provision-reconcile` intent into its own journal (`adapter-cloudflare` `reconcile-on-wake.ts`,
remembered in `_substrat_meta` so it is once per version, never per wake). The response that woke
it is flagged like any intent, so the router kicks the drain in seconds; a scope woken by an alarm
is reached by the drain's backstop. The handler (`control-plane-api`
`provision-reconcile-intent.ts`) reads the directory and reconciles with this phase's own rule,
reach and receipt (`provisionReconcileTarget`), so a scope the phase already reached settles
`up-to-date`. Nothing asks at a first provision (the provision writes its own receipt), from a
copy (`isCopy`), after a migration that failed (the scope fails closed and asks after the pass that
succeeds), or into a journal at its cap (asked again on the next wake). `PROVISION_RECONCILE_ON_WAKE=off`
turns the handler into a no-op. The batched phase stays on behind `PROVISION_RECONCILE_BATCH` until
the progress count (`GET /verticals/:slug/reconcile-progress`, the console's app page) has been
watched through several promotes; removing it is a later change. Self-host (`adapter-sqlite`) asks
nothing on wake and keeps the batched phase.

**The roster's word, held by the scope (K-69).** The roster decides which scopes a pass reaches, and so
which may act: a copy, a preview or a fork is never noted, a deleted scope is forgotten. A scope's own
alarm ran its due work once a pass or a provision had handed it over, and asked the roster nothing; the
roster was its root of trust only through that hand-over, and through the sweeper's `runScopeDue`. With
`SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` the scope holds the gate itself. Where vertical-host notes a scope on
the sweeper's roster (provision, seat, reconcile) it also calls the host's `noteServedLocal`, which writes
the tenant to the scope object's KV (`SCOPE_SERVED_KEY`), only where the scope was provisioned for that
tenant and is not reaped. KV, so no dump carries it to a copy, and `deleteAll` takes it. The scope's alarm
then acts on nothing by itself (`ownPathHeld`) without that note, as a copy (`isCopy`), as a store a carry
moved away from (`carried_away`) or as a reaped one, and a fact it cannot read holds it. Work it refuses
stays with the pass: asked to take a schedule, a purge, a retry, a first attempt or a freshness check, the
scope says no, and the pass, which reaches only rostered scopes, runs it. The roster stays platform-fed;
the gate no longer needs a sweeper to answer. A facet is not gated here: its supervisor asks the sweeper.

**The sweeper's net (K-69).** With every kind of a scope's work on its own alarm, the pass's visit only
re-arms that alarm, and it still wakes the scope every `intervalMs` (two minutes in the supplied sweeper)
to do it. Behind `SUBSTRAT_SWEEP_NET` on the script (off by default; the uploader binds it only on the apps the control plane's `VERTICAL_SWEEP_NET` names), a visit that
proves the alarm holds it all marks the scope in the sweeper's own storage (`net:<scope>`: the time, the
version, and the values of the three switches that decide what the alarm takes, `SUBSTRAT_EXECUTOR_FIRST_DUE`,
`SUBSTRAT_CADENCE_DUE` and `SUBSTRAT_PURGE_DUE`, so turning one back without a push drops every mark at the
next pass), and the pass leaves it alone until that time: twenty minutes (`SWEEP_NET_INTERVAL_MS`), due at the
start of a pulse window so the dashboard still hears from it. A net starts only from a visit that falls in the
pulse window (`netMarkAt`), where it reported the scope's pulse; a visit outside it leaves the scope on every
pass until one inside does, so a scope the net leaves pulses within the dashboard's thirty minutes. The proof is the scope's own answers to the
visit: the drain says its alarm takes every delivery's retries and first attempts (`alarmOwned`, which needs
`SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` and the roster note above), every schedule's skip is the alarm's
(`byAlarm` equal to `skipped`, nothing fired, failed, switched off or held), the freshness checks were taken
(`byAlarm`), the visit recorded no error of that scope's, the alarm had not lost work, and the sweeper drives
no jobs. Anything less drops the mark, and the scope is visited on every pass as before. Lost work is
`overdue`: an arm a visit makes, for work the alarm already held, that finds it due (within
`OVERDUE_SLACK_MS`) with the alarm unset while no run of it is in progress, set later, or set well in the past
and never fired (a runtime that stopped delivering it; the arm sets that one again, as it does an unset one).
Lost too is a first attempt the alarm held (`firstAttempts`) that a pass takes back once
`SUBSTRAT_EXECUTOR_FIRST_DUE` is unbound with the retries still on the alarm, as a rollback of that switch alone
does: late by more than the grace and `OVERDUE_SLACK_MS`, with no run of the alarm having met it
(`firstAttemptsTakenBack`). The delivery then leaves the record, so it is judged once and the pass owns its
first attempts from there. Unbinding every due switch at once is not judged: it hands all of the alarm's work
back to the pass, which reads it as with the switches off, so a loss in flight at that moment is made by the
next pass and not counted. The scope notes it
(`OVERDUE_SEEN_KEY`) and the next answer of a pass says so (`overdue` on the drain, schedule and freshness
reports); a pass that only hands work over to the alarm is not judged. A provision, seat or reconcile (`noteScope`) makes the mark
due (its `at` set to 0, the mark kept) and a new version makes it not hold; `forgetScope` removes it. A lost alarm is re-armed by the net's next visit, so work waits at
most the net, never for ever, and that visit counts the scope `overdue`, names it and drops its mark; a late
or repeated alarm runs nothing twice, as before. Set later is not late where the alarm's own run already met
the work and chose to wait (`metAt` on its record: a first attempt's back-off, a full journal's wait, a held
claim); an unset alarm is still judged. The sweeper answers for `overdue` on a scope that held a mark when the
visit began, whatever its version or switches: a promote, a switch change or a reconcile since may have ended
the mark, but the loss happened while the net was leaving the scope, so the one visit after any of them counts
it, which errs on the side of restarting a window. A scope with no mark was visited by every pass, as off
would (a hold's visit drops the mark, so a hold it saw and that was then lifted reads so): overdue work found
there is counted `repaired`, writes no row and restarts no window. `compare` visits every scope as off does, keeps the marks as `on` would, and
counts the visits `on` would have left that did work or found work overdue (`missed`), which is the evidence
that both give the same result. Both modes log a `scope-sweep-net` line, counts and at most ten scope ids, on
every pass that missed, found work overdue or repaired anything, and on the passes that report a pulse, with
the pass's length (`passMs`). A scope counted overdue or missed also writes a row to its own sweep record,
`skipped` under the operation `substrat:sweep-net` with the reason, which the control plane keeps (it carries a
reason) and staff read in Operations → Sweeps; no app declares the operation, so no app's schedule panel shows
it. The row is written when the scope's reason changes, not on every pass: the first such visit after a clean
one, or a different reason (`SWEEP_NET_ROW_PREFIX`), so a fault that lasts writes it once. A pass writes at most
`SWEEP_NET_ROWS_PER_PASS` (20) of them; the scopes over that are written on later passes, and the pass writes
one summary row with their number in the first one's record (`rowsHeld` on the line). A fleet-wide fault so
writes about one row per scope, at most 21 a pass, and none more while it lasts; a healthy fleet writes none. The pure host has no
sweeper and no counterpart.

**With no sweeper bound** (K-69). A scope whose script binds no `SWEEPER`, and whose bundle registers the app's
host, does all of its recurring work from its own alarm, and no due switch is read: there is no pass to divide
the work with. What only a pass did, the scope does for itself (`scope-self-visit.ts`): once the platform notes
it (a provision, a seat, a reconcile, so after each promote), its alarm visits it once and takes over the
executor retries, the first attempts and the freshness checks of the version noted. A module switched back on
asks for the same visit, and a run that was refused is asked for again within the hour. A scope held by a
suspension, an archive, a pause or a serving hold, its own or its tenant's, takes nothing over and does not wake
for it: the delivery that lifts the hold asks for the visit, and a pause arms its own end. A visit is also asked for by the
platform's daily size reading of the scope (`databaseSizeIfHeld`): an idle scope commits nothing, so a lost alarm
has no other way back. A scope the platform routes to and never noted runs nothing, and each reading then logs
`scope-not-noted` with its ids. A facet's
supervisor makes the visit and the runs, with the app's host, where it asked the sweeper. The scope files no
pulse, so the dashboard judges such a version's schedules by their own runs and never calls its sweeper silent.
A sweeper's `startJobs` hook has no counterpart. An app built on a release before this, pushed without a
sweeper, would run nothing: the sweeper leaves an app only once it is pushed on one that has it, which its
bundle says (`PLATFORM_SELF_VISIT_MARK`).

**With its sweeper retired** (K-69). A generated entry binds a sweeper of its own, so an app pushed once would
still have to be pushed again to lose it. `VERTICAL_SWEEP_NET=retired:` with `all` or app IDs says it instead,
at the app's next push or serve: `SUBSTRAT_SWEEP_NET=retired` on a script whose scope class can visit itself
and whose host is registered is the case above, though `SWEEPER` is bound. The sweeper's alarm then visits
nothing and sets no next one; its roster stays. Reconcile the app's scopes after it, so each makes its first
visit at once; one left out makes it at its next daily size reading, and until then its alarm runs what it held. A build from before reads the value as unbound and its sweeper passes as before, so the
setting may name an app too early: nothing stops. Nor is anything done twice while both run, since a pass
asks the scope before it runs what the alarm holds. *Which apps can take it* is the `self-visit` row of the
control plane's old-build list (`GET /api/old-build-paths`): it names the scopes whose served version was not
pushed on a release that has this, read from the version's stored manifest (`platformSelfVisit`). *The way back*:
unset the setting, or name another mode, serve the app, and reconcile its scopes, which starts the sweeper again.

**Binding the net.** The uploader binds both switches per app from two control-plane settings:
`VERTICAL_EXECUTOR_FIRST_DUE` (`all`, or app IDs) and `VERTICAL_SWEEP_NET` (`compare:`, `on:` or `retired:`, then `all` or
app IDs). A setting reaches an app's scripts at its next upload or in-place serve (a push, a promote, a
rollback), never a script already deployed. Without the first-attempt switch the net proves no scope of a
script that registers executors (connector events), since no drain then answers `alarmOwned`; a script that
registers none has no first attempts, and is proven on the net's switch alone. The proof follows the
owner's rule of 2026-12-25, deploy, test, activate: the forced cases run once, and no window waits for traffic.

1. *In workerd, on every PR.* The cases that need a door no deployment has are forced there, against a real
   scope, and nowhere else (no forcing door is built for TEST or production):
   - a lost alarm: `with the sweeper’s net on, a lost alarm is re-armed by the net’s visit, and the alarm, late
     and then again, makes the attempt once` and `compared, the visit the net would have left that re-armed a
     lost alarm is counted missed` (cadence-due.test.ts), `on: a scope whose alarm holds all its work is left
     until its net is due, then visited (a lost alarm is re-armed)` (sweep-net.test.ts), and one per kind the
     alarm holds: a schedule, a `due: 'event'` schedule, a retry, a freshness check (cadence-due.test.ts), and a
     purge come due with its alarm set for later (purge-due.test.ts);
   - an eviction between the commit and the alarm: `a pass leaves a first attempt the tail missed to the
     alarm, which makes it once, with no pass` and `a first attempt younger than the grace is its tail’s: the
     alarm waits for it, and never repeats it` (cadence-due.test.ts);
   - a clock step, held by what it leaves behind: `a pass that finds the alarm set in the past and never fired
     calls it late (overdue) and sets it again; one just due, or one whose run is in progress, is not`, and `a
     pass during the back-off does not call the alarm lost: its run met the attempt and chose to wait`
     (cadence-due.test.ts);
   - a retry due while a new version is served: `%s: a retry due while a new version is served is made
     exactly once` (cadence-due.test.ts);
   - a switch turned with no push: `SUBSTRAT_EXECUTOR_FIRST_DUE turned %s, with no push: the first attempt is
     made once, by one side`, and `%s: a switch unbound with no push sends the scope back to every pass,
     which makes what the alarm no longer does` (cadence-due.test.ts).
2. *In TEST, once, on one app that already declares schedules* (tock: nothing is added to it). Both settings
   name it, `compare:` first, and it is pushed. Then, each
   read on the script's `scope-sweep-net` lines (`missed`, `overdue`, `repaired`, `passMs`), in Operations →
   Sweeps (`substrat:sweep-net` rows), and in the scope-work points (`trigger` `due` or `cadence`):
   - *an app not pushed*: another app's script, uploaded before the settings, has neither binding; its passes
     visit every scope and write no net line.
   Each passes with `missed: 0` and `overdue: 0` on every line and no `substrat:sweep-net` row. Then `on:` for
   the same app, pushed. *A sweeper stopped* is read here with no door: the net leaves a proven scope unvisited
   for twenty minutes, which for that scope is a sweeper that does not pass. Work that comes due inside that
   time (tock's cadences) is made by the scope's alarm alone (`trigger` `due` or `cadence`, no visit between),
   and the net's next visit reads `overdue: 0`. With it: `skipped` above zero, `passMs` under fifty seconds, no
   app reading "sweeper silent" on the dashboard, and the same zeros.
3. *In production, one app first*, with both settings naming it and the app pushed: its `scope-sweep-net`
   lines read for an hour (six pulse windows) with the same zeros. Then `all`, each app taking it at its next
   push or serve. A `substrat:sweep-net` row stays the alert.

Any `missed`, `overdue` or `substrat:sweep-net` row stops the step: the way back below, then the scope looked
at. `repaired` stops nothing, but a count that does not stay near zero means alarms are being lost and found
by passes, which `on` stops most of, and the app waits.

*The way back*, at any step: unset `VERTICAL_SWEEP_NET` (or set it back to `compare:`) and push or serve the
app, so its script loses `SUBSTRAT_SWEEP_NET`. The next pass visits every scope; marks left in the sweeper's storage are not read while it is off, and need no cleanup. Turning
one of the three alarm switches back needs no step of its own: it drops every mark at the next pass. Unsetting
`VERTICAL_EXECUTOR_FIRST_DUE` and pushing gives the first attempts back to the pass, which takes back what the
alarm held.

Once per version is the rule, unless the answer did not cover the version. A later wake reads the
scope's own settled ask (no call out) and asks again when it **gave up** (`failed`: the drain's
attempt ceiling, or a terminal refusal), or when it was answered for **another version**. The second
is the pending revision: a promote uploads the script before it writes the serving pointer, so a
scope can wake on the new code while the directory still names the old version, and a drain in that
window settles `up-to-date` for the old one. An answer for the version the scope runs, `unsupported`
for it (a 501 is the app's answer), `switched-off` and `not-an-install` are not asked again. A
version gets at most `RECONCILE_ASKS_PER_VERSION` (3) asks; past that it is the batched phase's. A
re-ask happens only on a fresh wake (a warm object memoises its pass), so a scope kept warm through
the window waits for its next eviction or for the pass.

**Parity with the batched phase, read-only.** Both paths take the target from
`provisionReconcileTarget`, run the same reach and write the same receipt. They write it as different
actors: the on-wake handler as `RECONCILE_ON_WAKE_ACTOR` (`01JZ00000000000000000000RW`), the pass as
the sweep's. So after a promote, with nothing woken to read it:

- `GET /verticals/:slug/reconcile-progress` says how many installs are behind and on what, and its
  `behind.total` is what the app adds to the next pass's `provisionReconcile.behind` (the log tail
  line `platform-sweep`).
- `GET /admin-log?action=markScopeProvisioned&actor=01JZ00000000000000000000RW&since=<promote>` lists
  the receipts the scopes' own asks wrote, and the same query with the sweep's actor the ones the pass
  wrote. An install the pass reconciled that woke after the promote is a miss on the on-wake path; one
  that slept through it is the pass doing its job.
- `GET /verticals/:slug/reconcile-parity?since=<promote>` puts the two together, one row per version
  (`readReconcileParity`, #3540). For each version: the installs running it, how many are settled
  and how many still pending (on their receipt, or on its follow-up), the installs with a receipt
  naming it in the window by the path that wrote their latest one (`onWake`, `pass`, `other`), and
  the settled installs by that same path, `before` for one with no receipt for the version found in
  the window read (settled before `since`, after `until`, or past a `truncated` read's cap). A
  receipt is filed under the version it names, never the one its scope runs now, so a version's row
  holds only work done for it. `observedReceiptPaths` counts installs with any receipt from each
  path in the window. One install can count under several paths; repeated receipts on one path
  count once. For a wake-only pilot, use `observedReceiptPaths.pass` to see reserve work even if
  a later wake wrote the latest receipt. A truncated read or a response without this field cannot
  establish that the pass did no work. `passReceiptKinds` says why the pass wrote what it did, per
  install: `first` (the receipt named no version), `followUp` (it named this version already, so only
  the retirements or bound shapes were behind), `behind` (it named another version), or `unjudged`.
  Under `PROVISION_RECONCILE_WAKE_ONLY` the phase keeps first receipts and follow-ups by design, so
  for the wake-only app only `behind` counts against the wake. Each pass receipt is judged from the
  one admin-log row before it on its install, the previous receipt or a kill switch's row: a switch
  applied in between cleared the receipt, so the next is a `first`; one whose outcome never landed is
  `unjudged`. That is one directory read per pass receipt, at most 200 a reading (`PARITY_KIND_LOOKUPS`),
  and past them `unjudged`, never guessed. An install counts once, under the first of `behind`,
  `unjudged`, `followUp`, `first` that any of its receipts is. `until` bounds the receipts and not the scope rows, which are always
  read as they stand; `version` returns one row. A window that ends before it starts is refused. The
  receipts are read from the directory, which keeps the admin log whole, newest first and at most
  10 000 rows; past that it says `truncated`. An app installed in at most 10 tenants is read one
  installing tenant at a time (a receipt's row names its tenant and scope, not its app), so
  another app's receipts count against the cap only where a tenant installs both. One installed
  in more is read from the whole log, so a reading stays a few directory calls however widely the
  app is listed; there a busy promote elsewhere can crowd it out, and it says `truncated`.
  Staff-only, like the progress count: absent from `BUILDER_ROUTES` and the tenant pins.

`control-plane-api/test/provision-reconcile-parity.test.ts` holds the parity in CI: over one directory
with an install on the serving script, one on an earlier major's script (K-65), a pinned one, one
behind only on its follow-up, one with no receipt, a copy and one whose version nobody can name, the
batched phase and the handler reach the same installs against the same versions and leave the same
receipts, and the count reads the same after either.

**One app left to the wake (#3540).** `PROVISION_RECONCILE_WAKE_ONLY=<slug>` on the control plane names
one app whose installs the batched phase leaves to their own asks (`runPlatformSweep`'s
`provisionReconcileWakeOnly`). It is unset by default, and every other app stays in the phase. It
leaves only an install behind on a receipt that names a version, since only that install asks on its
next wake. Two kinds stay in the phase: an install with no receipt yet, which asks nothing at its first
provision, and one behind only on its follow-up, since the wake asks once per version. In production
every fresh install so far has had its first receipt written by the pass. An install left this way is
still counted in `reconcile-progress` and in the pass's `behind`, and the tail line reports it as
`provisionReconcile.leftToWake`. The setting is ignored while `PROVISION_RECONCILE_ON_WAKE` is off,
because a switched-off handler would leave the app to nobody. Unsetting it is the restore: the next
pass takes back whatever is still behind. One slug only, not a list.

The split this leaves is clean: a CP-less deployment owns its **scope-local** recurring work
(retries, schedules); the **directory-owned** phases — connector sweeps, snapshot GC, reaps,
migration reconciliation — stay with the platform, which has the directory and the
`/internal` surface to orchestrate them.

**The platform supplies the sweeper (#1902).** Wiring it was a rule every app had to
remember, with silence as the failure — the same shape #1893 removed for `invocationLog`. So
the uploader now does it: when a version declares `schedules` and its entry exports no
`defineScopeSweeperDO` class, `withPlatformEntry` (control-plane-api `platform-entry.ts`) adds
the platform's sweeper module — prebuilt from `defineScopeSweeperDO` into
`platform-entry.generated.ts` by `tools/platform-entry-emit.mts`, `--check`-gated — re-exports
its class from the platform entry, and adds the class to the upload's Durable Object classes and
its binding, so the migration the uploader already derives declares it. Three decisions shape
it:

- **Whose host.** The pass needs the app's own host — its modules, and its host options:
  a host rebuilt from the modules alone would drain a declared connector's events as if none
  were declared. Every deployed app already hands that host to `mountPlatformSurface` as
  `hostFor`, so vertical-host registers it on `globalThis` under `Symbol.for`
  (`scope-sweep-host.ts`) and the platform's sweeper reads it there; the same surface notes and
  forgets scopes on provision, reconcile and delete-scope when the upload set
  `SUBSTRAT_SCOPE_SWEEPER` (the platform's var, reserved by the `SUBSTRAT_` prefix). The roster
  stays platform-fed, so forks stay off it as before.
- **When.** Which class is a sweeper comes from the push's DECLARATION, never the bundle's
  bytes: the CLI reads the entry's exported sweeper classes from source and sends them as
  `sweeperClasses`. `[]` gets the platform's; a name keeps the app's own (refused, 422, if
  no binding names it); and the platform's names bound to something else are refused rather
  than clobbered. A push from a CLI that predates the field falls back to the convention —
  `SWEEPER` bound to `SweeperDO` is the app's own, neither bound means none — and refuses
  the half-matches it cannot tell apart. The bytes answer one other question, which is about
  registration, not identity: before it supplies one, the push route refuses (422) a bundle
  whose own script modules never carry the scope-host registry key (`PLATFORM_SWEEP_HOST_KEY`,
  #1646). vertical-host evaluates the key only inside the functions that register and read the
  host, and its package entry exports only the register half (the read half is the platform's,
  bundled from the file), so a bundler keeps it exactly when `mountPlatformSurface` is reachable. A bundle with
  no key has an older vertical-host or no mounted surface, so it would never fill the roster,
  and a supplied sweeper would never arm and never log. The decision is made ONCE, by the push route before anything is uploaded, and
  recorded with the version (the stored manifest's `platformSweeper`); promote, re-serve and
  backout carry out the record and never re-decide, so none of them can refuse a version that
  was accepted, and a version pushed before the record existed keeps what it had — no
  platform sweeper.
- **A later version without schedules.** The script goes on exporting the class, since Cloudflare refuses an upload
  that stops exporting one it still has objects of. Nothing binds it then, its alarm does nothing, and its roster
  stays, so a version with schedules served after it starts the sweep again at its reconcile. A scope deleted
  meanwhile is still on that roster: the first pass that visits it is answered `deleted` and drops it.
- **Which plane.** A plane from before #1902 supplies nothing, so a CLI that leaves the
  sweeper to the platform asks first: every control-plane response lists
  `x-substrat-platform-features: scope-sweeper` (the capability half of the handshake the CLI
  version advisory rides), and the push refuses before uploading when the plane is silent.
- **Which names.** `SweeperDO` bound as `SWEEPER`, the names the template and both demos used
  by hand. An app that drops its own therefore keeps the same namespace on its serving
  script: same singleton, same roster, its alarm still set, and an empty in-place migration
  delta. Any other name would be a class rename, which the uploader does not write — so a
  app whose own sweeper has another name keeps it.

`lint:schedule-sweeper` and the push gate changed meaning with it: they no longer refuse "no
sweeper", only wiring that would still leave schedules unrun — an own sweeper nothing binds, the
platform's names taken, a vertical-host too old to register the host. What is still owed: the
platform supplies a sweeper only for `schedules`, so an app relying on executor retries or
resumable jobs and declaring no schedule keeps its own. And a version pushed before this ships
keeps exactly what it had; the platform's sweeper comes with its next push.

The platform's side is proven on a fixture app that wires none
(`packages/adapter-cloudflare/supplied-sweeper`): its worker runs in workerd as the uploader
ships it — the platform's entry and generated sweeper in front, via
`tools/workerd-as-uploaded.mjs` — and a provision notes the scope, a pass fires its due schedule,
and delete forgets it. The in-repo deployed apps still wire their own until the release
carrying #1902 is live on the control plane they push to: ticket0's and meridian's deploys push
to production, and a push that leaves the sweeper to a plane that does not yet supply one is
refused (the handshake above). Unwiring them, and the create-substrat template, is the
follow-up. Until then `demos/ticket0` and `demos/meridian` keep their own (#1646), and each runs
its deployed worker in workerd (`test/workerd/sweeper.test.ts`) and holds the same five
things for its own app: provision notes the scope, a real pass produces a due
schedule's effect and leaves a not-yet-due twin alone, reconcile notes a scope provisioned
before the sweeper, a copy restored from a scope's dump and then reached by routed traffic
stays off the roster with its due work undone, and delete forgets the scope. meridian's also
pins the one thing that still fails there, a published module schedule on a standard install
(#1654). Both exist because no node-host suite reaches `src/worker.ts`, which is how both
apps came to declare schedules that nothing ran.

## 4. Design B — per-scope DO alarms (the scale target)

> **Target architecture — this is the target.** Per-object alarms are what K-69 builds on
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)).

Cloudflare's idiom is *work lives with the Durable Object that owns the state*. `ScopeDO extends
DurableObject`, and its `alarm()` is unused. The scale-target design:

- Each **ScopeDO** owns an `alarm()` that runs *its own* `drainDue` and *its own* connector
  reconciliations, then **self-reschedules** only while it has outstanding work (a due delivery,
  or a dispatch not yet complete), and lets the alarm lapse when drained. A scope with nothing
  pending costs nothing.
- **No central fan-out.** 10 000 scopes with pending work are 10 000 independent alarms, not one
  worker looping 10 000 times. It scales horizontally the way DOs are meant to.
- The **cron shrinks to a low-frequency safety net**: "wake any scope that *should* have an alarm
  set but doesn't" — recovering from a missed reschedule — rather than doing the work itself.

The migration is additive: Design A's cron keeps working as the safety net while alarms take over
the hot path, scope by scope. Nothing has to be ripped out.

### 4.1 Connections vs scopes

Retry is per-scope; a connection is `(tenant, vertical, provider)` and spans a scope. Two clean
options: the ScopeDO reconciles the connections its app uses (locality, but a scope must know
its connections), or connection sweeps stay on the cron (Design A) while only `drainDue` moves to
alarms. Start with the latter — retry is the higher-frequency, more latency-sensitive half.

## 5. Recommendation & next steps

1. ~~**Build the Design A driver**~~ **Done** — `runPlatformSweep` + `startPlatformSweeper` in
   `@substrat-run/kernel`, with the injected sweeper registry, bounded concurrency, error
   isolation, and tests (fakes + real SQLite end to end).
2. **Wire the call site** in the scrive app's runtime (§3.0). Both triggers now exist:
   `startPlatformSweeper(host, …)` in a node server (Meridian's node dev server ran one until it
   moved onto its generated entry, #3378; `test/scrive-loop.test.ts` drives the pass),
   and `definePlatformSweeperDO` on Cloudflare (the alarm above). What remains is a DEPLOYED
   scrive app wiring one up: the node demo registers the connector behind env flags, and a
   Cloudflare deployment additionally needs the connection directory in reach — a CP-less
   dispatch app (scope-local-permissions.md Phase 3) has no `listConnections` to enumerate,
   so its CONNECTOR sweep waits on connections becoming reachable from the app's runtime
   (or on the platform running the pass FOR dispatch apps, the same orchestrated shape as
   snapshot GC). Its scope-local halves — retries and schedules — no longer wait: they run on
   the deployment's own `defineScopeSweeperDO` (§3.3, #461).
   **Landed, phase 1 (#574):** the orchestrated shape won — the shared control plane's
   scheduled pass registers the scrive sweeper against its own directory, and the write-back
   reaches the app's deployment over three platform-secret-gated `/internal/connector-*`
   verbs (invoke / attachment bytes / grant delivery), authorized in the scope's own DO
   against its delivered `connection:<id>` tuple (`connectorDelegation` on the CP's host).
   **Landed, phase 2 (#574):** the webhook ingress mount lives on the platform — the CP
   worker mounts `SCRIVE_CALLBACK_ROUTE`, verifies the per-dispatch capability token
   against ITS directory's ledger (where a hosted app's connector state lives), and
   runs the same reconcile, writing back over the phase-1 seam; push collapses the sweep's
   latency for hosted apps.
   **Landed, phase 3 (#574):** outbound dispatch rides platform-requests, closing the loop —
   a CP-less host routes each connector delivery as a `connector:<provider>` intent (the DO
   enqueues the intent and journals the delivery atomically; the inline drain flags
   `onPlatformRequests` so the router kicks an immediate platform drain), and the CP's drain
   executes it via `connectorDispatchHandler` → `host.dispatchConnector` — the SAME
   `scriveConnector` closure a self-host registers, now minting its callback URL from
   `PLATFORM_CP_URL` in front of the phase-2 ingress. A CP-less app's connector runs
   end to end.
3. **Add the sweeper registry to the host contract** so a connector registers its reconcile
   sweeper beside its dispatch handler — the call site stops assembling the map by hand.
4. **Move `drainDue` to per-scope alarms (Design B)** when fan-out latency shows up; keep the
   timer/cron as the safety net.
5. ~~**Add webhook push (#96)**~~ **Done** — `handleScriveCallback` (connector) verifies a
   per-dispatch capability token (Scrive signs nothing, so the minted token in the URL is the
   whole authentication) and calls the same `reconcileScriveDispatch`; the mount is
   `SCRIVE_CALLBACK_ROUTE` + a `callbackUrl` config (Meridian's node dev server mounted it, with
   `ScriveMock` delivering real POSTs offline, until #3378 — and on the shared control plane for
   hosted apps, #574 phase 2). Poll stays as the floor.

Step 1 is landed. Step 2 is the only thing between here and an autonomous connector, and it waits
on a deployed app, not on more platform code. The rest is scale and latency, each additive.

## 6. The fourth driver, and why it is not in the sweep yet

`runDueJobs` (#1577) is a driver of the same class as `drainDue` and `runDueSchedules`: a
per-scope unit of work, idempotent, safe when nothing is due, reporting rather than throwing.
It covers the one shape the three above cannot — work that must stop halfway through an hour
and carry on from a committed cursor rather than starting again.

It is **deliberately not a phase of `runPlatformSweep` yet**, and the reason is the same one
§1 gives for not inventing a timer per feature, read the other way round. A sweep phase only
does something if runs exist, and a run only exists because something called `startJobRun` —
which nothing does. Wiring the phase first would add an enumeration and a report field to
every pass in the fleet in exchange for a loop that finds nothing, and would fix the driver's
budget (how many runs, how many passes per tick) before a single real walk has said what that
budget should be. The first real consumer is what settles both, and there is not one yet — the
nearest candidate shape, a file-bearing source, is itself still unproven (#1578). Until then
the driver is called by whoever started the run. An app that wants one wires its own sweeper
with `runJobs` and a `startJobs` hook (`host.startJobRun`, #3443), which is how a retention walk
reaches a pushed app's files: the pass's `attachments()` is the module's system surface. A proposal for that consumer, including a
control-plane phase that drives connector-owned runs against the scope's own run store, is
[rfc/file-bearing-sources.md](../rfc/file-bearing-sources.md) §5.

Two callers of the driver on one scope at once are safe (#2034). An app can drive its own
runs beside the scope sweeper, and a second driver can join later. Each run is **claimed** before
its pass: one compare-and-set that holds only while the run is still due, and that writes a lease
in the same statement. Only the claim's winner invokes the handler. Each step boundary renews the
lease. A pass that dies leaves its run due again at the lease's expiry, and the next drive takes
it over, counting the silent pass as a failed attempt. A job states how long its pass can go
between two steps (`registerJob`'s `leaseMs`, default fifteen minutes).
