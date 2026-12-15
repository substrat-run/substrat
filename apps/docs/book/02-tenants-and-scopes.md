# 2. Tenants, scopes, and one database each

Everything in Substrat hangs off one structural decision, and it is the one to understand
first, because every later mechanism is shaped by it.

## Two levels, tree-shaped

A **tenant** is the business that pays you. A **scope** is one isolation domain inside
that business.

<TenancyTree />

What a scope *means* is your vocabulary, not the kernel's: a housing association for a property
manager, a branch for a chain, a client company for an agency, a brand for a publisher. Users
belong to the tenant, to a scope, or to several scopes with different roles in each.

This shape is in nearly every vertical B2B product, and it is close to impossible to
retrofit — which is why it is kernel-owned rather than a convention you follow. Two
details are worth knowing early:

- **Scope IDs are globally unique ULIDs**, not per-tenant counters. An event or an opaque
  reference never needs the tenant to disambiguate. But every kernel API still takes the
  pair `(tenantId, scopeId)` and cross-checks it — so a confused-deputy bug in calling
  code **fails closed** rather than resolving to somebody else's scope.
- **A scope has a type, fixed when it is provisioned.** Most apps' scopes are all alike, and an
  app that declares nothing gets one implicit type, `home`, holding every module, role and store.
  An app whose scopes are different things declares its types on the permission surface it
  already writes:

```ts
definePermissions({
  modules: [clinic, record],
  roles: [staff, administrator, patient, clinician],
  scopeTypes: [
    { name: 'home', modules: ['clinic'], roles: ['staff', 'administrator'], children: ['record'] },
    { name: 'record', modules: ['record'], roles: ['patient', 'clinician'], stores: ['GRAPH'], accepts: ['parent', 'direct'] },
  ],
});
```

Each type names its own modules, roles and stores, the types it may hold as children, and the
ways in it accepts. A scope applies only its own type's migrations, so it carries no other type's
tables, and an operation outside its type is refused. The permission diff and the migration diff a
promote shows are judged per type.

**A scope may have a parent.** A child is provisioned by a `provision-child` platform intent, which
is the only thing that writes the link, and the link is fixed once written. It is one level deep: a
child of a child is refused, and so are a parent in another tenant, a type the parent does not list
as a child, and a parent that is not active. Archiving a parent archives its children, and a parent
cannot be reaped while a child is not. Host code reaches a child only through its parent, as a
person whose own grants in the child are checked. A child cannot yet be called *as the app*: every
declared way in is a person's, and that is left open rather than quietly allowed.

**Every app has a home scope in each tenant**, which holds what concerns the whole tenant within
that app. Nothing is stored to say which one it is: it is the app's earliest live install in the
tenant, so an app installed before types existed already has one, with no migration. A typed scope
that names no parent becomes a child of the home scope.

The full entity definitions are in [Tenants & scopes](/concepts/tenancy).

## One scope, one database

Here is the part that matters. A scope is not a partition key. It is **its own database**.

On the local adapter, that is one SQLite file. On the hosted runtime, it is one
SQLite-backed Durable Object. There is no shared cluster and no shared table with a
`tenant_id` column in it. A query issued inside a scope is issued against storage that
contains that scope's rows and nothing else.

<ScopeTopology />

Follow the consequences:

**Cross-tenant reads are not prevented, they are unavailable.** There is no `WHERE
tenant_id = ?` to forget, because the other tenant's rows are not in the database you are
querying. The most common multi-tenancy bug in the industry has no syntax here.

**Blast radius is one scope.** A corrupted row, a runaway query, a migration that throws
— each is contained to one customer's one domain. There is no lock contention between
tenants because there is no shared lock.

**"Give me a copy of production" is a copy of one thing.** Snapshots, forks and preview
environments (chapter 10) are cheap because a scope's entire state is one self-contained
thing. On a shared cluster this is an export-filter-import project; here it is a copy. A
large scope is copied a page at a time, and one that keeps taking writes while it is copied
is caught up rather than waited on, but it is still one scope's rows and nobody else's.

**Deleting a customer is deleting databases.** Reaping one scope destroys one file;
reaping a tenant walks every scope beneath it and then clears the tenant's own PII and
configuration rows. Which is a real property when somebody invokes a right to erasure, and
a real hazard too — chapter 15 covers what actually frees those bytes, because the answer
is less automatic than you would expect, and because the tombstones and the admin log are
built to survive it.

The cost is equally real: **you cannot join across scopes**. A question like "how many
work orders did this tenant complete this quarter, across all forty branches" is forty
reads and a fold, not one `GROUP BY`. [Reads & scaling](/concepts/reads) is the page on
how that is handled — projections, per-tenant D1, and what is honestly still open.

## A second kind of storage, attached rather than contained

One scope, one database is the rule. There is now one deliberate addition beside it, and it is
worth meeting here so it does not look like an exception later.

A **store** is an object the platform runs for a scope, for a kind of data the scope's SQLite
is the wrong shape for. The first is a graph. An app declares it in its package manifest
and never constructs it:

```ts
// substrat.runtimeNeeds
scopeStores: [{ binding: 'GRAPH', driver: 'graph' }]
```

Host code reaches it with `getScopeStore`, which is deliberately not a field on the scope stub: a
store is not part of a scope's data. It is a separate thing the scope is connected to, with a
lifecycle the platform runs.

**A store call needs a proof an operation minted.** The app declares the permission key each store
operation is called under, beside its scope types:

```ts
definePermissions({ stores: [{ binding: 'GRAPH', operations: { query: 'graph.read' } }] });
```

An operation calls `ctx.storeProof('GRAPH', 'query')`, which checks that key as the caller and
records a proof in the scope's spine, in the operation's own transaction, good for one call by
that caller for a minute. The store door spends the proof on the scope's own queue before it
calls the store, and refuses a call that carries none. So a store is reached the way a row is:
through an operation that checked a permission first. The keys appear in the app's
`PERMISSIONS.md`, so they are part of the permission diff a person reads.

The interesting part is what the app does **not** choose, because each one is a way a
shared object could be turned against another tenant:

- **The object's name.** The host builds it from facts it asserts itself: the tenant, the
  app, the scope, the binding. A caller that could name its own object could write
  somebody else's.
- **The script.** There is one store script per driver per app, so a driver's code
  cannot see across apps at all.
- **Whether a call is genuine.** Every call carries a signed envelope, checked before the
  driver's own code runs, and admitted once. Holding the binding without the key gets you
  nothing.
- **Who the call is for.** The driver is told the call's actor, and an app cannot name one. Today
  that is always the app. A call made for the signed-in person, where the router verifies the
  person's token against the sign-in the platform recorded for the app and hands the driver a
  stable pseudonymous id instead, is built behind a platform setting that is off.
- **Which code runs.** A driver is registered in the platform's repository, and a release of
  it runs only once a person on the platform's staff has approved that release's bytes.

A store also has to take part in everything a scope does: erasure reaches it, a scope dump
carries it, a copy keeps it, the storage gauge measures it, and deleting a scope **fences** its
stores first, so a deleted store answers `410` to every later call however it was signed. A
driver cannot be registered until it answers every one of those reserved operations, which is
how the lifecycle is guaranteed rather than hoped for.

The status is the honest part. The `graph` driver is registered, and whether a release of it is
approved, and so whether a store runs, is a fact about each environment: the hosted platform had
not configured its release flow at the time of writing, so no hosted app's store holds a byte yet.
**No store is shared between apps.** An earlier design for a tenant-wide store several apps
connect to was dropped: a store several apps write to is a database shared by apps that are
versioned apart, which is the coupling scopes exist to prevent.
[Scope stores](/concepts/scope-stores) has the contract.
## Strict serialization

Inside one scope, **one operation runs at a time, to completion**, before the next one
starts.

This is a stronger guarantee than most databases give you and it eliminates a whole
category of code. No interleaved read-modify-write. No lost update. No row locking in
module code, no `SELECT … FOR UPDATE`, no optimistic-retry loop. A handler that reads a
balance, decides, and writes it back is correct as written, because nothing ran in
between.

It is enforced explicitly, on both adapters, by a per-scope task queue — about fifteen
lines of code:

```ts
export class OperationQueue {
  private tail: Promise<unknown> = Promise.resolve();

  enqueue<T>(op: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(op);
    // The chain must survive failures; callers still see the rejection.
    this.tail = result.catch(() => undefined);
    return result;
  }
}
```

On Cloudflare this queue sits *in front of* the Durable Object's own input gate rather
than relying on it. The gate is real, but it over-delivers: it permits subtler
interleavings around non-storage awaits. Kernel and module code are allowed to depend on
strict serialization and nothing weaker, so the adapter enforces strict serialization
itself instead of inheriting whatever the platform happens to provide. The two adapters
then mean the same thing by "serialized", which is what lets one conformance suite hold
both.

Serialization is **per scope**. Two operations on the same scope queue. Two operations on
different scopes, whether in the same tenant or not, run at the same moment on different
databases, and neither can slow the other. Chapter 4 covers what a slow operation holds, and how
an app keeps genuinely slow work out of the queue.

The thing to notice is the pattern, because it repeats: where the platform's guarantee is
*close* to the contract, Substrat implements the contract anyway rather than documenting
the gap.

## The clone boundary

Inputs and results cross the scope boundary as **structured clones** — even when the
caller and the scope are in the same process.

So module code can never hold a reference to something outside its scope, and outside
code can never hold a reference into it. There is no object shared across the boundary to
mutate by accident. Locally this is deliberate extra work; on Cloudflare it is free,
because the boundary is a real RPC hop. Doing it locally too is what stops "works on my
machine, fails in production" from being a category of bug — the local runtime is the
strict one.

## Ambient tenancy

Once you hold a scope stub, you never pass a tenant or scope id again.

```ts
const stub = await host.getScope(principal, tenantId, scopeId);
await stub.invoke('workorder/create', { title: 'Leaking radiator' });
```

The handler behind `workorder/create` receives a context already bound to that tenant and
that scope. It has no parameter for them, so there is no parameter to get wrong, and no
call site where the right ids could be passed to the wrong operation.

Holding the stub *is* the authorization to talk to that scope — it is a capability, and
minting one is gated (chapter 3). The scope still re-validates every call against its own
access rules, because a capability that is never re-checked is a capability that cannot
be revoked.

## Where a scope lives is decided once

Two fields are fixed at provisioning and never change afterwards:

**`jurisdiction`** — `eu`, `us`, or `global`. Data residency is a property of the scope
from birth. `global` is the honest name for unconstrained, which is what every scope is
today; `eu` and `us` name guarantees whose enforcement (Durable Object jurisdiction
subnamespaces, Regional Services) is not built yet, so provisioning currently gates them.
The vocabulary ships ahead of the enforcement deliberately, precisely *because* the field
is immutable: a scope that took a value nobody could name later would be a data migration
rather than a config change.

**`storageShape`** — `A` (the DO's embedded SQLite is primary) for everything today; `B`
(a control-plane DO fronting per-tenant D1) is designed and not built.

A Durable Object cannot relocate. That is not a Substrat limitation but a platform one,
and it is why these are provisioning-time decisions rather than settings.

## The states a scope moves through

```
provisioning → active ⇄ suspended
                  ↓
              archiving → archived → reaped
```

`active` serves traffic. `suspended` fails closed — every `getScope` refuses — but the
data is intact and the transition is reversible. `archived` is inert and reversible; the
bytes are still there. **`reaped` is terminal**: the storage has been wiped, the
directory row survives as a tombstone for audit history and to burn the slug, and there
is no restore.

Tenants have a parallel ladder — `active`, `suspended`, `deleting`, `reaped` — where
`deleting` is a reversible grace state that makes every scope under it inert without
reclaiming anything.

What is worth flagging here, and what chapter 15 returns to: **nothing moves a scope from
`archived` to `reaped` on its own unless you have configured it to**. Cloudflare never
garbage-collects a Durable Object. An archived scope's bytes persist indefinitely until
something explicitly wipes them, and the sweep that can do that is opt-in because the
operation is irreversible. Deleting an app from the dashboard is the explicit path: it wipes
the scope and every copy of it, where it once only archived the scope and promised a deletion
nothing performed.

---

**Next:** [The path of one request →](/book/03-one-request)
