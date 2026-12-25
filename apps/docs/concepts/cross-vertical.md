---
description: "Choose between peer calls, queued requests and event imports, with the permissions, transaction boundaries and recovery behavior of each."
---

# Cross-app communication

Two apps in the same tenant can work together while keeping separate databases and permissions.
A board-room app might read a customer's current details from a CRM, or keep its own index
up to date when the CRM announces a change. Those needs use different paths.

## Choose the path by what you need

::: info Target architecture
This page describes what runs today. The three paths stay as ways to talk. What is to change is how
they are declared, as one dependency both apps state, and that a call can be made as the signed-in
person in both directions.
[What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency).
:::

| Need | Use | Where it runs | What comes back |
|---|---|---|---|
| Read current data from another app | **Peer call** with `peerClient`, to an operation the other app declares a query | The caller's host, outside a module transaction | The target operation's result or refusal |
| Change something in another app | **Queued peer request** with `ctx.requestPlatform` | An operation, consumer or schedule | A request id now; later the answer: done, or refused with a code |
| React whenever another app records a particular fact | **Exported event + import handler** | The producer commits an event; the platform delivers it to the consumer | A local effect in the receiving app, tracked by a delivery journal |

Every path stays inside one tenant. Preview and fork scopes cannot be either end. A peer
acts as the calling **app**, not as the person using that app: the person's session and
permissions do not cross the boundary. The one exception is an app calling its own plugin as the
signed-in person ([identity](/concepts/identity#calling-a-plugin-as-the-person)). Neither app gets SQL access to the other's tables.

Published modules composed inside **one** scope are a different case: an app can call their
functions in its own transaction. See [published module composition](/engines/#star-topology-engines-never-talk-to-each-other).

## A call asks for a result

The board-room host calls the CRM's `customer/get`. The platform proves which app and
instance made the call, finds the target and enters its peer door. The CRM checks the
operation and permissions, runs it in its own scope, and returns its result.

<CommunicationFlow kind="peer" />

The declarations have different jobs:

| Declaration | Owned by | Meaning |
|---|---|---|
| `substrat.dependencies: [{ "app": "acme/crm" }]` in package metadata | Board-room | This app intends to call the CRM |
| `peers` naming `acme/board-room` in the module manifest | CRM | This caller may invoke these operations with these permissions |
| Peer binding, when there is more than one target instance | Tenant admin, on the calling app | This instance of board-room calls that instance of CRM |

The target's declaration is the grant. Merely listing a target in `substrat.dependencies` gives
the caller no access. Permissions are seated when the target scope is provisioned or
re-provisioned; the target rechecks peer admission, the operation allowlist and the kill
switch on each call. Cutting off the peer takes effect on its next call and survives
re-provisioning.

**A call may name the scope it means.** Where the target app has several installs in the tenant, or
child scopes under one, pass the scope's id:

```ts
await peerClient('acme/crm').invoke('customer/list', { limit: 50 }, { scopeId: storeId });
```

The call reaches that scope or is refused with `not_found`, and is never answered by another scope.
The refusal reads the same whether the scope does not exist, is another app's, or is outside the
caller's peer binding: a bound app may name the install it is bound to and the scopes under it. A
call without `scopeId` reaches the bound install, or the app's home scope. `door.peerAs` takes the
same option. A queued request names no scope.

**An app serving a call made for a person may ask the calling install who that person is.** When
another app calls yours for a person, your app may name the install that made the call, even when
your app is bound to another install or to none. Such a call reaches only the questions that install
offers under `@substrat/identity.person@1`. It holds that offer's permissions for the one call, and
nothing is seated for it. Any other operation is refused with `forbidden`. If your app is bound to
that very install, none of this applies: the call is judged by your binding, with every contract it
bound, as any other call to it is. The platform decides which install made the call, from the call
it routed; nothing your app sends can choose another install. A call made as your app alone, with no
person, makes no install available this way. Only a call your app makes as itself is such a question:
a call back to that install for the person is judged as any other call made for a person.

**A synchronous call reads.** An operation another app calls directly is a *query*: one you serve
by `GET`, or one that says so because it has no route, or is a search served by `POST`:

```ts
'crm/customer-summary': {
  summary: 'A customer, for another app of this workspace',
  query: true,
  permission: 'customer:read',
  input: z.object({ id: z.string() }),
  output: customerSummary,
},
```

A write in another app is queued, as below. Today an operation that is no query still answers a
direct call. The platform will refuse it with `forbidden`, once the apps that rely on it have moved,
so declare your queries and queue your writes now. A call that carries a signed-in person's own token
is not held to queries.

**Two scopes still mean two commits.** A successful CRM write is not undone if the
board-room's later write fails. Design a multi-app workflow around durable requests and
observable outcomes; do not treat a chain of calls as one transaction.

Inside module code, enqueue the request instead of calling the network:

```ts
import { PEER_INVOKE_KIND } from '@substrat-run/contracts';

const requestId = ctx.requestPlatform({
  kind: PEER_INVOKE_KIND,
  payload: { vertical: 'acme/crm', operation: 'customer/list', input: { limit: 50 } },
});
```

That intent commits with the caller's write. A rollback leaves no request. Delivery is
at-least-once, keyed by the request ID; the returned ID is not a customer list. The target
is resolved **when delivery executes**, so changing a binding after enqueue changes where
the queued call goes.

The request id is the handle to the call's answer. Read the request back from your own journal
and `peerInvokeAnswerOf` gives one of three outcomes:

```ts
import { PEER_INVOKE_KIND, isPlatformRequest, peerInvokeAnswerOf } from '@substrat-run/contracts';

const request = ctx
  .platformRequests({ kind: PEER_INVOKE_KIND })
  .filter(isPlatformRequest)
  .find((r) => r.id === requestId);
const answer = request && peerInvokeAnswerOf(request);
// { outcome: 'accepted', handle }  queued, not delivered yet
// { outcome: 'done', result }      the CRM ran it; result is what its operation returned
// { outcome: 'refused', code, reason }  it will not run, e.g. code 'not_found' when the
//                                       CRM is not installed, 'permission_denied' when the
//                                       call is not declared or the CRM's door said no
```

A refusal is not retried: the same call would be refused the same way. A call that could not
be delivered (the CRM's deployment was down, say) is tried again and reads as accepted until it
is delivered, or until the platform gives up, which reads as refused.

You need not poll. When the call ends, the platform writes an event into your scope: `peer-call.done`, or
`peer-call.refused` with the code. Declare it under `events.consumes` and act on it in a consumer:

```ts
consumers: {
  [PEER_CALL_REFUSED]: async (ctx, event) => {
    const { request, operation, code, gaveUp } = peerCallOutcomePayload.parse(event.payload);
    // Undo what your own operation assumed, or tell somebody.
  },
},
```

The event names the call and not its answer, which can hold personal data: read that from the request,
as above. Every queued call your app makes ends in one of the two, so check `request` or `operation`.

For the manifests, host call and runnable two-host example, follow
[peer setup](/guide/architecture#calling-another-vertical-the-peer-door). The same page
lists [refusals and their remedies](/guide/architecture#the-refusals-and-what-each-means).

## An event announces a committed fact

The CRM commits `crm.customer-created` with its own row. Board-room imports that event
to maintain its own index. The producer declares `events.exports`; the consumer declares
`events.consumes` with `from`, `type` and `schemaVersion`, and registers its handler under
`imports`. An ordinary in-scope `consumers` handler does not subscribe to another app.

<CommunicationFlow kind="events" />

Both sides enforce authority. In the CRM, board-room must hold the export's read permission.
In board-room, the CRM arrives as the producing app and the import handler's permission
checks run under that identity. Declare both peers and the keys each side needs; a peer can
hold permissions with `operations: []` without exposing a directly callable operation.

Only payloads classified `piiClass: 'none'` may cross. Keep personal details behind the
producer's permission-checked operations, and do not put them into an exported event just
because another app wants a convenient copy. Delivery matches the event's type **and** schema
version. A withheld event is recorded with its reason, without handing its payload to the
handler. Cause chains are bounded at eight cross-app hops.

The PII label is a producer declaration, not a sanitizer. Export a deliberately non-personal
fact, such as the business category used for a count, rather than a copied customer profile.

### Keeping a copy of an entity

A copy starts from the other app's list and goes on from its events. Keep two things beside each row: the
id of the newest event it already shows, and the newest number it shows.

- **From the list**, store the first page's [`position`](/concepts/model#list-position) as that id on every
  row of the walk, and the row's own number from the page's `rowSequences` (by index, beside `entries`).
  Insert rows only where the copy has none: one an event wrote is newer.
- **From an event**, `event.sequence` says where it stands in its entity's own stream: `number` is the
  kernel's count of that entity's events, and `previous` the number of the last one before it that your app
  was due, or `null` for the first.

```ts
const [held] = ctx.sql.query<{ as_of: string; seen: number | null }>('SELECT as_of, seen FROM accounts WHERE id = ?', [event.entity.entityId]);
if (held && event.id <= held.as_of) return; // the row already shows it
const number = event.sequence?.number;
if (held?.seen != null && number !== undefined && number <= held.seen) return; // shown, by its number
const previous = event.sequence?.previous ?? null;
if (previous !== null && (!held || (held.seen !== null && held.seen < previous))) {
  // Something about this account did not arrive: leave the event out and read the account again.
  return;
}
// Apply it: write the row with event.id and event.sequence?.number, or delete it.
```

An account read again is stored like one from the list, with the position of that read and its number, in
place of the row it had. If the other app no longer lists it, delete the row. Because a row from the list
carries its number, the first event after the read says whether one was lost in between.

Compare with `previous`, not with `number - 1`. Your app is sent only the types it subscribes to, so the
count has steps that are no loss. An event that was withheld from your app counts as due, because it is a
loss. `sequence` is absent when the platform cannot say, as for an event written before the count existed.

A withheld event that was the entity's last is followed by nothing that would say so. Register a
`withheld` handler for the app the copy comes from, and your module is told of every withheld event of a
type it imports, with its id, type, entity and reason and never a payload, in one transaction with its
dead letter:

```ts
withheld: {
  'acme/crm': async (ctx, event) => {
    assertAllowed(await ctx.check(SYNC));
    const [held] = ctx.sql.query<{ as_of: string }>('SELECT as_of FROM accounts WHERE id = ?', [event.entity.entityId]);
    if (held && event.id <= held.as_of) return; // read again since
    // Mark the account to be read again.
  },
},
```

Subscribe with `delivery: { ordered: true }` to get one entity's events in order. An app that offers an
entity keys those events on it (`delivery: { key: 'entity' }`), and its manifest is refused without that.

The consumer owns a **watermark**: the producer event ID up to which it has read. Its
delivery journal records the handlers already run. Each handler's database writes commit
with its delivery record; the watermark advances after the batch. This makes normal
redelivery safe for recorded work without promising a transaction across the two apps.

| Situation | What happens | What to check |
|---|---|---|
| Consumer installed later | It reads the exported history from the start | Import handlers must handle historical facts |
| Either peer switched off | The edge pauses and its watermark holds | Restore access to resume the backlog |
| Consumer restored to an earlier snapshot | Its data, journal and watermark rewind together | Delivery catches up with what the restore undid |
| Operator requests replay | The selected delivery records are moved aside and handlers run again | External effects can repeat; acknowledgement is required |
| Operator skips forward | The watermark moves past work without applying it | Skipping cannot target a time in the future |
| Import handler throws | Its writes roll back; a dead letter records the failure and later events can proceed | Waiting alone does not retry the handler; investigate before replaying |
| Version or PII classification does not match | The event is withheld and recorded as a dead letter | Fix the contract and explicitly decide what to replay |

A routed response can kick delivery within seconds. Commits from schedules, peer calls
and imports rely on the sweep as the backstop. The edge-health view distinguishes caught
up, behind, paused, unresolved and unavailable; a failed read is not an empty backlog.

## Instance selection and deployment changes

Peer calls can use a caller-instance binding when a tenant has several instances of the
target. An event edge always runs between the two apps' home scopes: of several installs, the
earliest live one sends and receives, and the others get nothing.
**A peer binding does not choose the source of an event stream.** If a home scope is not active
and several other installs are, the edge is unresolved and its events wait. Activate the home
scope again, or archive it to let the next install take its place.

Promoting a version that removes or re-versions an export used by an installed consumer
requires export-break acknowledgement. Schema compatibility checks also reject incompatible
payload changes at an unchanged version. Binding one installation to such a version
(`bindScopeVersion`) asks the same question of that installation, and is refused the same way
unless the break is acknowledged.

See [export/import declarations](/guide/architecture#between-verticals-exports-and-imports),
[peer permissions](/concepts/permissions#another-app-of-the-same-tenant-peers), and the
[cross-app contract suite](/reference/contract-tests) for the underlying contracts.
