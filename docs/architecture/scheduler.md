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
- **One connection's sweep is its own invocation.** A slow or failing one holds no other behind it,
  and the pass no longer carries that provider's download while the alarm is reachable.
- **It re-arms by its own clock.** The next run is the provider's interval (`sweepEveryMinutes`,
  else 15 minutes) after this one ends, or the time the sweep itself said is worth another try: a
  crash back-off's end, or a poll interval's. A waited-out connection does not wake to be waited
  out again.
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

The control plane runs it behind `TENANT_DUE_INDEX_NOTES=on` (unset by default), at the head of every
`*/15` pass and before the handoff checks, with K-69's defaults: rows overdue past the hour, at most 500
tenants a pass. It logs one line a pass, `{"tenantDueIndex":"nudge","lag":{…},"selected":…,"armed":…,…}`,
the index's lag as the nudge found it and what the nudge did; a nudge that fails as a whole is logged and
the pass goes on. The handoff checks stay as the **reserve**: running after the nudge, they rescue only
what it did not reach, which is exactly what their coverage line counts and names. Unset, no nudge runs.
Running it every pass rather than hourly is this wiring's choice, not K-69's: the hour is the bound a row
must pass, and a nudge over an index whose selection is empty reads one index page.

**K-69's order, the note before the arm (#3540).** A due-work object given
`indexOrder: 'note-first'` notes first and arms after. The control plane can try that order for one
tenant by naming its exact ID in `TENANT_DUE_INDEX_NOTE_FIRST_TENANT` alongside
`TENANT_DUE_INDEX_NOTES=on`, or for every tenant with the value `all`. Either way it takes the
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
finds. The control plane binds the index (`TENANT_DUE_INDEX`, class migration `v11`), and with
`TENANT_DUE_INDEX_NOTES=on` (unset by default) its due-work objects note into it after each arm, and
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

**Now (K-69, #3540): every tenant's copy cleanup is its alarm's, with no switch.** The pass sweeps no
copies and only checks each tenant's alarm is armed (`checkTenantCopyAlarms`). `SCOPE_COPY_OWNER` is
gone, and `SCOPE_COPY_OWNER_TENANTS` and `SCOPE_COPY_OWNER_PROBE` now choose only which tenants and
scope leave receipts (`copy-handoff`, `copy-alarm`). The pass's `copy-pass` and `copy-pass-handoff`
receipts are no longer written. The rest of this section is the probe as it ran before the switch
went on for every tenant.

**The copy probe (#3540): one tenant's copies on its alarm, with receipts.** `SCOPE_COPY_OWNER=tenant`
hands every tenant's copy cleanup to its alarm at once. To verify the direct handoff on one tenant
first, `SCOPE_COPY_OWNER_TENANTS` (unset by default) names tenant ids, separated by commas or
whitespace, whose copies are the alarm's while the global switch stays unset
(`scopeCopyOwnedByTenant`, read alike by the directory's handoff, the pass and the tenant's object):
- the directory hands a copy-ledger change to the tenant's object only for a named tenant, and that
  object runs only that tenant's copies; any other tenant's object drops a copies row unrun;
- the directory's handoff fires only on a copy-ledger write, so a copy already due when the
  selector lands would never reach the alarm. The pass therefore hands each named tenant's due copies
  to its object first (`handOverSelectedCopies`), one row per tenant;
- the pass's own copy sweep still runs over every tenant, the named ones included: it is their
  fallback, so a copy the alarm could not settle is settled by the pass. It skips only the eligible
  copies whose handoff this same pass started, a new row, which the alarm has not had its chance at
  yet. A row the object already held is swept, and an expired move's claim is never skipped, since
  a claim is leased to one runner;
- for a named tenant alone, four receipts are written, each a `scopeCopyReceipt` log line and, where
  `TENANT_DUE_INDEX` is bound, an evidence record under its own source: `copy-handoff` when the
  object acknowledged a handoff (`started`, `held` or `overdue`), `copy-pass-handoff` when the pass
  made one (the same verdicts; the object's own `copy-handoff` is written for it too), `copy-alarm`
  for each copy the alarm looked at, and `copy-pass` for each copy the pass looked at (`done`,
  `foundWiped`, `kept`, `retained`, `skipped` or `failed`). They read back at
  `GET /tenant-due/evidence` with the coverage readings, and never add to `reserve`. The index keeps
  one entry a day per source and tenant: its latest verdict, and how many there were.

For a single isolated scope, set `SCOPE_COPY_OWNER_PROBE` to its exact `<tenantId>:<scopeId>`
pair with tenant-wide ownership unset for that tenant. The directory hands over only that
scope's copy changes, and the pass hands over that scope's due copies the same way, as the unit
`scope:<scopeId>`, skipping in its own sweep only that scope's copies. The alarm claims expired
moves and retries eligible copies within the same pair. Look for its `scopeId` and `moveId` in the copy receipt logs to distinguish the test from
any earlier tenant-level receipts. Clear the setting to return the work to the reserve pass.

**The direct path is proven for one scope (2026-12-04 UTC), and nothing more.** On the production control
plane, with the probe naming one new scope, a fresh adopt moved it away from its first script. The
directory handed the move's copy changes to the tenant's object, which acknowledged them
(`copy-handoff` `held` ×3). The tenant's alarm wiped the eligible source about seven seconds after
the move, before the next `*/15` pass (`copy-alarm` `done` ×1), and the pass left no receipt. This
proves the directory's handoff and the alarm's run for one scope. It proves no tenant-wide or
fleet-wide ownership, so the reserve pass stays as the safety net and `SCOPE_COPY_OWNER` stays unset.
An earlier trial whose move came a few seconds after the selector reached 100% left no receipt at
all. A Durable Object instance still running the previous version is one explanation; it is not
shown, because on that path no object writes a line that would show its version. The recipe below
waits for that reason:

1. Deploy the selector (`SCOPE_COPY_OWNER_PROBE=<tenantId>:<scopeId>`, uppercase ULIDs, one colon)
   and confirm the version carrying it serves 100%.
2. Wait at least 60 seconds at 100% before moving the scope. Move it well away from a `*/15`
   boundary, so the alarm, not the pass, is the first runner, and with no other deploy or setting
   change in the window.
3. Adopt or rebind the scope, so the copy-ledger write happens while the selector is live: the
   directory hands over only on such a write, never for a copy that was already due.
4. Read `GET /tenant-due/evidence` for the UTC day. A pass is `copy-handoff` for the tenant, then
   `copy-alarm` `done`, and neither `copy-pass` nor `copy-pass-handoff` for it. A `copy-pass-handoff`
   means the pass, not the directory, made the handoff: the object writes its own `copy-handoff` for
   that one too, and the pass then leaves the copy to the alarm, so a lost direct handoff would read as
   a passing run on the first three alone. A run with one proves nothing about the direct path. (The
   2026-12-04 proof predates the pass's handoff, so no such row could be written then.)
5. Remove the selector and confirm the serving version no longer carries it.

So "which path delivered" is a read of the completion verdicts: `copy-alarm` `done` is the alarm's
wipe, and `copy-pass` `done` is the pass's. A runner that looked and left the copy (`skipped`, say
while its source was still live) or threw (`failed`) delivered nothing, whichever came first; one that
found the tombstone of an earlier wipe records `foundWiped`, not `done`. The receipts are evidence of
what ran, never proof of what did not: the evidence is kept only where `TENANT_DUE_INDEX` is bound,
and a receipt that fails to record is logged without failing the handoff or the run.

A handoff that never happened leaves no receipt either. So while a copy selector names a tenant
(`SCOPE_COPY_OWNER_TENANTS`, or a probe pair that parses), the directory also writes one line per
copy-ledger write that hands that tenant's copies over (a recorded copy, a confirmed move from an
`eligible` source, a settle to `eligible`): `{"scopeCopyHandoff": "owned" | "probe" | "none",
tenantId, scopeId, probe, named, dueAt}`. Every other copy-ledger write (a claim, a settle to `done`,
`kept` or `failed`, an expired claim's settle, a confirm from any other source) writes no line on any
version.
- `probe` is the probe as that instance sees it: `unset`; `unusable` (missing wiring); `elsewhere`,
  for the tenant's other scopes; or `here`.
- `named` counts the named tenants.
- The line never carries the setting's value.

A tenant's object given copies that its own selector names the tenant for but does not match writes
`{"scopeCopyReceipt": "unmatched", tenantId, units, probe, named}`. With no selector set, neither line
is written: an unconfigured fleet logs nothing new.

Workers Logs stamps every line with the script version (`$workers.scriptVersion.id`). While the probe
is set, therefore:
- a copy-ledger write that hands copies over (a recorded copy, a confirmed move from an `eligible`
  source, a settle to `eligible`) with no `scopeCopyHandoff` line is an instance that sees no
  selector, one still on an earlier version;
- a line followed by no receipt points at the tenant's object, or at a handoff that threw
  (`directory could not arm tenant due work`);
- a handoff the pass made (`copy-pass-handoff`) has no `scopeCopyHandoff` line on any version: it is
  no copy-ledger write, so its receipts stand without one.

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
