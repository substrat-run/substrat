# Architecture

Substrat is one decomposition seen two ways: a stack of **layers** (what the code *is*)
and a request path across **isolated databases** (how it *runs*). Both pictures are below.

## The three layers

::: info Target architecture
This page describes what runs today. The layers stand. What is changing is how apps reach each
other, how work leaves a scope, how a scope's code is isolated on the hosted platform, and where the
platform keeps its own data. The words have changed too: the code's *vertical* is an app here, and
its *engine* and *connector* are kinds of module ([the glossary](/concepts/glossary)).
[Where the platform is going](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md)
says, part by part, what is decided and what is built.
:::

Everything hangs off one split — humans and hard guarantees below the line, AI velocity
above it. Every band is a real, shipping package.

<LayerStack />

## Topology

<ScopeTopology />


The invariants this picture encodes:

- The **only** data path from app code to operational data is the scope stub.
  Holding a stub *is* the authorization to talk to that scope — and the scope still
  re-validates every call against its own ACL.
- A live subscription sends permission-filtered **invalidation hints**, not entity
  payloads. The client fetches changed data through its declared read operation, with
  that operation's checks. See [Reads & live updates](/concepts/reads).
- **Events are emitted below the API surface.** App code cannot emit on another
  scope's behalf, suppress an audit event, or edit its envelope.
- **Ambient tenancy.** After obtaining a stub, app code never passes tenant or
  scope IDs again — context rides inside the stub and the operation context. There is no
  ID parameter to get wrong.

## The scope: unit of isolation and consistency

A **scope** is one isolation domain — a housing association, a branch office, a client
company, a brand. Each scope has:

- **its own database** (one SQLite file locally; a SQLite-backed Durable Object on the
  Cloudflare adapter),
- **strict serialization** — one operation at a time, run to completion. No interleaved
  read-modify-writes, no lost updates, no need for row locking in module code,
- **a structured-clone boundary** — inputs and results are cloned even in-process, so
  code can never share mutable state with a scope.

Operations run *inside* the scope's execution domain: one hop to reach the scope, then
local, synchronous SQL. This is what makes published module invariants enforceable — the handler
sees `sql`, `emit`, and `check`; the caller sees only `invoke()`.

An app may declare **scope types** (`scopeTypes` on `definePermissions`). A scope's type is
named when it is provisioned and fixed for the scope's life: a re-provision naming another type is
refused. The scope runs only its type's modules and holds only its type's roles, and it answers
another type's operation `not_found`. An app that declares no types has one, `home`, which
runs every module. A type may name the role its owner is seated in (`ownerRole`, one of its own
roles): provisioning and the owner hand-over seat that role on a scope of the type, and a type that
names none uses the app's one owner role, which is seated only where the type holds it.

A type may name **child** types, one level deep. A child scope has a parent of the same tenant and
app. A request never supplies the link, and the link is fixed once written. A parent is named only by
the platform's `provision-child` intent. On a host that declares its own types, a new scope of another
type that names no parent, and is not a copy, becomes a child of its app's home scope in production.
If there is no home scope, the provision is refused. The host refuses a parent in another tenant or app, a parent that is not
active, a copy, a child of a child, and a type the parent's type does not name as a child. A child
keeps its own database and its own serialization. Host code reaches it through its parent
(`getChildScope`), as a person whose own grants in the child are checked, or as the app itself
where the child's type declares `accepts: ['app']`, with only the grants the child gives the app's
module. A child scope whose type accepts only its parent refuses a direct request, and its store is reached through the parent's door
too. That refusal follows the parent link, not the type: a copy keeps its source's type but has no
parent, so it takes direct requests.
See [Scope types and child scopes](/reference/adapter-sqlite#scope-types-and-child-scopes).

See [Tenants & scopes](/concepts/tenancy) and
[Operations & the scope host](/concepts/scope-host).

## Contracts first, adapters below

Every boundary-crossing data shape is a [Zod](https://zod.dev) schema in
[`@substrat-run/contracts`](/reference/contracts) — the reviewed artifact *is* the runtime
validator ("parse, don't trust"). The kernel's behavioral seams are pure TypeScript
interfaces in [`@substrat-run/kernel`](/reference/kernel) that import no platform APIs.

Platform specifics live only in **adapters**:

| Adapter | Backing | Use |
|---|---|---|
| [`@substrat-run/adapter-sqlite`](/reference/adapter-sqlite) | one SQLite file per scope, per-scope actor | local dev, CI, self-host |
| [`@substrat-run/adapter-cloudflare`](/reference/adapter-cloudflare) | SQLite-backed Durable Object per scope + a durable control-plane DO | production |

The rule is testable and non-negotiable: **a module's contract tests must pass unchanged
on both adapters** — and they do: the shared [conformance suite](/reference/contract-tests)
runs green on the pure-SQLite adapter in Node *and* on the Cloudflare adapter in real
`workerd` against Durable Objects. Neither is a mock; both implement the same semantics
(serialization, clone boundary, fail-closed addressing, stamped envelopes). This is what
makes local development deterministic, CI cloud-free, and the self-host/escrow story
literally true — and it's how an app moves from laptop to Cloudflare with no code change.

## The hosted runtime

The topology above is adapter-neutral. Here is what it becomes on the **Cloudflare
adapter** — the production shape. The one thing to hold onto: **every box is a Durable
Object with its own SQLite.** There is no shared cluster; a tenant's data sits in its own
isolated database, and the router's only job is to find the right door.

<RuntimeTopology />

## Modules: how everything joins

Published modules and apps join a host the same way — as **modules**. A module registration
bundles:

- a **manifest** — self-describing metadata: permissions (with human-readable
  descriptions), events emitted and consumed, migrations, attachment targets, entity
  relations, an entitlement key, and optional UI contributions. A module that reads the files a
  connection keeps at the customer's own storage, or uploads to it, also declares which permission
  key does each, on which of the app's entities (`sourceReads`, `sourceWrites`). Both are behind a
  platform switch, off by default;
- **migrations** — plain SQL, journaled per module, applied lazily per scope inside the
  scope's serialization domain. On the Cloudflare adapter a suspended or archived scope is not
  migrated until it is active again, except where a person's data has to be erased or read for them;
- **operations** — named handlers (`'workorder/create'`) invoked through scope stubs;
- **event consumers** — handlers for event types other modules emit;
- **schedules** — recurring work, fired by the deployment's own sweeper under a system actor
  rather than by a cron the module holds. A schedule may also declare that it is due by an
  event (`due: 'event'`). The operation that creates its work then writes when it is due
  (`ctx.scheduleDue`). On the hosted platform the scope's own alarm runs it then, and runs a
  schedule with a fixed cadence too, its cadence after its last run; the sweeper's pass is the net
  behind the alarm. A self-hosted Cloudflare adapter does this once its configuration asks for it.
  Until then, and on the SQLite adapter, a pass runs each schedule on its cadence;
- **jobs** — work longer than one operation, such as an import or an encode. A module declares
  each job with the key that starts it and the schema of its payload. An operation starts a run with
  `ctx.jobs.start`, or joins the live run for the same instance, inside its own transaction and
  checked against that key as the caller, so the run commits with the operation or not at all. A job
  can be started only in a scope whose type runs its module. A job may name the job that continues
  it (`then`): a run that ends done starts the next one's run for the same instance, with its result
  as the payload, in the write that ended it. The host drives the run's passes under a lease, and
  seats the keys a job declares before its first pass. A scope sweeper drives them only when it is wired by hand with its `runJobs` option on;
  the sweeper the platform supplies leaves that option off. On the hosted platform the scope's own
  alarm drives them, once a sweeper's pass has reached the scope (K-69). The run's
  end is a `job.run-ended` event. A pass that needs more than a worker runs in a container the
  platform supplies. See
  [Heavy work in a container](/concepts/platform#container-passes).
- **source reads** — for files a connector leaves at the customer's own storage, which key reads a
  provider's items and on which entity type (`sourceReads`). An operation checks that key as the
  person and mints a single-use proof for one item (`ctx.sourceItems.mintRead`). The platform redeems
  it for a short-lived browser link or a `process` call on the app's server, and the bytes never pass
  through the platform. Behind a platform switch, off by default. See
  [Files at the customer's storage](/concepts/files-at-source);

An authored operation that declares a permission must still call `ctx.check`. When such a
handler completes without asking, the host writes a warning to the app's logs (finding
`unchecked-operation`); a test run can be set to refuse that completion instead, and the
platform's own runs do. The declaration alone does not grant access.

An app increasingly does not *write* most of that. It declares its entities, operations
and permissions once in [the model](/concepts/model), and the manifest's entity fragments,
permission list, event list and DDL are **derived** from that declaration — with CI failing on
drift between the declaration and what is checked in.

See [Modules & the manifest](/concepts/modules).

Some effects are not the scope's to make: giving someone a tenant-wide role writes
directory state, outside any one scope's transaction. A module **asks** for
those with an event, committed with its own write, and an **executor** effects them out of
band, as host code that holds the authority module code never does. It runs inline after
the commit, with the outbox as its retry backstop: a later drain looks at the last day's events for
a request never tried, walks every kept event once a day to be sure none was missed, and finds a
retry that is due through the delivery journal. It can refuse a request outright. The
kernel ships one such executor, for membership: it assigns the role an accepted invite
names, or takes it away on a removal, only within the authority of whoever asked. See
[the connector seam](/concepts/events#membership-executor).

## Calling another app: the peer door {#calling-another-vertical-the-peer-door}

::: info Target architecture
This page describes what runs today. The separate declarations between two apps (`calls`, `peers`,
exports and imports) are to become one dependency that both apps declare, and every call is to
carry a signed envelope naming the calling app and who it acts for.
[What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency).
:::

Start with [Cross-app communication](/concepts/cross-vertical) to choose between a
synchronous call, a queued request and an event import. It diagrams the transaction and
permission boundaries. The declarations and runnable local example follow here.

Two apps of one tenant sometimes need each other's operations. A board-room app reads
customers from a CRM, for example. Neither call is a person acting, so there is no user token
to carry, and an API key pasted into the other app's settings would be a second enforcement
system beside the kernel. Instead, the platform says which app is calling:

- **The target declares its peers.** The `peers` entry in its module manifest names the calling
  app, the operations it may invoke and the permissions it holds while doing so. Those are
  granted as `vertical:<slug>` at provisioning and listed in `PERMISSIONS.md`, so widening what
  another app may do is a reviewed permission diff. See
  [peers](/concepts/permissions#another-app-of-the-same-tenant-peers).
- **The caller acts as itself**, recorded as `{ vertical, scope }`: the calling app and the
  instance that called. Checks inside the operation are ordinary, no person comes along, and
  the caller holds no credential of its own. The one exception is a **plugin**: the app that
  owns a plugin's people can call it as the person signed in to it, within keys the plugin
  declares. See [calling a plugin as the person](/concepts/identity#calling-a-plugin-as-the-person).
- **Same tenant only.** The target is found by slug, as the tenant's primary, active
  instance of that app. Of several it is the app's home scope, the earliest live install, unless a
  team admin chose another for the caller. A call may instead name the scope it means
  (`scopeId`), an install of the target or a child scope under one, and it reaches that scope or
  is refused `not_found`. It is never found by hostname or in another tenant, and it is never a
  preview.
- **An environment calls its own environment.** A synchronous call from a named
  [environment](/guide/environments-and-previews) of the caller reaches the same environment of the
  target app, never its production instance, and it makes no outside effects there. If the target
  app has no instance in that environment, the call is refused. The queued leg goes the same way:
  the platform delivers it to the same environment of the target app. A queued call from any other
  preview is settled without being delivered.
- **Revocation takes effect on the next call.** A tenant can switch a peer off on a scope. That
  removes everything the peer held there, and no re-provision gives it back. The switch is
  recorded outside the scope too, so a restore or a point-in-time rewind to before it does not
  let the peer back in, and a peer whose only access comes from a tenant-wide grant can be
  switched off as well. A caller that has been suspended or uninstalled is refused on its next
  call. The scope also limits a peer to the keys in the **running** declaration, so narrowing or
  removing that declaration takes effect on the next call even if an older grant row remains.

### Writing one

The **target** declares who may call it, in its module manifest. The keys are derived from the
operations each peer may invoke, so the two halves cannot drift apart:

```ts
// spec/model.ts — the CRM's own operations, as any model-first vertical declares them
export const crmOperations = defineOperations(crmEntities, CRM_PERMISSIONS)({
  'customer/list': { summary: 'List customers', permission: 'customer:read', /* … */ },
  'customer/get': { summary: 'One customer', permission: 'customer:read', /* … */ },
  'customer/delete': { summary: 'Delete a customer', permission: 'customer:manage', /* … */ },
});

// src/manifest.ts
export const crmManifest = moduleManifest.parse({
  id: '@acme/crm',
  // … the rest of the manifest
  ...peersDeclaredBy(crmOperations, {
    // The board-room app may list and read customers. `customer:read` is read off those
    // two operations; `customer:manage` is not, so deleting stays out of reach.
    'acme/board-room': ['customer/list', 'customer/get'],
  }),
});
```

That lands in the CRM's `PERMISSIONS.md`, so widening what another app may do is a reviewed
permission diff rather than a quiet edit.

The **caller** declares the apps it calls, in its `package.json` — the same place
`outbound` names the third-party hosts it may reach. It writes one **dependency** per app it depends on:

```json
{ "substrat": { "slug": "acme/board-room", "dependencies": [{ "app": "acme/crm" }] } }
```

The older spelling, `"calls": ["acme/crm"]`, is still accepted and pushes the same thing until its
refusal date (March 2027); `substrat push` warns on it and prints the dependency that replaces it.

An entry may also take the app's people from that app (`"people": { "ttlSeconds": 60 }`, see
[Identity](/concepts/identity)). Each app is named once, and at most one entry takes the people.

Then it calls, with no address, no token and no allowlist entry of its own:

```ts
import { peerClient } from '@substrat-run/vertical-host';

const { items } = await peerClient('acme/crm').invoke<{ items: { id: string; name: string }[] }>(
  'customer/list', { limit: 50 },
);
```

Module code — an operation, a consumer, a schedule — takes the other leg, because it runs
inside the scope's Durable Object where there is no network at all. It enqueues the call and
the platform delivers it, at-least-once:

```ts
import { PEER_INVOKE_KIND } from '@substrat-run/contracts';

const requestId = ctx.requestPlatform({
  kind: PEER_INVOKE_KIND,
  payload: { vertical: 'acme/crm', operation: 'customer/list', input: { limit: 50 } },
});
```

The request ID is an enqueue receipt, not the operation result. The drain uses it as the
idempotency key; inspect the platform request for delivery status.

Both hosted legs are gated by the same `calls` declaration, and the caller on both is the scope the
platform found the work in — never anything the request or the payload said.

If a team runs multiple live instances of a target app, a team admin chooses the target on
the **calling app's** page. The choice belongs to that caller instance: another instance of the
same caller has its own choice. Clearing it restores the ambiguous refusal. A suspended bound
target refuses while suspended and works again after it is restored. An archived or deleted
bound target remains an unavailable choice until the admin clears or changes it; the platform
never substitutes another instance. A queued `peer-invoke` names the app, and resolves its
target **when the drain executes it**. A binding changed after enqueue therefore changes where
that queued call goes. Archiving invalidates a choice durably; unarchiving the same target does
not reactivate that choice until the admin binds it again.

### The refusals, and what each means

| What you see | What happened |
|---|---|
| `this app declares it calls X, and you do not run one` | The tenant has no instance of the target. Not an error — the ordinary state of a fresh install. |
| `403` naming `substrat.dependencies` | The caller did not declare this target. Add it and push. |
| `403` naming the peer's slug | The target's `peers` does not name this caller, or names it without the operation. |
| `403` "switched off" | A tenant pulled the kill switch on this peer. Only restoring it gives access back. |
| `409` "runs N instances … bind the instance first" | The tenant runs two live instances of the target. Choose one on the calling app's page. |
| `409` "bound instance … unavailable" | The explicit choice no longer names a live target. Restore a suspended target, or clear or change the choice. |
| `403` from a preview | A preview never makes peer calls. Run the two locally against the pure host instead. A named environment is the exception: it calls the same environment of the target. |
| A refusal from a named environment | The target app has no instance in that environment. Nothing falls back to production. |

### A complete local example

This Node harness runs two apps in one tenant. It declares a read operation, derives the
peer's permissions from that operation, makes a call, cuts access off, and restores it. There
are no migrations or persisted domain rows: the CRM returns one fixed example customer.

In an ESM project using the packages from this release, install the dependencies:

```sh
npm install @substrat-run/contracts @substrat-run/kernel @substrat-run/adapter-sqlite
npm install --save-dev tsx
```

Save the following as `peer-example.mts`, then run `npx tsx peer-example.mts`:

```ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  z, defineEntities, defineOperations, errorCodeOf, manifestOperations, moduleManifest,
  peersDeclaredBy, permissionKey, platformActorId, scopeId, tenantId,
} from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { createLocalVerticalBroker } from '@substrat-run/adapter-sqlite/vertical-broker';

const operations = defineOperations(defineEntities({}), ['customer:read'] as const)({
  'customer/list': {
    summary: 'List customers',
    permission: 'customer:read',
    input: z.object({ limit: z.number().int().min(1).max(50) }),
    output: z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })) }),
  },
});
const manifest = moduleManifest.parse({
  id: '@acme/crm', version: '1.0.0', kernelContract: '^0.0.1',
  entitlementKey: 'crm', attachmentTargets: [],
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  ...manifestOperations(operations, { permissions: { 'customer:read': 'Read customers' } }),
  ...peersDeclaredBy(operations, { 'acme/board-room': ['customer/list'] }),
});
const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-example-'));
const crm = new SqliteScopeHost({ dir: join(dir, 'crm') });
const board = new SqliteScopeHost({ dir: join(dir, 'board') });
const staff = platformActorId.parse(ulid());
const tenant = tenantId.parse(ulid());
const crmScope = scopeId.parse(ulid());
const boardScope = scopeId.parse(ulid());

try {
  crm.registerModule({
    manifest, migrations: [],
    ...operationsFor(operations)({
      'customer/list': async (ctx) => {
        assertAllowed(await ctx.check(permissionKey.parse('customer:read')));
        return { items: [{ id: 'example', name: 'Example company' }] };
      },
    }),
  });
  for (const host of [crm, board]) {
    await host.admin.createTenant(staff, { id: tenant, slug: 'example', name: 'Example' });
  }
  await crm.admin.grantEntitlement(staff, tenant, 'crm');
  await crm.provisionScope(staff, { tenantId: tenant, scopeId: crmScope, vertical: 'acme/crm' });
  await board.provisionScope(staff, { tenantId: tenant, scopeId: boardScope, vertical: 'acme/board-room' });
  await crm.admin.activateScope(staff, tenant, crmScope);
  await board.admin.activateScope(staff, tenant, boardScope);

  const broker = createLocalVerticalBroker({ 'acme/crm': crm, 'acme/board-room': board });
  const caller = broker.clientFor({ vertical: 'acme/board-room', tenantId: tenant, scopeId: boardScope });
  const read = () => caller.invoke('acme/crm', 'customer/list', { limit: 50 });
  const expected = { items: [{ id: 'example', name: 'Example company' }] };
  assert.deepEqual(await read(), expected);

  const peer = { vertical: 'acme/board-room', node: { tenantId: tenant, scopeId: crmScope } };
  await crm.admin.revokeFromPeer(staff, { ...peer, reason: 'Exercise the switch' });
  await assert.rejects(read, (error: unknown) => errorCodeOf(error) === 'forbidden');
  await crm.admin.restoreToPeer(staff, { ...peer, reason: 'Exercise complete' });
  assert.deepEqual(await read(), expected);
  console.log('Peer call, refusal, and restore passed.');
} finally {
  await crm.close();
  await board.close();
  rmSync(dir, { recursive: true, force: true });
}
```

The broker belongs only in a Node harness or test. It verifies the caller's live primary
scope and uses the target's real peer door; it does not exercise hosted `substrat.dependencies`
enforcement, egress, or service bindings. Never import it into module or Worker code.

### Seeing and changing access

After installation, the dashboard app page shows **App-to-app access**: declared outgoing
targets and incoming peers. A target that is not installed is neutral. For an incoming peer,
**Cut off** and **Let back in** require a reason; the status shows who switched access off,
when, and why. The console's scope page offers the same controls in **Peers**. A failed
status read is unknown, never permission to call. Re-provisioning does not restore access.

### Hosted rollout (platform operators)

Deploy the router with `apps/router/src/index.ts` as its entry module; it exports the public
fetch handler and the named `PeerCalls` entrypoint. Then deploy the egress worker with this
service binding in `apps/vertical-egress/wrangler.jsonc`:

```json
{ "binding": "PEER_CALLS", "service": "substrat-router", "entrypoint": "PeerCalls" }
```

The test environment binds `substrat-router-test` instead. Both declarations are checked in.
Update the control plane for peer delegation and async delivery, and redeploy participating
apps with the peer routes and declarations from this release. Use the existing platform
secret configuration. A missing `PEER_CALLS` binding fails closed with a refusal naming the
binding and config file; it never falls through to an outbound fetch. An old target without
the status/switch routes requires a redeploy. These are deployment steps, not actions an app
author performs by adding a `substrat.dependencies` entry.

## Personal data: erasure and access

A person's data is not only the rows a module owns: it is also the events, files and stored
requests that name them, in every scope and copy of the app that holds some. The kernel therefore
treats the person as a **subject**, and a model marks which columns name one and which fields may be
blanked (`erasure: { subjects }`, `erasable`; see [Events & audit](/concepts/events)).

- **Erasure** is asked for one person in one scope, by staff. It blanks or deletes what the model
  declares for that person: the columns an entity names as holding a subject, and its `erasable`
  fields (an entity with `erasable` fields but no `erasure` declaration is not reached). In a store
  that can be changed, such as the scope's outbox, an event's payload that carries personal data is
  redacted. A copy the platform keeps, such as a backup, carries that payload sealed under the
  person's own key, and for an erased subject it is written as empty. A connector delivery that still
  waits goes on without that payload, and the links the person made stop working. In a hosted app the
  erasure also removes the person's sign-in records for the scope (logins, seat, profile and
  invites). It stays owed while a script that may hold some has not answered. The receipt says what
  was kept, and it is the place to read how far one erasure reached: an event's envelope stays, so
  history keeps its shape. An erasure that cannot finish when asked for, because a copy is being
  moved or a store is out of reach, is recorded as owed before anything is erased, and the platform
  tries it again later. It reaches the scope's forked copies. A rewind across an erasure is
  refused, and a restore, import or copy runs the erasures recorded for the scope again before it
  serves, so one the platform holds no record of is not covered by that. Where a plugin takes its
  people from an app, the erasure follows into the plugin's scope ([Identity](/concepts/identity)).
- **Access** is run by staff and by a team's owner or admin. It reads the rows and events that
  erasure's declared plan reaches, through the same plan, one page at a time, and changes no data
  (it writes a receipt). An entity whose erasure is code of the module's own (`onSubjectErased`) is
  not read, since access runs no module code: it is named in the package (`hookEntities`) and its
  rows are absent from the pages. The package also says what it did not search and what it holds
  but does not show. A message its sender marked as carrying a sign-in link is withheld; other text
  is shown as stored, with a note telling whoever assembles the package to remove links.

Module code never calls either.

## Composition: star topology

Published modules talk to the kernel, **never to each other**. No published module imports or calls a
sibling. Composition happens through three kernel-mediated channels:

1. **Opaque refs** — attachment contracts bind to `(entityType, entityId)` without
   knowing what the entity is.
2. **Events** — a published module reacts to another's schema-versioned events. A contract, not a
   call: the [invoicing module](/engines/invoicing/) consumes `workorder.completed` *and*
   `commerce.order-placed`, an event an app's own order module emits — events from two different
   domains — without importing a single type from either producer.
3. **App-owned orchestration** — synchronous flows that need two published modules are wired
   in the app, where the glue is visible and editable.

This keeps compatibility at *N* kernel contracts instead of *N²* published module pairs, and keeps
each published module independently versioned. The corollary test: *if two published modules need chatty
synchronous communication, they are one published module drawn wrong* — which is why "work orders +
time reporting" is one published module, not two.

## Between apps: exports and imports {#between-verticals-exports-and-imports}

::: info Target architecture
This page describes what runs today. Delivery between apps is moving to a broker that owns a
message from the moment it commits.
[What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#5-delivery-the-broker).
:::

The same rule holds one level up. Two apps of one tenant, such as a CRM and a board-room
app, each in its own scope with its own audience, integrate by event. Neither reaches into the
other's data. Each side declares its half:

- The producer **exports** what may leave: `events.exports`, each type with the permission a
  receiver must hold. An emitted type that is not exported never leaves its scope.
- The consumer **imports** what it takes, and names the app it comes from:
  `events.consumes: [{ from, type, schemaVersion }]`. Its handlers go under `imports` in its
  module registration.

Delivery is a **pull on a watermark the consumer keeps**. The platform reads the producer's
outbox after that watermark, inside the producer's scope and through the producer's own code,
then hands the batch to the consumer. The consumer runs each handler in its own transaction
together with its delivery record, which makes delivery at-least-once with one effect per event
per module. It then moves the watermark, last, in its own database. As a result:

- A consumer installed after the producer receives the exported history.
- Restoring the consumer re-delivers whatever the restore undid.

- **Same tenant only.** The platform resolves each end as the app's home scope in the tenant, which
  is its earliest live install. It never resolves by hostname or across tenants. A preview or a
  fork is never either end. If the home scope is suspended and several other installs are active,
  the edge waits: the platform does not choose between them.
- **Identity is the [peer door](/concepts/permissions#another-app-of-the-same-tenant-peers).**
  The receiver must hold the export's key, as `vertical:<slug>`, in the producer's scope. The
  producer enters the consumer's scope as itself, `{ vertical, scope }`, and its handlers' checks
  are real. A peer switched off on either side **pauses** the edge: nothing is read, the
  watermark holds, and nothing is lost when the peer is switched back on.
- **Only events classified `piiClass: 'none'` cross.** Erasing a subject cannot reach what
  another app derived from a payload, so personal data travels by a governed call instead.
  A classified event is withheld: the consumer is told it was sent, and never receives its content.
- **Loops are cut.** An event's cause chain may cross at most 8 app boundaries.
- **Every edge is visible.** Each platform sweep reports every edge as delivered, idle,
  paused or unresolved. A paused or unresolved edge also writes a sweep-run record with the
  reason.

The hosted transport, router kick, replay/skip controls, edge-health view and exported-schema
checks are implemented. A routed response can trigger delivery within seconds; events from
schedules, peer calls and imports wait for the sweep. A replay deliberately runs handlers
again. A promote dropping or re-versioning an export a running consumer uses requires
acknowledgement, and so does binding one installation to such a version (`bindScopeVersion`),
judged for that installation alone.

Where a tenant has several installs of an app, the app's home scope, its earliest live install, is
the end of the edge, and the other installs send and receive nothing. The caller-instance
binding used by peer calls does not select an event-stream target. Chapter 7's
[worked example](/book/07-engines-and-verticals#between-verticals-a-call-asks-an-event-announces)
follows both paths, their permissions and their failure behavior with diagrams.

## Language: TypeScript end-to-end

Apps are TypeScript regardless of what the kernel is written in — React UIs,
prompt-to-app tools, and coding agents all emit it. Keeping the kernel in TypeScript
means one source of truth at the most important interface in the system: "invalid states
unrepresentable" materializes directly at the SDK boundary (branded ID types, discriminated
unions, literal types) rather than through generated bindings.

Types erase at runtime, so they are never the enforcement: every trust boundary validates
at runtime with the same Zod schemas, and the guarantees that matter are structural — the
scope boundary, capability stubs, kernel-side stamping — not type-level. Types are
ergonomics, especially for agents; the enforcement doesn't depend on the compiler.
