---
status: building
layer: plan
description: How an install of an app that takes its people from another is bound to one install of it, why an unbound call is refused, and how to read whether an environment has a binding left to settle.
---

# The people-master binding, and the refusal of an unbound master

> **Target architecture — this document describes today's shape.** The binding is written through
> today's peer binding, as the first half of the binding an install makes
> ([target §3 and §4](../target-architecture.md)). Whether each part is decided, and how much of it
> is built, is in [target-architecture.md](../target-architecture.md) and only there.

An app that takes its people from another (a dependent, [K-63](../decisions/K-063-a-tenant-s-people-are-owned-by-one-app-and-its-plugins-keep-the-master-s-answer-for-a-bounded-time.md))
asks that app, its master, who each person is. The tenant decides which install of the master it
asks. That choice is the dependent's peer binding for the master, recorded as the master's
(`peer_bindings.people`). A dependent's call to its master is refused (`master-unbound`) unless such a
binding names it, on the router's path, from the routing read model, and on a call the drain places.
That is the only way to the master: there is no switch, and no answer by name to fall back to. A
directory whose read model published peer answers before this computes them again once, on its first
start after the release.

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
   onto the release, whatever `PEOPLE_BINDING_BACKFILL` says, as the install step does. The refusal
   has no switch, so a promote that ran dry would leave every install it moved refused until each
   tenant chose. Its answer lists what it bound (`peopleBindings.bound`) and the installs whose tenant
   must still choose (`peopleBindings.choiceNeeded`), and `substrat promote` prints both. A control
   plane from before this answered `dryRun: true` and `wouldBind` where the switch was off, and the CLI
   still reads that.
3. **The staff backfill**, `POST /people-bindings/backfill`, for installs made before the binding
   recorded the master.

An install that owes a choice shows it on its app page in the dashboard: the owner-seat card says
"choice needed" (or "not bound yet") and points at the peers panel below it.

## Reading whether anything is left to settle

Before the switch was removed, the refusal was already on in both hosted environments: in TEST from its
`wrangler.jsonc` (2026-12-23), and in production from 2026-12-24, set as a control-plane secret, which
this repository cannot show. A read-only dry run in production before the removal found nothing left to
mark, bind or decide, so the release that removed the switch starts no new refusal there.

To read an environment again, as staff signed in to its console, run this in the browser console. It
writes nothing: a backfill call with `dryRun: true` only plans, and one without it is refused (501) where
`PEOPLE_BINDING_BACKFILL` is not `on`.

```js
// In the browser console of the environment's console, signed in as rostered staff.
const ask = async (path, init) => {
  const r = await fetch('/api' + path, { credentials: 'include', ...init });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
const apps = [];
for (let cursor = null; ; ) {
  const page = await ask('/verticals' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
  apps.push(...page.entries.map((v) => v.slug));
  if (!(cursor = page.nextCursor)) break;
}
const lines = [];
for (const vertical of apps) {
  for (let cursor = null; ; ) {
    const page = await ask('/people-bindings/backfill', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ vertical, dryRun: true, ...(cursor ? { cursor } : {}) }),
    });
    lines.push(...page.installs.map((install) => ({ vertical, ...install })));
    if (!(cursor = page.nextCursor)) break;
  }
}
const open = lines.filter((l) => l.outcome !== 'current');
console.log(`${apps.length} apps; ${lines.length} installs take their people from a master; ${open.length} are not current`);
console.table(open);
```

**Clear** is `0 are not current`: every install the dry run lists already holds a binding that records
its master. Otherwise, by line:

- `would-mark` and `would-bind` are refused, and the platform can settle them itself. Set
  `PEOPLE_BINDING_BACKFILL=on` in the control plane's variables, deploy, run the same calls with
  `"dryRun": false` (following `nextCursor`, retrying a `failed` line), and read again.
- `undecided` / `ambiguous` (several installs of the master) is refused, and is the tenant's to settle
  on the peers panel. Staff do not choose for them.
- `undecided` / `not-installed` is refused with or without the binding: with no install of the master,
  a call by name reaches nothing either.
- `undecided` / `bound-unavailable` whose bound install went away is likewise refused with or without
  it. One whose bound install is a live **child** of the master, bound for a contract, is not: a call by
  name reached that child, and the binding refuses it. The tenant cannot settle it on the peers panel
  without losing the contract use, since an app holds one binding per app it calls. Check each
  `bound-unavailable` line's `targetScopeId`.

Either every refused line is settled, or the owner accepts, by name, that those installs' calls to their
master are refused.

**What the dry run cannot list.** It walks the live, primary, parentless installs whose running version
it can name, as they stand when it runs. The directory judges more callers than that, and refuses these
without the dry run showing them:

- a **child scope** that calls the master itself: the directory judges any caller in its own tenant
  under its own scope, and nothing binds a child;
- an install **suspended** when the dry run reads, refused once it is resumed;
- an install whose script is neither its app's serving one nor an earlier major's: the directory reads
  the serving version's master for it, while the backfill and the drain find no running version and
  skip it;
- anything installed or promoted after the read. An install binds at its `people` step and a promote at
  its own, so these are refused only where the tenant still owes a choice.

**The backfill switch** gates only `POST /people-bindings/backfill`'s writes. Install, resume, the peers
panel and a promote write without it.

**Watch**: a refused call answers `master-unbound` on the router, and `precondition_failed` in the
drain, naming the app and its master. A queued call refused in the drain settles `failed` for good: work
queued while an install was unbound is lost, not delayed until the tenant binds. If the drain cannot read
whether the target is the caller's master, the call stays `pending` and is tried again; that read runs
for every queued peer call, a caller with no master included.

**The way back** is per install: the tenant, or staff with the backfill switch on, binds the master.
That does not help an install whose binding names a contract child, nor a queued call already settled
`failed`. There is no runtime switch any more: otherwise, the way back is a release that restores the
answer by name. A revert of the release that removed the switch reads `PEOPLE_MASTER_BINDING` again
where the environment still sets it, so it stays enforcing until that value is removed as well.
