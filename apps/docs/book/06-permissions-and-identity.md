---
description: "Authentication is a seam; authorization is kernel-owned. Permission keys, roles at nodes, entity-narrowed grants, the fixed four-rule tuple algebra, and why a check never leaves the scope."
---

# 6. Permissions and identity

Two questions that look like one and are not.

**Authentication** asks who someone is. It happens at the edge, it involves an issuer, and
Substrat has an opinion about none of it beyond the shape of the seam.

**Authorization** asks what they may do. It is kernel-owned, it is enforcement input, and
it is never delegated to an auth provider — because an authorization model that lives in
your identity vendor is a model you cannot reason about, version, diff, or take with you.

## Authenticate: the neutral seam

An app is an OIDC relying party. Sign-in is a redirect to an issuer and back; the
app runs no credential store, holds no passwords, and implements no reset flow.

What comes back is a `sub` — a subject identifier from the issuer. That is not yet
anything. The per-tenant identity directory maps `sub` → `PrincipalId`, and a `sub` with
no mapping is a person who has authenticated perfectly and may do **nothing**. The two
halves are genuinely independent: proving who you are gets you no authority at all.

The mapping is made at the app's door (chapter 3), in one of a few ways: the owner
takes the owner seat, an invited person is admitted by the address the issuer verified, or a
plugin asks the app that owns its people (chapter 8). Only once the door has a principal does
the app's own join run, on that person's first arrival; a join gives a principal its
record and shapes, it does not map a login. None of this happens inside an operation, and none
of it is decided by an address the caller typed.

Every demo app in the repo is OIDC-only, and the local development story is a real
OIDC provider (`@substrat-run/dev-issuer`) whose only shortcut is that `/authorize` lists
names instead of asking for a password. So the local login *is* the production round-trip,
and changing issuer is a change of `OIDC_ISSUER` rather than a change of code. There is no
dev-auth branch to diverge.

[Authentication & identity](/concepts/identity) is the detail — issuers, adapters, first-login
sync, and the owner-claim flow for a freshly provisioned instance.

## Authorize: three authored things

Humans, and agents under review, write exactly three kinds of thing.

**Permission keys** — module-namespaced strings, declared in the manifest with
human-readable descriptions:

```
workorder:create   Create work orders
workorder:report   Start work, report time and material
invoicing:export   Export an invoice basis (makes it immutable)
```

**Roles at nodes** — a role bundles permissions; an assignment binds a principal to a role
**at a node of the tenancy tree** (the tenant root, or one scope), inheriting downward.

```ts
host.admin.assignRole({
  principalId: tech,
  roleKey: 'technician',
  node: { tenantId, scopeId: stockholmBranch },  // scopeId: null = whole tenant
});
```

**Capability grants** — one permission, one node, optionally narrowed to **one entity** and
its declared descendants, optionally time-boxed:

```ts
host.admin.grant({
  principalId: portalCustomer,
  permission: 'workorder:read',
  node: { tenantId, scopeId: branch },
  entity: { entityType: 'facility', entityId: theirBuilding },
  expiresAt: nextMonth,
  grantedBy: adminPrincipal,
});
```

An app that declares scope types (chapter 2) also says which roles each type holds. A role a
type does not hold is refused at every door that seats a role in a scope of that type, so a
patient role cannot be given out in a clinic's home scope. A type can name the role its owner is
seated in, and provisioning and the owner hand-over seat that one on a scope of that type.

Entity-narrowed grants are how a customer, a board member or a subcontractor sees only
*their* things inside a shared scope. A grant can also target an organization, and members
reach it through membership.

That is the entire *administrative* surface, and there is no fourth kind of thing to
author. What arrives later in this chapter is not a fourth kind but a fourth *author*: a
user sharing one record from inside an operation, which mints a capability grant of exactly
the shape above.

## How a check is answered

<PermissionPipeline />

Internally the checker compiles those three things into relationship tuples
(`subject → relation → object`) and evaluates with a **fixed four-rule algebra**:

1. **Role expansion** — principal has role, role carries permission.
2. **Tenancy-tree inheritance** — a permission at a node flows down to child scopes.
3. **Entity parent edges** — declared in manifests (`workorder → facility`) and written at
   runtime by `ctx.link`; entity-narrowed grants flow along them, depth-capped.
4. **Org membership** — grants to an organization reach its members.

No negation. No configurable rewrite rules. Apps never see or author tuples.

One thing sits outside the algebra and above it. A call another app makes **as a person**
carries a delegation, and the delegated keys are a ceiling applied to every decision: the
checker answers as usual, and then refuses anything the delegation does not list. It cannot
widen what the person holds. Chapter 8 follows where that call comes from.

The fixed algebra is the point. A policy language rich enough to express anything is rich
enough to express a policy nobody can predict the behaviour of, and "why can this person
see this?" stops having an answer. Four rules have an answer, always.

## The check does not leave the scope

This is the design decision with the widest consequences, so it is worth stating plainly.

Scope and entity tuples (rules 2 and 3) live in the scope's own database and evaluate
inside its serialization domain. Tenant-level facts — role definitions, role assignments,
tenant grants, org membership (rules 1 and 4) — are tenant-wide, so the control-plane
directory is their authority.

Which directory is changing. The one object that holds every tenant's rows is splitting into a
small global registry and **one directory object per tenant**. Roles, memberships, grants,
entitlements, identity links and connections are already mirrored into each tenant's own object,
backfilled and compared, and a tenant can be cut over to read and write them there first. Every
one of those steps is behind a switch that is off by default, and a cut-over is refused for a
tenant whose comparison never read the tables it would freeze. Until a tenant is cut over, the
shared directory is the authority, and nothing about how a check is answered changes either way.

But **the checker never reads the directory on a request.** The control plane *projects*
those facts into scope-local tables (`_substrat_roles`, `_substrat_tenant_tuples`) at
**write** time, and the checker reads the projection exactly as it reads scope tuples.

> The control plane is a **write-time authority that projects into scopes**. It is never a
> read-time dependency on the request path.

Cost moves from the read path (every request) to the write path (rare role and grant
changes), which is the correct direction for a read-heavy multi-tenant system. And it is
what makes a scope genuinely isolated: an app can run as its own Worker with **no
control-plane binding at all**, which is the shape a customer-pushed app ships in.

The consistency consequence is small and one-directional. Scope-level grants and roles stay
synchronous and immediately consistent — the checker runs in the scope's own serialization
domain, so there is no "did my write land" question. Only *tenant-level* changes are
eventually consistent across a tenant's scopes, bounded by the write-time fan-out and a
reconciliation sweep.

And the failure direction is safe: **an absent or empty projection is a deny**, byte for
byte the normal deny path. Missing data can only ever remove authority, never grant it.

## Keys only the platform may hold

Some keys are not a person's to hold. A published module's own scheduled work runs as a system
principal, and the assistant published module's `assistant:run` is what lets a run write the assistant's
side of a conversation. If a person could hold it, they could append events to their own
thread that the record then attributes to the assistant.

That used to be a line in a lint tool's table. It is now a fact the key declares about
itself, `holder: 'system'` on its manifest entry, and one module marking a key is enough,
so an app cannot lift a published module's reservation by declaring the same key again. Because
it is a declaration, it can be enforced everywhere a key could be handed out:

- **`substrat push`** refuses a role, an entity-grant shape or an owner grant carrying a
  reserved key, before anything is uploaded, and the control plane refuses it again from the
  registry it received rather than trusting the client that built it.
- **The scope host** refuses at run time, from the modules it actually registers: every door
  a person's role goes through, every raw grant, `ctx.grant` whoever calls it, a connection
  grant (a connection acts for an outside provider, so it is judged like a person), and a
  role the host defines or seats itself.
- **A role may be declared system-held.** That is the one shape allowed to carry a reserved
  key, and a person's door refuses to seat it. A role is stored with its holder, so it reads
  back as what it was defined to be.

Nothing already seated is revoked. `PERMISSIONS.md` gains a column marking each reserved
key, so dropping a reservation shows as a line in the reviewed diff. The host also now takes
the `permissions` value the app declares and **refuses to register a module that value
leaves out**, which closes the gap where the list a reviewer read was not the list the host
ran.

## Revocation tombstones

Access is withdrawn by **tombstoning** a tuple: it keeps its row, gains a `revokedAt`, and
the checker's walk skips it. Nothing deletes a tuple, ever.

A tuple that once granted access is the evidence of *why* an access was allowed. Deleting
it destroys the audit trail exactly where it is most needed — a deleted row can show
neither that access was revoked nor that it was ever granted.

"Ever" means for as long as the scope does. Reaping is the one thing that takes a tuple
away, because reaping takes the whole database the projection lives in; what outlives it is
the admin log, which is never swept (chapter 13).

Liveness is therefore one predicate applied identically everywhere: a tuple grants only
while it is **unexpired and unrevoked**. Expiry and revocation are siblings, not separate
mechanisms.

## Decisions carry proof

```ts
type Decision =
  | { allowed: true; proof: RelationTuple[] }   // the chain that granted access
  | { allowed: false; checked: PermissionKey; node: Node };
```

An allow **always** carries the chain that produced it. An unexplained allow is
unrepresentable — which is a strong statement, and it is what makes three features possible
rather than aspirational: **explain** ("why does this user see this?"), **view-as-user**
(render any screen as any principal, with real decisions), and the human-readable
**permission diff** that the merge checkpoint reads.

The proof also travels. When an operation emits, the kernel stamps onto the envelope which
permissions it checked and passed, and — when the allow came through a capability grant
rather than a role — a reference to the granting tuple. `explain` can re-derive the chain
later, but it cannot recover *which* grant was consulted at write time once the tuples have
moved since. That pointer is what the envelope keeps, so a mutation carries its own proof
of authority.

## Denials are recorded

An allow leaves its trace on the event it authorized. A denial has no event to ride, so it
is captured on its own: a row in the scope-local `_substrat_denials` table with the actor,
the permission, the node, the operation, the impersonation session, and the time.

This is the one moment where an actor's intent and the permission model visibly disagree,
and no other log witnesses it — the admin log records changes, the outbox records *allowed*
mutations.

The mechanical detail from chapter 3 matters here: because a denial rolls its operation
back, the row is written **after** the rollback, as its own write. Only an *enforced* denial
is recorded — one that went through `assertAllowed` and therefore carries the checked key
and node. A module's own hand-thrown `PermissionDenied` is its policy, carries no key, and
is left alone.

## Sharing at runtime

Everything above is administrative. The same capability grant has a second author, and it
is the user rather than the admin: **`ctx.grant` and `ctx.revoke`**, called from inside an
operation.

```ts
await ctx.grant(theirPrincipal, 'todo:read', { entityType: 'list', entityId: listId });
await ctx.revoke(theirPrincipal, 'todo:read', { entityType: 'list', entityId: listId });
```

Both are entity-required and **delegating** — the caller's own decision on that entity is
re-checked, so you cannot share what you cannot see. Both are transactional with the
operation: if it rolls back, so does the share.

This is the primitive for "share this record with a person", and neither alternative is it.
A `ctx.link` edge can be moved (`ctx.relink`) but never removed, so it is not a revoke. Org membership is revocable but
coarse — a whole org, not one record — and minting an org per domain row to obtain a revoke
is a known anti-pattern with an issue number attached to it.

`demos/todo/src/module.ts` shows both in one line each, and is worth reading before you
design any sharing feature.

The same demo shows the rule's sharpest consequence. Sharing a list with an address that has
not joined yet records an invitation and queues a mail in one transaction. When that person
joins, a **consumer** of the join event turns their open invitations into shares. It has to be
a consumer rather than the join handler, because `ctx.grant` delegates: the person arriving
holds nothing on the list, so they cannot grant themselves in. The consumer runs as a system
actor, and the invitation the owner wrote is its authority.

## Sharing by link: authority held by a secret

Sharing with a named principal and sharing with whoever holds a link are different
grants. A **capability** is the second: a secret names an entity subtree, a set of
permissions and an expiry. The platform stores its hash. Exchanging the secret yields
a capability session, and the checker records the capability as the actor.

The minter's own access bounds the link on **every use**. If the minter loses access,
the link loses it too. A sibling record, an undeclared key or a scope-wide check stays
out of reach. Revocation is checked again on the next invocation, even for a session
created before the revoke. Capability-backed attachment reads use the same entity check;
uploads and removals through a share link are refused.

The secret travels in the URL fragment. Fetching the page does not send that fragment
to a server or spend the link, which matters when mail scanners fetch invitations.
Use the capability surface rather than putting a privileged API token in a URL.

A capability has three modes. **`act`** lets the holder act on the subtree, as above.
**`become`** establishes the authenticated person's own membership or binds them to their own
record, which is what an invite is, and is not delegation of the inviter's access to somebody
else's record. **`bind`** binds a named member who is already in the scope to a record, when
their own session presents it, and is revoked in the same transaction as an unbind of that
record or the erasure of that member. The [permission reference](/concepts/permissions)
covers each mode's limits.

**A member invite no longer needs a link at all.** It is filed in the tenant's identity
directory under its scope with the address it names, and the door admits the person whose
issuer verified that address (chapter 3), with the same judgements a link's exchange makes:
expiry, withdrawal, single use, and the invited principal's holdings unchanged since it was
written. It expires after 14 days unless the app opts out. Wherever an address decides
identity or invite access, the issuer must assert `email_verified: true`, and a link that
names an address opens only for a session whose issuer verified that same address. That
refuses more than it used to, on purpose: without it, anyone could sign up unverified and use
a forwarded link.

## Permission shapes evolve with existing users

Consider a customer portal: every person gets a declared set of keys on their own
customer record. Giving those keys only when the person joins leaves existing users
behind when a later release adds one.

An **entity-grant shape** records that the person is a holder of the declared set.
Provision, reconcile and listed promote top up existing holders in bounded, resumable
passes. An independently revoked key stays revoked: reconciliation does not overwrite
its tombstone. Removing a key from the declaration leaves existing grants in place;
explicitly **retiring** it removes it from holders. The permission diff shows that
difference before deployment.

A shape-protected key must reach its record through that record's grant. An ancestor's
grant cannot accidentally carry it into every customer's record below. This closes the
gap between “everyone has a customer record” and “everyone can read every customer.”

App-to-app authority is a third case. A peer is an app identity, with the receiving
app's declared grants; it does not inherit a person's session. Chapter 8 walks that
boundary and its off switch, and the newer case beside it: one app calling another as the
signed-in person.

## The permission checkpoint

New permission keys and role definitions are one of the two things an agent may never
self-approve. The mechanism: each app exports `MODULES` and `ROLES` from its seed,
`pnpm lint:permissions` renders `demos/*/PERMISSIONS.md` from those same objects, the file
is checked in, and CI re-emits with `--check`.

So a widened role cannot merge without appearing in the PR diff as a table of key →
description → which roles hold it. The file has grown to cover every way authority is handed
out, not only roles: which key each operation checks, the keys reserved to a system
principal, the peers and delegations another app holds, the keys a provider connection
lands with, which entities accept upload links, the scope types with the roles and keys each one
holds, and the key each store operation is called under. CI going red is what makes the reading
unskippable; it is not itself the approval. A human reads the diff.

---

**Next:** [Published modules, apps, composition →](/book/07-engines-and-verticals)
