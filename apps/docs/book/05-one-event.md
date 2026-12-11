# 5. The life of one event

This is the chapter the reference genuinely does not have. Every fact in it is published
somewhere — [Events & audit](/concepts/events) has the semantics, the adapter pages have
the machinery, [Modules & the manifest](/concepts/modules) has the declarations — but no
page walks the loop, so here it is, from `ctx.emit` to the consumer's commit, including
every way it can fail.

## Emit is a write, not a send

```ts
ctx.emit({
  type: 'workorder.completed',
  entity: { entityType: 'workorder', entityId: id },
  piiClass: 'none',
  payload: { id, lines, total },
});
```

Nothing is sent. `emit` writes a row into `_substrat_outbox`, **inside the operation's
transaction**, and returns.

That is the whole foundation of the design. The event and the domain write commit together
or not at all. There is no window in which the row exists and the event does not, and none
in which an event announces a row that rolled back. No two-phase commit, no coordinator,
no reconciliation job to find the mismatches — because the mismatch is not representable.

The envelope is stamped kernel-side. The module supplies four things (type, entity, PII
class, payload); the kernel supplies the id (a ULID, which is monotonic, so `ORDER BY id`
is creation order), the instant — the *operation's* instant, so every event one operation
emits carries the identical one — the tenant, the scope, the actor, the authorization
chain, the impersonation session if there was one, the operation name, and the version the
emitting code was deployed as.

### Fat payloads, and why

A consumer must never need a cross-module read to interpret an event. So the payload
carries everything: the billable lines, the prices, the totals — not an id to go look up.

The consumer therefore **snapshots** rather than joins, and prices are frozen at the moment
the event happened. Which is exactly what an invoice wants, and it stops being a stylistic
preference the moment you notice the alternative: a consumer that reads back into the
producer's tables is a consumer that breaks when the producer's schema moves, and that
reads *today's* price for *last month's* work.

And the consumer validates with **its own Zod parse**, never the producer's types. Importing
a producer's type would make the contract a compile-time coupling; parsing the payload
makes it a runtime contract, which is the only kind that survives two modules being on
different versions.

### PII classification is mandatory

`piiClass` is declared, not defaulted. It is what makes erasure a query rather than an
audit: when a subject invokes a right to erasure, the payloads that must be cleared are
the ones the class names, and the envelope — who did what, when — survives, because the
envelope is the compliance record.

## Post-commit: the consumer loop

The transaction commits. Immediately after, still inside the same invocation, the scope
drains its outbox:

```ts
// scope-do.ts, the tail of invoke()
if (!replayed) await this.dispatch(tenantId, scopeId);
```

`dispatch` is small enough to describe exactly. It runs **up to 50 rounds**. Each round
walks every registered module, and for each of that module's consumers, selects the outbox
rows of the matching type that have **no row in `_substrat_deliveries`** for that
`(event, module)` pair, oldest first.

For each such event:

```ts
await this.ctx.storage.transaction(async () => {
  const ctx = this.operationContext(systemPrincipal, tenantId, scopeId, { system: mod.id });
  await consumer.handler(ctx, event);
  this.sql.exec(
    `INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at)
     VALUES (?, ?, ?)`,
    event.id, mod.id, new Date().toISOString(),
  );
});
```

Three things are load-bearing here.

**Each delivery is its own transaction.** The consumer's writes and the journal row marking
it delivered commit together. So a crash between the handler finishing and the journal being
written cannot exist — either both happened or neither did. Delivery is exactly-once with
respect to the journal, and at-least-once with respect to the world.

**The consumer runs as a system actor.** Its context carries `{ system: '@substrat-run/engine-invoicing' }`,
and that is what the audit trail shows for anything it writes. It is an ordinary in-scope
operation in every other respect — same `ctx`, same rules, same transaction semantics, same
inability to reach another scope.

**The loop rounds because consumers emit.** A consumer's own `ctx.emit` writes another
outbox row, which the next round picks up. Fifty rounds is the cascade limit, and the loop
exits as soon as a round delivers nothing. An event emitted this way records **`causedBy`**, the
id of the event whose delivery emitted it. It also inherits the originating request's
**invocation id**, because the drain is part of the same call. Chapter 12 walks both links.

**All of this happens inside the scope's turn.** The drain runs after the commit, but before the
queue lets the next operation in. A slow consumer therefore delays the next operation on its
own scope (chapter 4), and no other scope.

### When a consumer throws

This is the part worth reading twice, because it is not what most queue-shaped systems do.

```ts
} catch (err) {
  // Dead-letter (v0): journal the failure so one poison event
  // can't wedge the loop. Written outside the rolled-back txn.
  this.sql.exec(
    `INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, error)
     VALUES (?, ?, ?, ?)`,
    event.id, mod.id, new Date().toISOString(), String(err),
  );
}
```

The consumer's transaction rolls back — none of its writes survive — and a journal row is
written **with the error**, outside that rolled-back transaction, so it persists.

**In-scope consumers do not retry.** One failure is terminal for that `(event, consumer)`
pair. The next round's query excludes the event because a delivery row now exists, so the
loop cannot wedge on a poison event, and the failure is evidence rather than a silent drop.

That is a deliberate v0 choice and the code says so. It is the right default for a consumer
that is pure in-scope logic — such a consumer fails because of a bug or bad data, and
retrying a bug five times produces five identical failures and a delay. It is the wrong
default if you were expecting queue semantics, so: **a failed in-scope consumer needs a
human or a replay, not a wait.**

Effects that genuinely need retrying are not in-scope consumers. They are executors, and
they work differently.

### Ordering

Guaranteed within one `(scope, module)` pair, and not across them. Within a pair, the
`ORDER BY o.id` on a monotonic ULID mint means creation order.

## The connector seam: executors

Some effects are not scope-local. Adding someone to an organization writes tenant-wide
directory state, outside any one scope's transaction. Sending mail leaves the building
entirely. A consumer cannot do either, because a consumer runs *inside* the scope and can
only touch that scope's data.

So a module **asks**, and an **executor** effects:

```
module (in-scope)                        executor (out-of-band)
  ctx.emit('member.add-requested')  ──▶    admin.addMember(...)
  commits WITH the domain write            writes the audit row
```

```ts
host.registerExecutor('member-adder', 'member.add-requested', async (admin, event) => {
  // receives HostAdmin, not ctx — it acts with platform authority,
  // which is exactly what module code must never hold
});
```

Why not write directly from the module? Because that would be a write to another database
inside a scope transaction: two independent commits, no coordinator, and an orphaned
membership if the scope rolls back after the directory write lands.

The event has no such hazard, because it enters the outbox in the **same transaction** as
the domain write. A rollback leaves no event and therefore nothing to effect.

### Who registers executors in practice

The membership example above is the textbook one, and it lives in the contract suite. In the
running platform, the executor you will actually meet is a **connector**: an executor that is
also handed a credential and one provider's worth of egress. An e-signature connector is the
reference, registered against the event a protocol emits when it requests signatures.

Where it runs depends on the host, and the difference matters:

- **Self-hosted, or with a control-plane binding**, the host runs the connector on the
  coordinator, with the retry policy below.
- **A hosted, sandbox-clean app has no credentials to hand anyone.** It declares the
  connector as a routing entry only, and the host turns each due delivery into a
  `connector:<provider>` **platform intent** (below). The control plane, which holds the
  credential, runs the connector when it drains that intent.

A third kind of connector subscribes to no event. An accounting or planning integration that
*pulls* data runs as a sweeper inside the platform sweep (chapter 11), on a schedule. Behind a
switch that is off by default, a connection's sweep runs from that connection's own alarm
instead, with the pass only checking that it did.

### One call contract

Every connector the platform ships, from the organisation registry and e-signing to accounting,
planning, mail and files, two store platforms, payments, a calendar and mail-in, now speaks **one
call contract**. Each is handed one connection per call, opened by the platform, and never receives
the platform's administration or any other scope. What it may be asked to do is a short list of
named roles: bind, sweep, reconcile, send, probe, and a read of its activity. The deployment's
configuration travels in the call rather than being read from the host. They still run inside
the platform's own process, so nothing they do changed, and the contract is what lets one run
somewhere else later: one of them is piloted as its own script, behind a flag, in the test
environment only.

Two parts of it are worth knowing if you write a connector of your own. **A failure says who
refused.** A failed answer carries an HTTP status and an origin, the platform, the provider or
unknown, which is what the drain needs to decide whether a dispatch is final. For a connector an
app defines, the drain acts on it only behind a switch that is off, and it never takes an app's
word that the platform refused. **A credential names where it may be sent.** In a connector an app
defines, each secret field declares `sentTo` with its hosts, and `substrat push` refuses a secret
with no `sentTo`, or with a host the version's outbound list does not cover. The connector is
handed a `fetch` that refuses to send that value anywhere else, each hop of a redirect judged on
its own.
Injecting the credential at the egress hop, so that app code never sees it at all, is built and
switched off.

### Who declares a connection, and where its code runs

A connector is code and a connection is the tenant's credential. Five things decide how the two
meet an app, and each one is a declaration rather than somebody's goodwill.

**A connection lands by declaration.** A company that approved a connect link used to land
nothing: the connection held no permission key, nothing bound it, and the sweep said `ok`
anyway. Now a module manifest declares how a provider's connections land: the operation to
call and the key to grant. The connector pass seats it, because the pass is the only clock
that sees a connection arrive days after a deploy. Consent does not confer the key. The running
version's declaration does, so it is lifted into the permission registry, appears in
`PERMISSIONS.md` under *Provider connections*, and a promote that changes it needs an
acknowledgement.

**A scope can own its connection.** By default a connection belongs to the tenant. An app
whose spaces each connect their own account, one folder of a file store each, say, declares
its landing `bind: 'on-request'`. Then the scope upserts, binds and unbinds its own connection
through the platform relay, from the worker's request path. The operation and key come from the
version the scope is running, never from the request body.

**A connection is keyed on the account it opens.** A provider whose credential does not name its
own account, a payment provider's secret key say, used to rotate the one connection on every
paste, even a key for a different account. Now the platform probes the candidate first and keys
the connection on the account the probe names. The same account rotates in place and keeps its
cursors; another account is a second connection; a probe that cannot name the account stores
nothing. For payments the key is the account *and* its mode, so going live is a new connection
rather than a rotation.

**An app can ship its own connector.** A provider named `<namespace>.<name>`, such as
`acme.docbox`, is defined by the app and shipped with `substrat push`. The platform's own
provider names never contain a dot, so the two cannot collide. The platform keeps everything it holds for a
platform connector: the sealed credential, the bindings, the state, the sweep, the intent
drain. What changes is where the provider code runs. A call is dispatched **into the app's
own worker**, bounded by its declared outbound hosts, and handed a context for one connection,
with no `HostAdmin` and no tenant argument. State is applied only when the call succeeds, so a
cursor never moves past work that did not land. The trade-off is stated plainly: that deployment
holds the plaintext credential, including one a tenant typed into the dashboard. `substrat dev`
runs such a connector through the hosted code on both ends, with a `fetch` held to the hosts it
declared, and can record the provider's answers under `.data/` and replay them, so the next run
needs no network. `substrat recording scrub` is the only way a recording leaves `.data/`.

**Mail can be an inbound connection.** A scope can be given an address on the platform's
receiving domain, and each message to it lands through an operation the app declares,
attachments stored as files on the entity that operation answers. The declaration joins the
permission registry like any other landing. Unknown addresses, oversized messages and senders
that are not allowlisted and proven by DMARC or SPF are refused at SMTP time with nothing
stored. So is mail past an address's limits, sixty messages a clock hour and 250 MiB a UTC day,
counted so that a refusal says nothing about which addresses exist and a duplicate never counts.
After acceptance the message is durable: stored once per `Message-ID`, delivered in steps that
resume, and dead-lettered after eight attempts. A team's owner or admin gets, replaces, turns off
and limits an app's address from the dashboard's Integrations settings.

**Some outcomes land back as records of one shape.** A store platform's products and orders land
as provider-neutral `commerceChange` records, and two store platforms land them, so one landing
operation takes either. A payment through the tenant's own payment account lands as a
`paymentChange`, with a neutral status, your reference, a decimal amount and whether it was live;
the webhook is only a hint, and the platform reads the outcome back from the provider before it
lands anything. A calendar read from its secret address lands as `calendarEventChange`. In each
case the orders, the payments and what they unlock stay the app's own.

### Executors retry, and the ordering is the point

An executor runs on the **coordinator**, not in the DO — it acts through `HostAdmin`, which
is outside the scope entirely. So the drain is a read inside the DO, the effect happens
outside, and the journal is written afterwards:

```sql
SELECT o.* FROM _substrat_outbox o
LEFT JOIN _substrat_deliveries d
  ON d.event_id = o.id AND d.consumer_module = ?
WHERE o.type = ?
  AND (d.event_id IS NULL
       OR (d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ?))
ORDER BY o.id
```

"Due" means never attempted, or retrying and now past its next attempt time. Terminal rows
— delivered, or dead-lettered with `next_attempt_at IS NULL` — are excluded by the join.

The journal is written **after** the effect, on purpose. Claiming a delivery before running
it would make delivery at-most-once and lose the effect on any crash in between. Writing
afterwards means a crash mid-effect retries — which is why executors, like consumers, must
be idempotent, with the event id as the idempotency key.

Retry policy is **per executor**, not a host-wide constant, because the right answer differs:

| | default |
|---|---|
| `maxAttempts` | 5, including the first; reaching it dead-letters |
| `baseDelayMs` | 1000ms, doubling per attempt |
| `maxDelayMs` | 300000ms (5 minutes) — the ceiling on the doubling |

with jitter of ±20% on each computed delay. Those defaults suit a directory write. A
connector making an outbound HTTP call wants a longer tail, and sets one.

A failed attempt with **no next attempt time** is a dead letter — the row keeps the last
error, and the drain report counts it. `ExecutorDrainReport` returns `attempted`,
`delivered`, `retrying` and `deadLettered`, and those last two are the numbers a health
surface reports. A caller that ignores them learns nothing, which is exactly the failure
mode the older silent path had.

### Who actually retries

Dispatch is **prompt**: the drain runs inline, in the request that emitted the event, so
the common case completes before the response goes out. The outbox is the *backstop*, not
the mechanism.

The backstop needs something to run it, and this is where the reference splits across pages
in a way that genuinely confuses people. It is the **scope sweeper** — an alarm-driven
singleton Durable Object in the app's own deployment, calling `drainDue` over its
roster of scopes. Not the platform sweeper, which is a different clock doing different
work in a different place. Chapter 11 is both of them and the distinction.

### The trail joins

Splitting a change across two halves would otherwise split its audit trail. So admin rows
an executor writes carry `causedBy` — the id of the event that caused them.

That is the event id rather than a separate correlation field, because the envelope already
carries a unique kernel-stamped id, and reusing it avoids widening a frozen contract to say
something it already says.

## Platform intents: asking rather than calling

> **Target architecture.** The kick and the sweep this section describes are being replaced as the
> way an intent is delivered: a broker per tenant and app is to own it from the moment it commits.
> [What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#5-delivery-the-broker).

There is a third shape, for when a sandbox-clean app needs a privileged action —
provisioning a sibling scope, say — and holds no privilege at all.

`ctx.requestPlatform(request)` writes a durable row into this scope's
`_substrat_platform_requests` spine, atomic with the operation, exactly as `emit` is. The
platform pulls and executes it later, knowing the tenant inherently because it read this
scope's DO. Origin fields are stamped kernel-side; the call returns the new id.

Call it **after** your own permission check. Authorization is the app's decision;
isolation is the platform's. And it applies backpressure: a scope holding the maximum
pending intents throws rather than queueing without limit.

Intent kinds are a closed set: provisioning a sibling scope or a whole tenant, archiving a
scope, reconciling a managed tenant's entitlements, recording a model-usage line (chapter 14),
email sends, queued peer calls, and the `connector:<provider>` family. Chapter 7 follows
the notifications published module through those paths, and chapter 8 a call into another app.
The platform uses one more kind for its own sweep
records, and module code is refused it, so an app cannot forge a verdict about its own
schedules.

### How fast an intent runs, and the kick

An intent is **pulled**, never pushed, and by default the pull is the platform sweep: a
fifteen-minute cron on the hosted control plane (chapter 11). An intent raised at 10:01 can
therefore sit until 10:15. For an intent a user is waiting on, such as "provision my new
branch", that is too slow.

So there is a fast path, and it has three parts, each owned by a different party:

```
operation commits with ≥1 intent
  │  host fires onPlatformRequests(count, scopeId)   ← only after COMMIT, never on rollback
  ▼
vertical sets response header  x-substrat-platform-request: <scopeId>
  │
  ▼
router sees the header → waitUntil(kickDrain)  ← after the response has gone
  │  POST /internal/drain-scope {tenantId, scopeId, namedScopeId}   (service binding + platform secret)
  ▼
control plane drains the routed scope, and the named one, now
```

The header carries no payload and no privilege. Its value names the scope the intents went
into, because a worker that serves several scopes under one hostname picks the scope per
request, so the routed scope is not always where the intents are. The control plane always
drains the routed scope, and drains the named scope too when both are live installs (active,
not a preview or a fork) of the same tenant and app. It re-derives both from the directory
and simply pulls, so a forged or spurious header costs one empty pull.
The user never waits for the kick either, because the router runs it after returning the
response. With it, an intent settles in seconds.

**The part people miss is the app's.** The kernel exposes the signal and does not set the
header for you. An app opts in when it mints its stub:

```ts
const stub = await host.getScope(principal, tenantId, scopeId, {
  onPlatformRequests: (_count, scope) => c.header(PLATFORM_REQUEST_HEADER, scope),
});
```

An app that skips this still works, and its intents wait for the sweep. That is the
designed failure direction: the kick is advisory, and **a missed kick costs one sweep interval,
never an intent**. It is also why "provisioning works but takes a quarter of an hour" is almost
always an app that never wired the header, and not a slow platform.

A drain that throws leaves the intent `pending` for the next pull. After 100 attempts (about a
day at sweep cadence) it settles as `failed` and records an operational failure, so a stuck
intent eventually becomes a visible one.

### Reading the outcome

The outcome comes back. `ctx.platformRequests(filter)` reads this scope's own intent
journal — newest first, filterable by kind and status — with the `result` or `lastError`
the platform settled. That read exists for one concrete reason: a contract whose signature
request settled `failed` can say so on its own screen, instead of showing a document that
appears to be out for signature and is not. The kernel owns every write to that table, so a
status is only ever the platform's answer.

### How the platform finds out

Nothing leaves the scope inside the transaction. The intent is a row; something outside has
to notice it. Two things do, and they are not alternatives.

<ScopeDrain />

The **kick** is the fast path. The app flags its response, and the router — the one hop
that already knows which tenant and scope it just served — returns the response and then asks
the control plane to drain that scope. The **sweep** is the guarantee: every 15 minutes the
platform walks every active scope and drains what is pending, so a kick that was lost costs a
wait and never an intent.

The kick is safe for a reason worth stating. It carries no data. It names a scope, and the
control plane reads that scope itself and re-derives the tenant from its own directory, so the
most a kick can do is make a scope's own work happen sooner.

A third way is built and switched off by default: **the scope wakes itself.** After every commit
the scope makes two index-only reads, the newest intent and whether an event is still unshipped,
and arms its own alarm: two seconds for an intent, five minutes for unshipped events, so a busy
scope's lake shipping is batched. With it on, an intent runs two to four seconds after commit from
every door, not only from the one the router happened to serve, and the sweep becomes a check that
leaves work younger than an hour to its scope and still rescues anything older. An idle scope arms
nothing and costs nothing.

### The delivery broker, built and switched off

Everything above is held together by two mechanisms that were never meant to be a delivery
system: a cap on how many intents may be pending, which refuses your operation when the platform
is behind, and a kick plus a pass, which makes a message wait for a sweep that also visits
everyone else. Their replacement is built, and **it is off unless the platform's staff turn it on for a
tenant**, which they do one tenant or one app at a time. Read this as how delivery is going to
work, not how it works for you today.

A **delivery broker** is an object per tenant, app and environment. Right after a scope commits it
hands the broker what it emitted and the intents it raised; the broker stores each message once,
by id, and acknowledges in the same transaction, so a repeated handoff stores nothing twice.
Inside the platform delivery is effectively once; outward it is at least once, with an
`Idempotency-Key` the kernel sets. From there, policy is per receiver:

- **Retries** default to eight attempts, waiting one second and four times longer each time up to
  ten minutes. A server error, a `408` or a timeout retries; any other refusal goes to dead letter
  at once, since no number of attempts fixes a body the receiver will never accept.
- **A `429`, or any `Retry-After`, is a slow-down, not a failure.** No attempt is spent, and the
  receiver is sent nothing until the wait passes.
- **A failing receiver is paused.** After five retried failures in a row it is sent nothing for
  thirty seconds, then exactly one probe; a failed probe doubles the pause up to ten minutes. A
  paused message spends no attempts waiting.
- **Order is kept only where it is asked for, and only per key.** One stuck key stops that key at
  that receiver, and nothing else. When an ordered lane's head is dead-lettered, the messages
  behind it wait, because delivering past it would break the order the receiver asked for.
- **A dead letter is kept fourteen days**, and the app's Data views show the queue per receiver,
  with why each pending message waits, and the dead letters with resend and discard. Content is
  shown to the tenant's owners and admins and never to the platform's staff.

The sender's half is declared on the manifest beside the events an app emits: an ordering key (the
emitting entity, or a payload field), a time to live counted from the commit, and whether a repeat
is safe. A key that is the event's subject id is refused, because the key is stored where no
erasure rewrites it. The receiver's half is declared on each `events.consumes` entry: attempts,
backoff, jitter and order. Both are optional, and whatever is left out is the platform's default.

Each app's **`asyncapi.json`**, checked in and gated like its other emitted files, states every
event it sends and receives, with the payload's schema and the delivery policy each travels under,
and the app's `/api/docs` page offers it beside the HTTP API. That part is not switched: it is
what an app's build produces today.

The broker runs per tenant, or per app of a tenant, in one of three modes: **off**, the default; **shadow**, which records
every message and calls nothing, beside the drain that still does the work; and **live**, where
the broker asks for each intent to be run. Preview and fork scopes are always off. While a tenant
is off it costs one stored read per commit; in shadow about fourteen rows written per message. The
two pending caps give way app by app: once an app the platform names has been uploaded again with the
platform's broker, a scope that broker serves live in production is refused at no count, since the
broker paces delivery itself. The app that issues a tenant's sign-ins is left out while the broker
carries its mail. Everywhere else, shadow and a named environment included, an
operation that raises its thirty-third pending intent still fails.

## Why a published module composed by event has no exports

The invoicing published module consumes `workorder.completed` *and* `commerce.order-placed`, events from
two different domains, without importing a single type from either producer. From them it
builds a customer's **billing basis**, the lines an invoice will be issued from (chapter 14). It has
deliberately **no in-scope exports**: the app emits, the published module consumes, and the
app reads results back through the published module's own operations or by consuming its events.

That is not an omission. The published module being the only writer of its rows is what keeps
invariants like immutable-after-export safe from a half-finished caller. Chapter 7 is when
to reach for that shape versus a direct call.

## Schema versions, and why dual-emit is not available

Event payload fields are **frozen once shipped**. Rename, remove or retype means a
`schemaVersion` bump, and a bump is a **replace** — you cannot emit v1 and v2 side by side
during a deprecation window.

The reason is mechanical rather than philosophical. Consumer dispatch selects on event
*type* alone (`WHERE o.type = ?`), and the `schemaVersion` a manifest's `consumes` entry
carries is discarded at registration. So emitting both versions delivers **both** to the
same consumer. The invoicing published module's export event is meant to be consumed by an accounting
connector. None consumes it yet (chapter 14), but once one does, a dual-emit is a double
invoice in production, silently. The rule is not hypothetical either: the export event has
been through exactly one version bump, and it was shipped as a replace.

A replace fails loudly instead: a v1 consumer's strict parse rejects v2, and the event
dead-letters where somebody sees it. Loud and stopped beats quiet and doubled.

This limitation is about **in-scope dispatch**. Cross-app imports already match on
`(type, schemaVersion)`, withholding a mismatch with a dead letter. That newer transport
does not change how local consumers select their events. Chapter 8 follows the exported
event across the second database and explains its separate version contract.

## The event stream is the audit log

Because every event carries tenant, scope, actor, entity and time — stamped, not supplied —
the stream *is* the audit log. Complete by construction. "Who did what, when, to which
entity" is a query, and the answer is the same data reporting runs on.

Which is why reading one entity's history is a sanctioned projection over
`_substrat_outbox` — rule 3 bans *writes* to the spine, not reads — and why `readTimeline`
and `readHistory` exist rather than everyone writing their own `SELECT`.

The same events also leave for a longer-lived store. The sweep drawn above ships each scope's
unshipped events to the platform's Tier-2 event lake, where history across scopes and over
long periods can be queried, and marks each one shipped only after the lake has confirmed it.
A failure in between sends the same events again, which the event `id` makes harmless; marking
first would risk a gap nothing could detect. Shipping itself removes nothing from the scope:
the outbox still serves consumers, entity history, and each entity's version. A shipped event
is pruned from the scope 90 days later, so "complete by construction" describes the stream as
a whole, scope and lake together. An event that carries personal data ships with its payload
**sealed** under a key for the person it is about, so an erasure that destroys that key reaches
the lake's copy too. Chapter 13 says which reads see which part of it.

---

**Next:** [Permissions and identity →](/book/06-permissions-and-identity)
