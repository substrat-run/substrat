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
   onto the release, **only where `PEOPLE_BINDING_BACKFILL=on`**, the backfill's own switch. There the
   answer lists what it bound (`peopleBindings.bound`). Where the switch is off, the promote writes
   nothing: its answer says `dryRun: true` and lists what it would bind (`peopleBindings.wouldBind`).
   Either way it lists the installs whose tenant must still choose (`peopleBindings.choiceNeeded`),
   and `substrat promote` prints all of it, saying when nothing was bound.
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

**Clear** is `0 are not current`: every install that takes its people from a master already holds a
binding that records it. Otherwise each line is an install whose calls to its master are refused:

- `would-mark` and `would-bind` the platform can settle itself. Set `PEOPLE_BINDING_BACKFILL=on` in the
  control plane's variables, deploy, run the same calls with `"dryRun": false` (following
  `nextCursor`, retrying a `failed` line), and read again.
- `undecided` is the tenant's to settle on the peers panel: several installs of the master
  (`ambiguous`), none (`not-installed`), or one that went away (`bound-unavailable`). Staff do not choose
  for them. Either every one is settled, or the owner accepts, by name, that those installs' calls to
  their master are refused.

The dry run lists primary, parentless installs, which are what a call to the master comes from.

**Leave `PEOPLE_BINDING_BACKFILL=on` once it is set.** Off, a promote onto a release that
takes its people from a master binds nothing, so an install that gains a master by an update is refused
until its tenant chooses, even where the platform could have bound its one install.

**Watch**: a refused call answers `master-unbound` on the router and in the drain, naming the
app and its master. There is no switch to take it back: the way back is a release that restores the
answer by name.
