---
status: building
layer: plan
description: How an install of an app that takes its people from another is bound to one install of it, and the runbook for refusing unbound calls in production.
---

# The people-master binding, and how to switch on its refusal

> **Target architecture — this document describes today's shape.** The binding is written through
> today's peer binding, as the first half of the binding an install makes
> ([target §3 and §4](../target-architecture.md)). Whether each part is decided, and how much of it
> is built, is in [target-architecture.md](../target-architecture.md) and only there.

An app that takes its people from another (a dependent, [K-63](../decisions/K-063-a-tenant-s-people-are-owned-by-one-app-and-its-plugins-keep-the-master-s-answer-for-a-bounded-time.md))
asks that app, its master, who each person is. The tenant decides which install of the master it
asks. That choice is the dependent's peer binding for the master, recorded as the master's
(`peer_bindings.people`). With `PEOPLE_MASTER_BINDING=enforce` on the control plane, a dependent's
call to its master is refused (`master-unbound`) unless such a binding names it, on the router's
path and on a call the drain places.

## Who binds, and when

The rule is the same everywhere (`planPeopleBinding`, `packages/control-plane-api/src/people-binding.ts`):

- **The tenant's choice** binds the install it names: the install form's, a resume's, or the peers
  panel's.
- **Without a choice**, the platform binds only the tenant's one live install of the master, the one
  its calls reach today, and records a live binding the install already holds as the master's. It
  never replaces a binding, and it binds nothing when the tenant has several installs of the
  master, none, or a bound one that went away. Those are the tenant's to choose.

The platform applies that rule at three moments:

1. **An install, and its resume**: the `people` step.
2. **A promote** onto a release that takes its people from a master: each install the promote moved
   onto the release, **only where `PEOPLE_BINDING_BACKFILL=on`**, the backfill's own switch. There the
   answer lists what it bound (`peopleBindings.bound`). Where the switch is off, the promote writes
   nothing: its answer says `dryRun: true` and lists what it would bind (`peopleBindings.wouldBind`).
   Either way it lists the installs whose tenant must still choose (`peopleBindings.choiceNeeded`),
   and `substrat promote` prints all of it, saying when nothing was bound.
3. **The staff backfill**, `POST /people-bindings/backfill`, for installs made before the binding
   recorded the master.

An install that owes a choice shows it on its app page in the dashboard: the owner-seat card says
"choice needed" (or "not bound yet") and points at the peers panel below it.

## Runbook: before `PEOPLE_MASTER_BINDING=enforce` in production

The order is: dry run, switch, backfill, read back, enforce. The dry run comes first because it reads
without the switch, so nothing is written before the owner has read it. Do each step in its own deploy
or call. Nothing here changes a tenant's choice.

**Releasing the code does nothing in production.** Until step 2, the switch is off there: a promote
reads and answers what it would bind, and writes nothing; the backfill runs dry only.

1. **Dry run, every app, every page.** For each registered app, as staff:

   ```
   POST /people-bindings/backfill   {"vertical": "<slug>", "dryRun": true}
   ```

   and follow `nextCursor` until it is `null`. An app none of whose installs takes its people from
   another answers an empty list. Write down every line that is not `current`. The owner reads it
   before step 2.
2. **Switch**: `PEOPLE_BINDING_BACKFILL=on` in the production control plane's variables. From this
   deploy on, the backfill may write when asked, and a promote onto a release that takes its people
   from a master binds by the rule above, as the dry run showed it would.
3. **Backfill**: the calls of step 1 with `"dryRun": false`, following `nextCursor`. Retry a `failed`
   line; the admin log holds the reason. A promote's answer lists the same way what it bound, what
   `failed` and what it did `notTried` after a failure stopped it; promote again for those.
4. **Read back**: the dry run of step 1 again. It is clear when every line is `current` or
   `undecided`. Each `undecided` line is an install whose tenant must choose (`ambiguous`), install
   (`not-installed`) or choose again (`bound-unavailable`); the app's page shows it as owing a choice.
   The tenant settles it on the peers panel; staff do not choose for them. Either every one is settled,
   or the owner accepts, by name, that those installs' calls to their master are refused.
5. **Enforce**: `PEOPLE_MASTER_BINDING=enforce` in the production control plane's variables, alone in
   its deploy. Leave `PEOPLE_BINDING_BACKFILL=on` beside it.
6. **Watch**: a refused call answers `master-unbound` on the router and in the drain, naming the app
   and its master.

**A bad pair: `PEOPLE_MASTER_BINDING=enforce` with `PEOPLE_BINDING_BACKFILL` off.** There the
platform refuses an unbound call, but a promote binds nothing, so every install that gains a master by
an update is refused until its tenant chooses on the peers panel, even where the platform could have
bound its one install. Never switch the backfill off while enforce is on; to go back, take enforce off
first.

**Way back**: remove `PEOPLE_MASTER_BINDING` and deploy. Calls to a master are placed as before.
Enforcement writes nothing, so nothing needs undoing; the bindings the backfill and promotes wrote
stay, and are inert while the switch is off.
