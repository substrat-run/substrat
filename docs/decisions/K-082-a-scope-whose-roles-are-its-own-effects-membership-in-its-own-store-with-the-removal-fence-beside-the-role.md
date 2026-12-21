---
id: K-82
date: 2026-12-17
layer: kernel
title: "A scope whose roles are its own effects membership in its own store, with the removal fence beside the role"
status: accepted
aliases: []
amends: ["K-22"]
tracking: ["#1343"]
---

# K-82 — A scope whose roles are its own effects membership in its own store, with the removal fence beside the role

> **Proposed 2026-12-17, ratified 2026-12-17.** The owner decided on 2026-12-17 that the dashboard's
> later permission writes are made in the dashboard scope itself, by a scope-level membership executor,
> asked for this record before any of its code
> ([dashboard-control-plane-retirement.md](../briefs/dashboard-control-plane-retirement.md), phase 2b),
> and answered its three questions as recommended the same day. What is built is in
> [target-architecture.md](../target-architecture.md), and only there.

**The membership executor gains a second level, `scope`, for a scope whose roles are its own.** K-22
put membership in the directory and refused it in the scope, because membership there is a
tenant-wide fact and the scope would hold one of N copies of it. Some scopes' roles are not tenant-wide
facts: the dashboard's role definitions, its members' tuples and its two entitlements decide only
inside the dashboard scope, and as tenant rows the control plane's host would project them into every
app scope of the team. For such a scope, there is exactly one copy, and it is the scope's. A host may
mount the executor at `level: 'scope'` for it, and the executor then effects `member.add-requested` and
`member.remove-requested` in that scope's own store instead of the directory.

**The scope is the one the request was emitted in, and no other.** A request names no scope; the
executor writes where the emitting operation ran. A module cannot point it at another scope, and a
scope whose roles the tenant projects refuses a scope-level mount: two writers of one role would be
the hazard K-22 rejected.

**One scope task holds the fence, the bound, the role and its trail.** An add reads the person's
removal fence, asks the inviter's bound (K-21's set comparison, at the scope node, as
`assignScopeRoleBounded` asks it) and writes the role, in one task of the scope's object. A removal
asks the remover's bound, takes every scope role the person holds (`revokeScopeRolesBounded`'s rule)
and raises the fence, in one task too, and a removal that took nothing still raises it. Today the
executor refuses a scope level because the role would sit in the scope while the fence sits in the
directory, so an add could always land between a removal's two writes. With both in the scope's own
store, that interleave cannot happen.

**Every door that takes a scope role raises the fence, not only the executor's.** At tenant level
today any removal raises it, staff's and one that took nothing included. At a scope with a scope-level
mount, the same holds for every door that takes a scope role away, in the same task as the write: the
executor's removal, `HostAdmin.unassignRole` at the scope node, `revokeScopeRolesBounded`,
`changeScopeRoleBounded` for the role it takes, and so the dashboard's leaving and team deletion, which
reach one of them. Otherwise an add still retrying, or held, when such a removal lands would be written
after it, and the access would come back.

**Every write of a scope role there records a scope event, and its id is the position.** At a scope
with a scope-level mount, each door that gives or takes a scope role (the executor's add and removal,
and every door above, the bounded doors included, though today they write nothing but the tuple)
records, in the same task, a scope event on the person's `membership` entity. The fence a removal
raises, and the position a copy carries, are that event's id from the scope's own event-id mint. They
are never an id from the process-wide `ulid()`, from an admin-log row or from any other mint, since
only the scope's event ids are floored at its highest one and so ordered against the add's request.

**Removal wins by position, never by time.** The fence holds a position in the scope's own event
order: the id of the scope event the removal recorded (above). The scope mints those ids floored at its highest
one, so they only grow, across restarts of the object and steps of its wall clock alike (#1335). An
add is refused when the person's fence is at a later position than its own request event, and lands
when the fence is earlier. Two ids are never equal, so there is no tie, and no clock is compared, so
the five-minute skew the tenant level keeps for two unordered clocks (`MEMBERSHIP_REMOVAL_SKEW_MS`)
has nothing to absorb here and is not applied. Someone removed and invited again a minute later
joins.

**While a switch keeps the old store as the rollback target, the old store copies the scope's
decision and never re-decides it.** A host moving to a scope-level mount behind a switch (the
dashboard's phase 2b) also writes the local directory, so that switching off finds it current. That
second write is a copy of state, not a replay of the request: once a scope-level add or removal
commits, the same delivery copies the person's scope roles into the directory, stamped with the
person's position, the id of the latest scope event recorded on their `membership` entity, and the directory
applies a copy only when its position is later than the one it holds. It asks no bound and applies no fence or skew, since the scope has decided, so a re-invite
within five minutes of a removal is kept on switch-off, and a stale copy arriving after a newer one
changes nothing. The scope event every door records (above) is also its copy request, so no door's write goes uncopied. **A delivery is journaled as delivered only once its copy has landed**; until then the executor
retries it, the scope half being idempotent and the fence it raised being the removal's own event id,
so a retry raises the same fence. What switching off then guarantees: the directory decides as the
scope last decided for every person, once no scope-level delivery is pending or dead-lettered. The
switch-off step reads that list first and does not proceed while it holds anything, and a
dead-lettered copy is repaired before it does. The two stores are never one unit, which is the K-22
hazard; this rule is what keeps it from undoing a removal.

**The rest of the executor holds unchanged.** A refusal is terminal and journaled, a delivered event
never reaches its handler again, every write is idempotent, the inviter and remover are the kernel's
stamped actors, and one invitation admits one join. A role carrying a key reserved to a system
principal is refused at every door, as #2430 and #2447 decided. One answer is not a refusal: a scope
that says its roles are not its own, to a host that says they are, has decided nothing about the person.
The two disagree only while a switch between the levels rolls out, so the request is retried, at whichever
level the host that retries it mounts, and dead-letters only if the scope keeps answering so.

**What the executor does not write.** Role definitions and entitlements are constants of the host's
code: the host seats them in its scope when it provisions the scope and again when its code changes,
through the scope's own role door, which judges reserved keys. The first owner's seat is made by the
host at provisioning through a person's door, as today. An org is a directory record, so `orgs: 'join'`
is refused at scope level. The person's identity link belongs to the team's record in the tenant's
directory (K-68) and is written there. A person with a link and no role in the scope holds nothing in
it.

## Why

**The dashboard's permission rows must not become tenant rows.** As rows in the shared tenant, the
dashboard's role definitions and tuples would be projected into every app scope the team runs, and
`invites` is the invites module's own entitlement key, so it would entitle that module in the team's
apps. The owner decided on 2026-12-17 that they stay with the dashboard scope.

**Once they stay there, the writes must go there too.** The dashboard's local directory is to be
retired (K-68). After its binding is removed, the owner seat, an invite accepted, a member removed or
leaving and a role reconcile would have nowhere to land. Writing them where they are read keeps one
store for each fact.

**The kernel already has the atomic half.** The bounded scope doors (`assignScopeRoleBounded`,
`changeScopeRoleBounded`, `revokeScopeRolesBounded`) each check and write in one scope task. What was
missing is the fence beside them, and the executor's journal, retries and refusal reports in front of
them. This record adds the first and reuses the second.

## Alternatives rejected

- **Tenant-level rows in the shared directory.** They are projected into every app scope of the team
  (above).
- **Keep the local directory as a store for these rows alone.** The owner chose against it on
  2026-12-17: the binding and the class would stay, and K-68's retirement would stop half done.
- **The role in the scope, the fence in a directory.** That is the interleave the executor refuses
  today.
- **The module grants the role itself, with `ctx.grant`.** A membership is a role at the scope node,
  not a grant on one entity, and `ctx.grant` requires an entity. The executor also keeps the trail and
  the retry that a module's own transaction does not have.

## What it changes in the build

- The kernel: `MembershipExecutorOptions.level` admits `'scope'`. The executor resolves the scope from
  the delivery's own scope, and reads and raises a removal fence held in that scope's store, beside its
  tuples. The fence is a new spine table in the scope, so the pull request that adds it is a migration
  checkpoint. At such a scope, every write of a scope role, the bounded doors' included, records a
  scope event on the person's `membership` entity in its task. For a host still writing its old store, the directory gains a copy write that applies a
  person's scope roles only when their position is later, asking no bound and applying no fence.
- Both hosts: a scope-level add and removal each run as one task of the scope's object; every door
  that takes a scope role at a scope with a scope-level mount raises the person's fence in its task; a scope-level
  mount on a scope whose roles the tenant projects is refused at registration.
- The dashboard: `registerDashboardMembership` mounts at scope level behind phase 2b's switch, which is
  off by default. While it is on, each decision is copied into the local directory under the rule
  above, so switching it off decides as the scope last decided once no delivery is pending. That pull
  request is a permission checkpoint.
- A contract suite both adapters run: an add requested before a removal and delivered after it is
  refused; an add requested after the removal lands, at once, with no skew (Q1); a removal outside the
  seam (each door above, and one that took nothing) wins over a pending add; a removal whose copy
  failed stays pending, and once its retry lands, switching off leaves the person without the role; a
  re-invite within five minutes of a removal is kept on switch-off; a removal made after the object
  restarted with its clock behind still refuses an add requested before it, through each door,
  `revokeScopeRolesBounded` and `changeScopeRoleBounded` included, and an add requested in
  the same millisecond after a removal lands; a stale copy after a newer one
  changes nothing; and a scope-level mount on a projected scope is refused.

## Questions the owner answered

The owner answered all three on 2026-12-17, each as recommended.

| | Question | Answer |
|---|---|---|
| Q1 | Does a removal at scope level drop the five-minute skew, so someone removed can be invited back at once? | Yes. The fence and the request are positions in one scope's event order, which only grows, so no clock is compared; an add requested after a removal lands at once |
| Q2 | Where are a scope-level write's admin rows kept: in the scope, beside the role, or in the tenant's directory, as the tenant level keeps them? | In the scope, beside the role, written in the same task, with the same `actor`, `onBehalfOf` and `causedBy` |
| Q3 | Which scopes may mount it? | Only a scope whose roles its own host declares, which is the dashboard's today. Another host opts in by declaring its roles its own |
