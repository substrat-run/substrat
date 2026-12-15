# Moving an existing scope into a facet: the spike

Evidence for the §7 row of [target-architecture.md](../../docs/target-architecture.md) "Existing scopes'
data moves into facet storage, in stages", whose order is written in
[scope-facets.md](../../docs/architecture/scope-facets.md) §6 steps 4 to 6 and had never run. This file keeps
only the findings (D-82). The experiment code ran from commit `e8deca8f0` on the branch
`ao/substrat-704/facet-move-experiment` (with `d1d718020` on top, which only lets its log lines reach the CI log),
in CI run [47701565433](https://github.com/substrat-run/substrat/actions/runs/47701565433), job
[146246558427](https://github.com/substrat-run/substrat/actions/runs/47701565433/job/146246558427), through the
throwaway PR [#4047](https://github.com/substrat-run/substrat/pull/4047), closed unmerged. **What was run** below
says what it did.

## The answer

**The copy and the check work. The order breaks at step 5 and is wrong in one word at step 6.**

- **Steps 4 and the check hold.** The platform's paged copy with a capture (#2450) moves an object-form scope
  into a supervisor's facet under the same scope id, catches up a write made while the pages were read, and
  the load lands in the facet. Row counts per table and the newest outbox id agree, the moved scope reads and
  writes in the facet, and the supervisor's own storage holds only its marker table.
- **Step 5 breaks: there is no "kept, read-only" object.** After the check passed and the route had moved, a
  write that still reached the old object was **accepted**. The old object then held a row the facet did not
  (outbox 4 against 3, notes 4 against 3). No state of a scope object refuses writes and keeps its rows. The
  one state that refuses writes is the carry's tombstone (#1722, `wipeCarried`), and it removes the rows.
- **Step 6 works, but not "into a fresh scope object".** The host names a scope's object by its scope id
  (`idFromName`, `CloudflareScopeHost.scopeStub`), so under the object form's class the only object a scope
  can have is the one it moved out of. The copy run backwards lands in that object and replaces what it held,
  with no fence. A rollback into a tombstoned old object lands too. Wiping the facet's copy through the
  supervisor afterwards also works, and it then refuses writes.

## What was run

The scope-facets fixture in `packages/adapter-cloudflare`, CI's test shard (Ubuntu, `@cloudflare/vitest-plugin`,
the fixture's compatibility date 2026-07-01), on 2026-12-06. The fixture script got a second scope class, the
object form (`defineScopeDO` over the fixture app), bound as its own namespace beside the supervisor. The two
namespaces stood in for the per-scope record of which class serves a scope (§6 step 3, not built): the same
scope id names one object in each. One suite drove the platform's own calls through `CloudflareScopeHost`, as
the control plane drives a carry. The scope held two notes and one pending platform intent. Every claim of the
order was a soft assertion and every observation a logged line, so one run reported every step. The other 57
tests of the scope-facets suites passed with the added class.

| Step of §6 | What the suite did | Result |
| --- | --- | --- |
| 4, copy | Pages with a capture from the object form, staged into the supervisor; a write to the object form between the pages and the catch-up; one catch-up batch, final; the load from the stage with the tenant, the source scope and the role repair | Lands: 35 tables, roles projected. The mid-copy write arrives |
| 4, check | Per-table row counts and the newest outbox id, both sides exported | Equal on every table |
| 4, after | A read and a write through the supervisor | Reads 3 notes, takes the write; the supervisor's storage is its marker table alone |
| 5, kept read-only | A write sent to the old object after the route moved | **Accepted.** Old object 4 notes, facet 3 |
| 5, the tombstone | `wipeCarried` fenced on the copy's load stamp and final revision | Refused, correctly: the stale write moved the revision. The old object is marked a kept copy |
| 5, again | The same wipe with no revision fence | Refused: already a kept copy. **A kept copy still takes writes** (a further write was accepted) |
| 6, rollback | The facet takes a write; the copy run from the supervisor back into the object form's object for the same id | Lands, replacing the old rows; 4 notes; counts and newest outbox id agree |
| 6, fresh object | Is there another object-form object for this scope? | No: the object's id is a function of the scope id |
| 6, retire the facet | `wipeCarried` through the supervisor, fenced on the copy-back's revision | Wiped; the facet then refuses writes |
| 6, into a tombstone | A second scope moved, its old object tombstoned, then the copy back | Lands; 3 notes |

Also seen, not claims of the order:

- **Pending work travels unsettled.** A load settles pending work (intents, retries, job runs) only when the
  destination's scope id differs from the source's (`settleCopiedWork`). A move keeps the id, so the pending
  intent was `pending` in the facet, which is right, and stayed `pending` in the old object too. Neither side
  had an alarm armed in this fixture (no schedules, no control plane), so whether the old object would run it
  was not shown. A route back to the old object without a copy would run it again.
- **The supervisor's erasure guard goes with the load.** Before the load the marker held `broker_guard`; after
  it, not. A moved scope is "one that took in other data", so a person's erasure there is refused until a kick
  confirms the broker's environment (scope-facets.md §7).
- **The tenant is pinned by the first operation, not by the load.** The marker named the tenant only after the
  first invoke through the supervisor.
- **A tombstoned facet's refusal reads as a migration failure**: `migration failed for @fixture/facets@0001-init
  — scope fails closed: this copy of the scope was carried to another script and wiped (#1722)`. The cause is in
  the text, but a caller reading the code sees a migration.

Not run: the copy started from the scope's own wake (K-69's lazy fleet change, step 4's trigger); live sockets
held by the old object; a scope with schedules or a delivery broker, so neither side's wake; anything deployed.

## The corrected order

The RFC's decision text is unchanged. This is the order the run supports, for the next revision of §6.

4. **Copy** by the paged copy with a capture into the supervisor's class, same scope id, then the catch-up
   batches until the final one. Keep its load stamp and the final batch's revision.
5. **Check** row counts per table and the newest outbox id, as written.
6. **Tombstone the source, fenced**, before anything routes: `wipeCarried` with the load stamp and the final
   revision. It refuses if any write landed after the final batch. On a refusal, the old object is a kept
   copy: release its marker (`releaseKeptCopy`) and start again at 4, whose load replaces the facet's rows.
   A refused wipe does not stop writes, so nothing may route to the facet until a wipe has succeeded. The
   run showed the fence refusing on the source and succeeding on the facet's side (step 6 of the table);
   a fenced wipe succeeding on an object-form source is the one link of this order not run.
7. **Move the route.** From the wipe until here, a request that still reaches the old object is refused with
   "routed before the move", never lost.
8. **Keep a retained copy only as a snapshot**, if the wave wants one before acceptance: a copy into a sibling
   scope taken before step 6, not the old object, which the tombstone empties.

Rollback, the same steps the other way: copy from the supervisor into **the scope's own object-form object**
(tombstoned by step 6, or holding stale rows the copy replaces), check, tombstone the facet's copy fenced on
the copy-back's revision, then move the route back.

Two things the corrected order still needs that are not built:

- **A per-scope record of the class**, read by every caller that addresses a scope (§6 step 3). The run shows
  it can be a class choice alone: the object name stays the scope id. That needs the supervisor exported under
  a **class name of its own** beside `ScopeDO`, where §6 steps 1 and 2 export it under the same name for an app
  with fresh scopes only.
- **A read-only state that keeps the rows**, if the old object is to stay as the order wanted. Nothing has one.
