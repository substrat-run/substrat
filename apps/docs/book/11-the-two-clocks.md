# 11. The two clocks

Everything so far has been driven by a request. This chapter is the work nothing asks for:
retries, recurring jobs, reconciliation, reaping.

There are **two** background clocks, they run in different places, they do different work,
and the reference describes them in two pages that never sit next to each other. Getting
them straight is most of understanding how Substrat behaves when nobody is looking.

## Why an alarm and not a cron

Both clocks ship as Durable Object **alarms**. Three reasons, and the first one is
decisive:

**A dispatch-namespace script gets no crons.** A hosted app pushed into
Workers-for-Platforms does not honour `triggers.crons`. A DO alarm is the only timer such a
deployment can own. Everything else follows from needing a mechanism that works there.

**No overlap.** A cron fires on a schedule regardless of whether the last run finished, so
two passes overlap the moment one runs long. Here the next alarm is set **only after the
current pass settles** — so the interval is a **gap between passes, not a rate**. A slow
pass delays the next one rather than racing it.

**No configuration.** An alarm self-arms from code. There is no `wrangler.toml` entry to
forget in one environment and remember in another.

The first reason is also the limit of the argument, and it is worth being exact about which
clock it binds. Clock one runs inside a dispatched app, so the alarm is the only timer
available to it and there is no choice to make. Clock two runs on the platform's own
deployment, which is an ordinary worker and *can* hold a cron — and the hosted control
plane uses one, firing the same pass every fifteen minutes. So the no-overlap property
above is the alarm's, not the pass's: on the cron path a long pass can still meet the next
tick, and it is the pass itself that has to tolerate that.

And the loop is built never to die. A pass that throws whole is still caught, still reported
through `onPass`, and the alarm is **still re-armed** — the alternative being workerd's own
alarm retry, which would tighten the interval rather than keep it.

Arming is idempotent. `ensureArmed()` does not move an alarm that is already set, so it is
safe and cheap to call on every request, which is exactly how it is kept alive. Where a cron
*is* available, pointing `scheduled()` at `ensureArmed()` makes the cron a safety net that
recovers a lost alarm, never a second thing that runs passes.

## Clock one: the scope sweeper

**Where:** inside the app's own deployment, where its modules and its scopes' data are.
**Singleton name:** `scope-sweeper`.
**What it holds:** a roster in its own storage — `scope:<scopeId>` → `tenantId`.

This is the clock an app cannot do without, and the one most people mean when they ask
"what retries my failed delivery?".

One pass walks the roster, eight scopes at a time by default, and does two things per scope:

**`drainDue(tenantId, scopeId)`** — the executor retry driver from chapter 5. This is the
outbox's backstop: connector deliveries and executor effects that failed and are now past
their `next_attempt_at`. The pass returns `attempted` / `delivered` / `retrying` /
`deadLettered` summed across the roster.

**`runDueSchedules(...)`** — the recurring work a module declared in its manifest. Two
properties make that safe to run unattended:

- It runs under a **system actor**. Emitted events read as `{ system: '@your/module' }`, not
  as whichever admin last touched the data. Modelling a nightly job as a signed-in user is
  precisely the audit-trail laundering this exists to avoid.
- **`ctx.check` is still the only gate.** A schedule's declared permissions are granted to
  the module's system principal at provision, so the operation's own `assertAllowed` resolves
  the same way it does for any caller. A schedule can do exactly what it declared and no
  more. The staff-operated module kill switch is the durable way to stop its background
  work on one scope: schedules report skipped, and system-authority checks refuse. A
  reconcile, promote, re-grant or point-in-time rewind cannot undo the switch. Restoring
  it restores only the authority it removed, preserving earlier independent revocations.

`cadence` is a **floor, not a promise**: a schedule fires no more often than `everyMinutes`,
and the sweep is what actually runs it, so sub-sweep cadences round up.

A sweeper can drive one more thing, the **job runs** of chapter 4: each pass advances every due
run by one bounded pass. It does that only when the deployment opts in with `runJobs`, so an app
that starts jobs and has no `due: 'event'` schedule (below) wires its own sweeper with it on.

### Work due by event runs from the scope's own alarm

A cadence is a guess about when work might be due. Much of it is caused by an event: a binned
row falls due for purging the number of days its entity declares after it was binned, a leave request goes stale on its
start date. Such work can say when it is due, and then the **scope's own alarm** runs it, with
no sweeper in between.

- **Purges.** A trashed row's own bin time plus the declared horizon is its due date, so a
  restore cancels it and a row binned earlier needs nothing done.
- **A schedule declared `due: 'event'`**, beside the `cadence` that stays required. An operation
  writes when it is due in its own transaction, and every run clears that date and writes the
  next:

  ```ts
  ctx.scheduleDue?.('absence/expire-stale', `${dayAfter(startDate)}T00:00:00.000Z`);
  ```

  Until the schedule has run once in that form its cadence decides, so nothing from before
  needs a backfill. Two published modules declare it, the stale-request expiry of absence and
  the digests of notifications.
- **Job runs**, in a scope that has at least one such schedule.

The scope's alarm is armed for the earliest due row, and it runs the work through the app's own
host. The sweeper's pass then runs none of it and only re-arms the alarm, so a piece of work is
never run by both. It is still the net, and it still runs cadence schedules and executor retries.
The hosted platform turns this on for every app it uploads, so an app gets it from its next push;
on the pure host it is the `purgeDue: 'event'` option.

### The platform can supply the sweeper

For a hosted version declaring schedules, the uploader supplies a sweeper when the
worker exports none. It adds the class, binding and migration, and runs the pass on the
app's registered host, with that host's own options and connectors. The decision
is stored with the version; promote and rollback use that recorded wiring.

An app exporting its own sweeper keeps it, and a missing binding is refused at
push. The supplied path is for **declared schedules**. An app relying only on
executor retries or resumable jobs still needs its own sweeper. A missing supplied
sweeper feature on an older platform is reported by the CLI before upload.

### The roster is maintained by the routes, not a directory

The sweeper does not enumerate anything. `/internal/provision` and `/internal/reconcile` call
`noteScope`, `/internal/delete-scope` calls `forgetScope`.

That is what lets a **CP-less app** — one with no control-plane binding at all — have
recurring work despite having no directory to read. It knows its scopes because it was told.

And the alarm follows the roster: **it lapses on an empty roster**, and `noteScope` restarts
the loop when the first scope arrives. An app with no scopes burns no alarms.

## Clock two: the platform sweeper

> **Target architecture.** The second clock is being wound down as the thing that does the work.
> Each phase of the pass is to move to the alarm of the object that owns the work, and the pass
> shrinks to a check that nothing was left.
> [What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#10-the-platforms-own-data-at-scale).

**Where:** the platform's own deployment.
**What fires it:** either trigger, over the same `runPlatformSweep`. The adapter ships
`definePlatformSweeperDO` — singleton `platform-sweeper`, the alarm loop clock one uses —
for a deployment that wants one. The hosted control plane instead points its `scheduled()`
handler straight at the pass, on a fifteen-minute cron.
**What it holds:** nothing — it reads the directory.

This is the fleet-wide maintenance pass. The main phases below each record
per-unit outcomes and **step over** failures rather than letting one sink the pass. Every
unit of work also leaves a durable **sweep run** record, which is how "this schedule never ran"
becomes a visible verdict rather than an absence (chapter 12):

**1. Migration reconciliation.** First, deliberately. The drain phase below wakes scopes,
and waking migrates lazily — so running this after it would count every failed scope's
attempt twice per pass. It walks scopes behind the deployed frontier, retries them with
backoff, and flags the ones that keep failing. Scopes it leaves in a failed state are
**skipped by every later phase**: they fail closed, so touching them would only re-throw the
same migration error as noise.

**2. Executor drain.** `drainDue` over every active scope — the same call the scope sweeper
makes, here for deployments the platform drives.

**3. Platform-intent drain.** Pull and execute each active scope's pending intents from
chapter 5. Injected, because the kernel cannot reach an app's DO — the control plane
supplies a function that goes over the app's `/internal` surface.

**4. Provision reconcile.** The phase chapter 10 described: re-run `/internal/reconcile` on
every active install whose provision receipt is behind the version it now serves, at most
fifty a pass. Each scope also asks for its own on wake, once per version, so this phase is
the backstop until the two have been watched agreeing.

**5. Recurring schedules.** For each app that declares them, enumerate live scopes and
invoke each due operation. A fork or a snapshot is **skipped**, so a test copy never runs
real recurring side effects. In a pass that runs both this phase and phase 3, a scope whose
schedules just enqueued intents is drained once more right after them, so a scheduled send does
not wait a whole interval for phase 3 to come round again. No hosted pass does both today.
The control plane's pass drains intents, but its host runs no schedules. A hosted app's
schedules run on clock one, which kicks that same per-scope drain after its pass enqueues
intents. A failed kick leaves the control plane's next pass as the backstop.

**6. Freshness expectations.** Record a verdict on event types that were expected to have
been seen recently — the "nothing ran" signal, which is otherwise invisible because absence
produces no row anywhere.

**7. Snapshot GC.** Delete expired forks. A preview with a TTL disappears here.

**8. Reap long-archived scopes.** See below.

**9. Reap tenants past their grace window.** After the scope reap, so a tenant's scopes are
gone before its row becomes a tombstone.

**10. Event drain to the lake.** Ship each active scope's undrained outbox rows to the event sink
(Tier 2, chapter 13), up to 200 per scope per pass, then stamp them drained. With no sink bound,
the phase does not run and nothing is marked. Draining copies events; a drained row is pruned
from the outbox only 90 days later (chapter 13). An active scope whose deployment turns out not
to hold it is judged against the directory rather than read as "nothing to ship", which is what
it silently looked like before.

**11. Access-log drain and prune.** Ship staff access rows to durable storage, stamp them
drained, then prune what was shipped. The pass's own bookkeeping reads write **one** access row
per pass, not one per read: one per read was enough rows to put this drain past its limit at
about two hundred scopes. The sink must be **durable before it resolves** —
everything downstream treats a resolved ship as proof the evidence survives outside the
directory, so a sink that buffers and returns early turns a retention policy into data loss.

Two newer phases matter to this book. **Cross-app event delivery** reads imports
and their consumer-held watermarks, resolves both apps, and transfers permitted exports
(chapter 8). Its state is visible per edge. A router kick runs a narrowed pass sooner;
an absent kick leaves this sweep responsible for progress.

**Connector sweeps** run last, after everything else in the pass, each connection with its own
budget of time and bytes read. A connection whose sweep the pass died inside is waited out with
a growing delay rather than swept again at once, and staff can pause one connection.

The **storage gauge** runs just after the drains, sampling eligible scope databases
already reached in that pass and retained non-serving scopes, within its budget. It
keeps dated measurements and their coverage, rather than presenting a partial sum as
a total (chapter 14). Maintenance also prunes bounded telemetry and resolves quiet
Findings as stale. These phases are separate from the app's business schedules.

### The pass is becoming a check

Measured against a hundred thousand tenants, this pass fails in a known order: the access-log
drain first (fixed, phase 11 above), its own fifteen-minute wall at about a thousand scopes, and
the directory's request limit after that. So each phase is moving to the object that owns its work, with the pass left
to check that nothing was missed. Due-by-event work above is the part that is on. The rest is
built and switched off:

- **A scope wakes itself**: it asks for its platform intents to be drained two seconds after
  the commit that queued them, and ships its events to the lake within five minutes. With that
  on, the pass's drains only rescue work older than an hour.
- **A connection sweeps itself** from an alarm of its own. That is piloted on one connection,
  and the pass sweeps every other.
- **Reaps and copy clean-up** move to an alarm the tenant owns, with the pass checking the
  handoff.

### A failure is news once, not noise every pass

A sweep that runs every fifteen minutes can turn one stuck scope into thousands of identical
reports. One production failure reached 52,000 occurrences before this was fixed, because a
scope whose deployment could never accept a lifecycle delivery filed a fresh failure on every
pass.

The directory now keeps one row per failing scope. The first failure is retried on the next
pass, and each repeat doubles the wait, up to one attempt a day. A waiting scope is left out of
the passes with fixed limits, so it no longer takes a slot from scopes that can make progress.
A row is filed only for **news**: the first failure against a given receipt and deployment, or
an error different from the last. A delivery that lands, or a changed version, clears it and
tries again at once.

The same instinct fixed an accounting bug in the intent drain. The pass's second drain re-ran
every intent the first had left pending, and both counted toward the attempt ceiling, so a
flaky intent was given up after about twelve hours instead of about a day. Each intent is now
counted once per pass.

## Reaping: the part that is not automatic

This is the mechanism the reference mentions in a single clause, and it deserves the space.

**Cloudflare never garbage-collects a Durable Object.** An archived scope's bytes persist
forever unless something explicitly wipes them. There is no platform-level cleanup to
inherit, and "we archived it" is not the same sentence as "it is gone".

So the platform sweep can do it — and it is **opt-in**:

```ts
runPlatformSweep(host, {
  reapArchivedAfterDays: 90,   // UNSET ⇒ the phase is skipped entirely
  reapDeletingAfterDays: 30,   // same, for tenants
});
```

Unset, the phase does not run. The reap is irreversible, so a deployment must **name a
retention window** before the sweep will ever destroy anything. The default is to keep the
bytes and let a human decide.

Three details you will meet in practice:

- A scope with a **null `archivedAt`** — archived before that column shipped — has no
  knowable age and is **never** auto-reaped. It must be reaped by hand.
- `reapScope` re-checks the `archived` status below the seam, so a row that changed
  underneath fails closed there rather than being reaped on stale information.
- The retention reap **forces past the bound-hostname guard**. That guard exists to stop an
  interactive per-scope mistake; a retention policy on an already-archived scope is a
  deliberate decision, not a slip. The names it forces past are released, each one audited.

The tenant reap composes the same seam: for each of the tenant's non-reaped scopes, archive
if needed, then reap, then clear the tenant's PII and config directory rows. The tenant row
survives as a **tombstone** — audit history, and a burned slug — and the admin log is kept
whole, because it is the compliance witness and is never swept.

What ends up gone: the storage. What remains: the fact that it existed, who ended it, and
when.

## Node, for completeness

Self-hosting on Node, neither DO exists. A server calls `startPlatformSweeper` at boot and
gets the same pass on an interval. The unit of work is identical — `runPlatformSweep` is
kernel code that holds no timer of its own. Only the thing that fires it differs.

That separation is why the sweep is testable at all: a test calls `runPlatformSweep` directly
and asserts the report, with no clock involved.

## Reading the result

Both sweepers return a report rather than logging and forgetting. `retrying` and
`deadLettered` are the numbers a health surface should show; `errors` is per-unit, so one
failed connector reconciliation does not hide behind a green pass.

A caller that ignores those learns nothing, which is exactly the failure mode the older
silent drain had, and it is why the reports exist in the shape they do. The next chapter is
about the reading.

---

**Next:** [Seeing what happened →](/book/12-seeing-what-happened)
