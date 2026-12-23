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
   onto the release. The promote's answer lists what it bound (`peopleBindings.bound`) and the
   installs whose tenant must still choose (`peopleBindings.choiceNeeded`); `substrat promote` prints
   both.
3. **The staff backfill**, `POST /people-bindings/backfill`, for installs made before the binding
   recorded the master.

An install that owes a choice shows it on its app page in the dashboard: the owner-seat card says
"choice needed" (or "not bound yet") and points at the peers panel below it.

## Runbook: before `PEOPLE_MASTER_BINDING=enforce` in production

Do each step in its own deploy, in this order. Nothing here changes a tenant's choice.

1. **The release that marks on promote is live.** The control plane and the dashboard in production
   run a release with the promote's people step. Without it, an app promoted after step 3 gains a
   master no binding records, and its installs are refused until someone runs the backfill again.
2. **Switch on the backfill's write**: `PEOPLE_BINDING_BACKFILL=on` in the production control plane's
   variables. A dry run needs no switch.
3. **Dry run, every app, every page.** For each registered app, as staff:

   ```
   POST /people-bindings/backfill   {"vertical": "<slug>", "dryRun": true}
   ```

   and follow `nextCursor` until it is `null`. An app none of whose installs takes its people from
   another answers an empty list. Write down every line that is not `current`.
4. **Write it**: the same calls with `"dryRun": false`, following `nextCursor`. Then the dry run of
   step 3 again. It is clear when every line is `current` or `undecided`. Retry a `failed` line; the
   admin log holds the reason.
5. **Settle every `undecided` line.** Each is an install whose tenant must choose (`ambiguous`), install
   (`not-installed`) or choose again (`bound-unavailable`). The tenant does it on the app's peers
   panel; staff do not choose for them. Either every one is settled, or the owner accepts, by name,
   that those installs' calls to their master are refused once enforcement is on.
6. **Switch on the refusal**: `PEOPLE_MASTER_BINDING=enforce` in the production control plane's
   variables, alone in its deploy.
7. **Watch**: a refused call answers `master-unbound` on the router and in the drain, naming the app
   and its master. An app page showing "choice needed" is the same install seen by its tenant.

**Way back**: remove `PEOPLE_MASTER_BINDING` and deploy. Calls to a master are placed as before.
Enforcement writes nothing, so nothing needs undoing; the bindings the backfill and promotes wrote
stay, and are inert while the switch is off.
