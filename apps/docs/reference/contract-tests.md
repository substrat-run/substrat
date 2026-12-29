# @substrat-run/contract-tests

The **conformance suite** for scope-host adapters. Every adapter — pure SQLite,
Cloudflare Durable Objects, and any future one — must pass this suite **unchanged,
forever**. If an adapter needs the suite modified, the contract changed, and that is a
decision, not a patch.

This is the mechanism behind the platform's central promise: the guarantees are
properties of the substrate, and here is the substrate being tested for them. It is also
what makes a [third adapter](/guide/comparisons) a bounded job rather than an archaeology
project — the suite *is* the specification of what an adapter must do.

```sh
pnpm add -D @substrat-run/contract-tests vitest
```

## The suites

The package exports test *suites* built on [Vitest](https://vitest.dev); it runs nothing
itself. Each adapter calls them from its own `test/` folder, passing a factory that returns
a fresh host.

The table names the founding suites, not every one: the package exports more than a hundred,
each a narrower claim added beside the feature it holds (environments, brokers, stores, erasure,
scope types and more). `packages/contract-tests/src/index.ts` is the full list, and each suite's
own header says what it holds.

| suite | what it holds the adapter to | runs against |
|---|---|---|
| `scopeHostContractSuite` | the scope-host contract — isolation, serialization, the spine, snapshots, connectors | `UNSAFE_allowAllChecker`, so a failure is never a permission failure in disguise |
| `permissionContractSuite` | the tuple checker — roles, grants, orgs, identity, the audit and access logs | the **default** checker; the whole point is the real published module |
| `scheduleContractSuite` | registered schedules firing under the system actor | the **default** checker, so the system grant resolves for real |
| `atomicContractSuite` | `ctx.atomic` — a caught published module error discards that region's writes and nothing else | the **default** checker; the K-34 assertion needs a real authorization |
| `searchContractSuite` | the derived FTS index — triggers, tokenizers, read-after-write, and a fork that searches without a re-index | `UNSAFE_allowAllChecker`; what the index answers, not who may ask |
| `listContractSuite` | `ctx.page` — from a declaration of sortable and filterable columns, a keyset walk that never skips or repeats a row, with a count that matches the filter (#811) | `UNSAFE_allowAllChecker`; a page is a read, and the operation's own `assertAllowed` gates it |
| `inputParseContractSuite` | an operation's declared `input` is parsed by the **host**, before the guards and the handler, on every path into a scope — `stub.invoke`, not only HTTP (#893) | the **default** checker; the fixture's handlers run a real `ctx.check` |
| `entityVersionContractSuite` | `ctx.versionOf` — an entity's version is the ULID of the last event that touched it; a shred keeps it (#901) | `UNSAFE_allowAllChecker`; what the spine answers |
| `concurrencyContractSuite` | `If-Match` → `412` — the version comparison runs inside the write's own transaction, and a refused write leaves nothing behind (#129) | the **default** checker, so the precondition is shown to run *after* the permission check and *before* the guards |
| `idempotencyContractSuite` | `Idempotency-Key` — a retry does not do the work twice, because the recording is written in the same transaction as the work (#116) | the **default** checker, for the same ordering reason |
| `timelineContractSuite` | `readTimeline` / `readHistory` — the supported read of an entity's history, including the page-boundary and actor-decoding cases five demos got wrong (#800) | the **default** checker; the history half asserts the K-34 authorization stamp |
| `impersonationContractSuite` | acting as a principal with the real actor preserved — authority is the impersonated principal's, both actors are stamped, read-only holds on `ctx.sql`, the time box is checked per invoke (K-42) | the **default** checker; half the suite is that the door confers no authority of its own |
| `spineGuardContractSuite` | the spine guard on `ctx.sql` — module code cannot *write* a `_substrat_*` table through the connection the kernel hands it, and can still read one (#954) | `UNSAFE_allowAllChecker`; a forged grant must be refused by the connection, not by a permission |
| `grantExpiryContractSuite` | a grant with an `expiresAt` stops granting the moment the **host's** clock passes it — the transition, not the already-dead grant `permissionContractSuite` covers (#956) | the **default** checker, on a `manualClock` the suite advances. **SQLite only** — see below |
| `facetRecencyContractSuite` | `facetEvents` — a bucket's `lastSeen` is the **latest** event in it, not merely one of them; against the wall clock two events share a millisecond and `MIN` passes the same test `MAX` does (#1234) | the **default** checker, on a `manualClock` the suite advances. **SQLite only** — see below |
| `capabilityContractSuite` | capabilities — whoever exchanges a capability's secret acts as the capability, reaching exactly its entity subtree and keys, never more than its minter holds right now, until it is revoked or used up; the kernel stores only the secret's hash (#1672) | the **default** checker; half the suite is that the door grants no authority of its own |
| `capabilityAttachmentContractSuite` | attachments through a capability — it reads a file exactly when the checker, asked as the capability, would let it read the file's entity, and it writes no attachment at all, even carrying a write key (#1686) | the **default** checker, for the capability suite's reason |
| `becomeMintContractSuite` | a principal's `become` capability — the host's bounded mint and revoke a member invite runs: it is minted only when the minter holds everything the target holds (node-level and entity-narrowed) and never for a target holding nothing at the node or already exchanged into, yields that principal once in that scope only and only while its holdings are what they were at mint, is on the spine as `capability.become-minted`, and its revoke is bounded and reaches no `act` share and no platform `become` (#1686); its exchange by id (`exchangeBecomeLinkById`, K-61 phase 3) yields that principal once too, spends the secret with it, and refuses every other kind of capability, one minted under another label, a revoked link, a changed principal's and another scope's, their use untaken | the **default** checker; the bound is the claim. Takes the host's mint, revoke, link-state read and exchange by id beside the fixture |
| `bindingInviteContractSuite` | a binding invite — a `become` link carrying `bind: { entity }`: minted only by someone holding the binding shape's key on that record, for a record that exists and names nobody, in a scope whose reconciled registry declares the binding; its exchange sets the record's column to the claimant (exactly one row, on a table indexed by that column) and grants the shape in the same transaction, and refuses unspent when the record was bound or came to be held meanwhile, is gone, the minter lost the key, the shape stopped binding, or the grant fails; a bind link's digest is one an older host cannot match; direct grants of the shape's keys are refused; the bounded unbind releases every holder from the spine, whatever the column says and whatever keys the shape has since dropped; an erasure of the record or its person releases it after the module's hook, also when the hook deleted the row, and still after a version dropped `bind` or the shape (#1686) | the **default** checker; the bound is the claim. Takes the host's bounded mint and unbind beside the fixture, and a raw query on the scope's own storage |
| `capabilityExpiryContractSuite` | the expiry *transitions* the capability suite cannot reach without waiting — a capability's `expiresAt`, a session's TTL and a platform `become`, each beside the step before it runs out (#1672) | the **default** checker, on a `manualClock` the suite advances. **SQLite only** — see below |
| `jobRunContractSuite` | the resumable-run driver — a run stops and carries on: a step that committed before an interrupted pass is not repeated, starting a live run returns that run, and a subject erasure reaches a run's payload, cursor and step output (#1577, #1632) | the **default** checker; a job's steps act through the system door |
| `systemSwitchContractSuite` | the schedule kill switch — `revokeFromSystem` turns one module's scheduled work off on one scope, and `restoreToSystem` makes it fire again on the next pass (#1666) | the **default** checker; what the switch stops is a system principal's own `ctx.check` |
| `peerContractSuite` | the peer door — one app of a tenant calling another's operations as `{ vertical, scope }`: exactly the keys the target declared, on the spine as itself, refused on the next call after a revoke, tenant-bound, and no person crossing (#1706) | the **default** checker; a peer holding exactly its declared keys is the claim |
| `verticalResolutionContractSuite` | `HostAdmin.resolveVerticalInstance` and `resolvePeerInstance` — the kernel's one rule (same tenant, primary, active, exactly one) over each adapter's own directory (#1706), a tenant-pinned registration (#2252), and an edge per environment (D-83): a named environment calls its pair and never production, and is bound for a contract as its app's install is, to its pair, never taking more personal data or acting as the person more than production's install | the **default** checker |
| `verticalEventsContractSuite` | cross-app event delivery between two deployments — same tenant only, exported types only, only `piiClass: 'none'` carried, one effect per event and module, a watermark that only moves forward, backfill, a cut at the hop cap (#1705), and an app that keeps a copy of another app's entity (K-75) | the **default** checker on both deployments; its authority claims are about real grants |
| `deliveryPolicyContractSuite` | K-74's delivery policy, on the broker itself — retries as each receiver's policy, the pause after a run of failures with one probe after it, a 429's slow-down that spends no attempt, dead letter with resend, discard and expiry, ordering per receiver and key so a poisoned message stops only its own lane, the queue read that says per receiver and per delivery what is owed and why it waits, and its two moves: a waiting message sent now never past its lane, and a pause ended now still with one probe (#3470, #3877) | no checker: the broker is driven directly, on a clock the fixture moves, so a pause or an expiry is judged without a real wait |
| `emittedReportContractSuite` | the per-request record's scope half — `onEmitted` reports only what the operation itself emitted, not its consumers' events, a rolled-back sub-transaction's, a failed call's or a replay's; and `ScopeStub.subjectKind` (#1746) | the **default** checker |
| `moduleLogContractSuite` | `ctx.log` — the tenant, scope, operation, invocation and actor the **host** stamps on a module's line, so a reader can trust those fields without trusting the module (#1746, #1747) | the **default** checker |
| `sqlLimitsContractSuite` | the SQL limits a Durable Object enforces on `ctx.sql` — a statement over a hosted limit is refused with the hosted message on both adapters, and one at exactly the limit is not (#1741) | `UNSAFE_allowAllChecker`; the limit is the subject, not who may run the statement |
| `scopeRepointContractSuite` | which grant tuples a restore, fork or snapshot re-points at the scope it lands in — a scope-level grant moves, an entity-narrowed grant does not, however its type is cased (#1869) | the **default** checker, so it asserts decisions as well as stored rows |
| `membershipExecutorContractSuite` | the membership executor — an accepted invite assigns its tenant role, and by default joins no org, with the admin row correlated to the event; a redelivery changes nothing, a rolled-back accept effects nothing, and an invite beyond what its sender holds now (demoted, removed, or never — including while the add is held in front of its directory unit) is refused for good, on the inline path and the retry backstop alike; a removal is bounded by the remover, and an add the person was removed after — through the seam, or by any tenant-level removal, a no-op included — never lands (#1184); mounted with `orgs: 'join'`, an add joins the org and a removal leaves it only when the inviter or remover is a live member of it, read inside the unit, so a scope-level org grant is never conferred by a non-member, and a join expires no later than the inviter's own membership (#2047) | the **default** checker; the bound is a permission-set comparison an allow-all checker would always pass |
| `scopeStoreContractSuite` | scope stores through the host — the door, the address it hands a runner, the reserved operations behind snapshot, restore, reap, erasure and the meter, and a store too large for one page crossing in pages (#2213, D-69) | `UNSAFE_allowAllChecker`, with the trivial driver's runner (`counterScopeStoreRunner`) |
| `scopeStoreRunnerContractSuite` | a scope-store driver's **runner**, with no host — one object per whole address, a restart that keeps them, the envelope, and the reserved operations' shapes, including a chain of pages, a stage that changes nothing before its commit, a discard, and a selfcheck over loaded rows (#2213, D-69, #2814). A driver runs it in its own repository | no host and no checker: it takes the runner and one write, a `writeRow(n)` that writes the n-th distinct row, one read of the driver's catalog, and the whole catalog its `substrat.selfcheck` must answer; `refusedStage` (tables it refuses at commit) and `writeSubject(id)` (a row an erase removes) are optional, and the checks that need them show as skipped without them |
| `sourceReadContractSuite` | a person's proof for reading one file at a customer's own storage — minted only by a person's operation that holds the key the app declared in `sourceReads`, never for a delegated call; single use and one minute long; redeemed once, with the key checked again as the minter; settled into an audit row that holds no item id or link; one person's minute and hour counted apart for links and `process` calls (#4315) | the **default** checker; the second check at redemption is the claim. Takes the host's redeem, settle and clock beside the fixture |
| `directoryRestoreSuite` | a directory restore builds every directory table from the running code's schema, and the dump contributes rows only, by column name; a table the directory does not build is refused (#1912) | no checker: it takes a directory harness, not a scope-host fixture |
| `scheduleOverlapContractSuite` | callers that overlap on one scope run a due schedule once, not once each: the host holds a claim per schedule for the run's length and reads the last run again under it, and the claim lapses, so a run that hangs does not hold the schedule for good (#5146) | the **default** checker. Takes a third argument, `holdAtSystemDoor(host, hold)`: the adapter holds the next call at its system door, before it runs anything, until `hold` settles, so the suite can start a second caller while the first is inside its run; its factory takes how long the adapter's claim lasts |
| `scopeMembershipContractSuite` | K-82: at a scope whose roles are its own, every door that gives or takes a person's scope role records one `membership.roles-changed` event, whose id a take raises the person's removal fence to; a refused write records nothing, and a host whose roles are not its own records nothing | the **default** checker, on a host built with or without `ownRoles` |
| `declaredRolesContractSuite` | #1343: a scope whose roles are its own reads its role *definitions* from the host's code behind a switch, while who holds a role is read where it was, so a removal takes effect at once with the switch on, off, and after it goes off again | the **default** checker, on a host declaring `DECLARED_ROLES_FIXTURE` |
| `declaredEntitlementsContractSuite` | #1343: a host holding its entitlements as a constant of its code, behind a switch, fails closed both ways — a declared key is held with no grant stored, an undeclared one is not held though stored — and off, the stored grants decide again | the **default** checker, on a host declaring `DECLARED_ENTITLEMENTS_FIXTURE` |
| `supportGrantContractSuite` | D-92: a tenant gives one app's developer team a time-bound read of its traces; every move is an admin row in the tenant's log, and a read under the grant is opened only for that team, inside the window, with its own row written first | `UNSAFE_allowAllChecker` in both shipped fixtures; the grant's window and its admin rows are the claim, not a permission |
| `readSignalsContractSuite` | the signal socket of `GET /api/reads` (#4361): a host's sockets, write notes and recorded runs carry the kernel's decisions about which reads to ask for again to a page | the **default** checker, with `READ_SIGNALS_SUITE_LIMITS`; the adapter opens a socket its own way |
| `brokerModeContractSuite` | a scope switched to the broker as its real path and back (K-74): off hands off nothing, live runs each intent once, an event is handed off only where it is owed something, and a cut-over or cut-back with messages in flight loses and doubles nothing; each named environment hands off to its own broker | no checker of its own: the suite plays the drain and the control plane's answer to the live receiver |
| `brokerPeerContractSuite` | D-90's queue: a queued peer call handed off live is delivered by the broker through the platform's seam and settled once, done or refused; a crash at every step loses nothing and runs nothing twice, order holds, and a switch flipped in flight leaves each call exactly one effect | no checker of its own: the suite plays the peer target and the drain |

```ts
// packages/adapter-yours/test/contract.test.ts
import {
  connectorTestFetch,
  permissionContractSuite,
  scheduleContractSuite,
  scopeHostContractSuite,
  // …and the rest of the table above, most with the same (name, factory) signature; where a suite
  // takes more (`scheduleOverlapContractSuite`'s `holdAtSystemDoor`, a runner or a harness), its row says so
} from '@substrat-run/contract-tests';
import { UNSAFE_allowAllChecker, webCryptoSecretBox } from '@substrat-run/kernel';
import { YourScopeHost } from '../src/index.js';

scopeHostContractSuite('adapter-yours', async () => {
  const host = new YourScopeHost({
    checker: UNSAFE_allowAllChecker,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    fetch: connectorTestFetch, // the in-memory third party — see below
  });
  return { host, cleanup: async () => host.close() };
});

permissionContractSuite('adapter-yours', async () => { /* default checker */ });
scheduleContractSuite('adapter-yours', async () => { /* default checker */ });
```

Every adapter suite takes the same `(adapterName, makeFixture)` pair, except
`directoryRestoreSuite`, which takes a directory harness, and `scopeStoreRunnerContractSuite`,
which is not an adapter suite at all — a store driver runs it against its runner, and the
package holds it on the trivial driver in its own `test/`; the one thing that varies is which
checker the fixture is built with, and the table says which and why. Every
suite above is one an *adapter* runs. Two more hold an **app** rather than an adapter, and each has
its own section below: `entityCheckConformanceSuite` holds an app or published module to
[its declared entity checks](#the-entity-check-kit), and `paymentLandingConformanceSuite` holds an app
that takes payments to [filing them by `checkoutId`](#the-payment-landing-suite). The complete adapter wiring — every suite,
with the reason beside each — is
[`packages/adapter-sqlite/test/contract.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-sqlite/test/contract.test.ts),
except six suites each mounted in a file of its own, with a Cloudflare twin of the same
name:

| suite | SQLite fixture | Cloudflare fixture |
|---|---|---|
| `verticalEventsContractSuite` | [`vertical-events.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-sqlite/test/vertical-events.test.ts) | [`vertical-events.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-cloudflare/test/vertical-events.test.ts) |
| `scopeRepointContractSuite` | [`scope-repoint.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-sqlite/test/scope-repoint.test.ts) | [`scope-repoint.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-cloudflare/test/scope-repoint.test.ts) |
| `directoryRestoreSuite` | [`directory-restore-tables.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-sqlite/test/directory-restore-tables.test.ts) | [`directory-restore-tables.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-cloudflare/test/directory-restore-tables.test.ts) |
| `readSignalsContractSuite` | [`read-signals.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-sqlite/test/read-signals.test.ts) | [`read-signals.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-cloudflare/test/read-signals.test.ts) |
| `brokerModeContractSuite` | [`broker-mode.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-sqlite/test/broker-mode.test.ts) | [`broker-mode.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-cloudflare/test/broker-mode.test.ts) |
| `brokerPeerContractSuite` | [`broker-peer.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-sqlite/test/broker-peer.test.ts) | [`broker-peer.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-cloudflare/test/broker-peer.test.ts) |

The count is deliberately not written here: it grows with every merged guarantee.

### The suites the two adapters do not share

Both shipped adapters run every suite in that file **except `grantExpiryContractSuite`,
`facetRecencyContractSuite`, `capabilityExpiryContractSuite` and `supportGrantExpirySuite`
(a support grant ending on its own), which mount on the SQLite host only** — and the reason
is one property of the runtime, not four omissions. The
capability suite's expiry transitions are the grant suite's reason again: both hosts judge
a capability with one kernel predicate, which the kernel's own tests pin against an expired
row, and the moment it expires is read inside the ScopeDO. The ScopeDO's own transitions are
held in the Cloudflare adapter's `contract-hosts.test.ts` without a clock: the predicate compares a
stored instant with the wall clock, so moving the stored instant behind it is how the DO's
clock sees that time has passed. The same three clocks are covered: a capability's
`expiresAt`, a session's TTL and a platform `become`.

Each of those suites is about the *passage of time*. Grant expiry proves the transition: a
grant that is live now and denied an hour later. Facet recency proves that a bucket's
`lastSeen` is its latest event and not its first — which the wall clock cannot tell apart,
because two events emitted back to back share an `occurred_at`, so `MIN` and `MAX` return
the same string and a mutated aggregate passes (#1234). Reaching either fact by waiting
would mean a test that sleeps, so each fixture hands its suite a `manualClock` and moves it
instead. The pure host takes one (`SqliteScopeHostOptions.clock`) and stamps `ctx.now()`
from it, and judges tuple expiry, session expiry, entitlement expiry and schedule cadence
against it.

The Durable-Object host cannot offer the same option, because its elapsed-time reads sit on
both sides of a boundary. Two of them are **coordinator-side** and a clock would reach
them: impersonation-session expiry, and schedule cadence. The rest are **DO-local** —
`ctx.now()`, the permission checker's tuple expiry, the system-grant check, the projected
entitlement reads — and the ScopeDO is constructed by workerd, not by `CloudflareScopeHost`,
which only ever holds a stub. Grant expiry and the `occurred_at` stamp, the two facts these
suites are about, are both on the far side.

So `CloudflareScopeHostOptions` carries no `clock` at all. A partial one would be worse
than none: it would take the pure adapter's name and signature while silently disagreeing
with it on exactly the judgement being tested.

Both hosts run the same SQL — the expiry predicate (`expires_at IS NULL OR expires_at > ?`)
and the `MAX(occurred_at)` aggregate come from the same kernel helpers — and
`permissionContractSuite` proves an already-expired grant is refused on both, as
`scopeHostContractSuite` proves `lastSeen` is present and a real timestamp on both. What is
asserted on one adapter only is that the refusal arrives *when the clock passes*, and that
the timestamp is the *latest* one. None of these suites is mounted-and-skipped on the
Cloudflare host: a skipped test reads as coverage the adapter does not have. The suite
headers and the `clock` note in `CloudflareScopeHostOptions` carry the alternatives that
were considered and rejected. The day the DO host can take a clock, mounting them is the
whole change.

## What the suites verify

The list has grown well past the original five guarantees. Grouped by what breaks if the
adapter gets it wrong:

**Isolation and addressing**
- a write in one scope is invisible in another;
- a mismatched `(tenantId, scopeId)` pair throws rather than resolving to someone else's
  data — on `getScope`, and on every admin-side path that takes the pair (K-3);
- provisioning is idempotent, and refuses a scope under a tenant with no record.

**Transaction semantics**
- 10 concurrent read-await-write increments land on exactly 10 (K-6);
- mutating an input after `invoke()`, or mutating a returned result, never affects scope
  state — the structured-clone boundary is real on both directions;
- a throwing handler rolls back *everything* it did, including the events it emitted and
  the platform intents it enqueued (K-4).

**The spine**
- tenant, scope, actor, ULID id and timestamp are stamped kernel-side, not by the caller;
- a PII-classed event without a `subjectId` is rejected at emit;
- every allowed check is stamped onto the event it authorized (K-34), and every *refused*
  check is recorded as a denial even though its operation rolled back (K-35);
- reads of the directory and of the audit trail are themselves recorded in the access log —
  including reads *of the access log* — and never leak into the mutation trail;
- the two-tier retention split: drain to Tier 2, then prune exactly what drained, and refuse
  to prune anything undrained (K-24).

**Migrations**
- module migrations apply lazily and journal per `(module, version)`;
- the host reports a migration frontier a woken scope is never behind;
- `migrateScope` on an up-to-date scope touches nothing.

**Delivery**
- each event reaches an executor exactly once;
- a failing executor does not fail the operation that emitted the event;
- one poison delivery does not block the deliveries behind it;
- exhausting attempts dead-letters the delivery *with the evidence kept*, and a
  dead-lettered delivery is terminal.

**Export, fork, restore, snapshot** — the machinery behind
[snapshots and previews](/concepts/snapshots)
- a scope dump is complete: every introspected table is in it;
- an import round-trips into a new scope, is an independent copy, and records its fork
  provenance;
- a restore rewinds a diverged scope and it still *runs* afterwards — including the awkward
  cases: a dump missing kernel-spine tables, a child table sorting before its parent,
  a target already holding FK-related rows, and scope-level grants that must be re-pointed
  at the destination;
- a dump names each module table's indexes, triggers and views and says which of those kinds it
  looked for, and a copy, import or restore keeps them; a load that cannot keep them is refused
  before anything is dropped, naming what the scope has that would be gone, unless a person gives
  a reason (`schemaCarryContractSuite` and `moduleObjectsContractSuite` hold the rest of it);
- `bindScopeVersion` snapshots a migration-changing rebind **and only that** — the
  digest is the gate;
- the GC sweep reaps exactly the expired forks, and `gcSnapshots: false` skips it.

**Erasure** ([GDPR](/concepts/events))
- a shred redacts the payload and **keeps the envelope**, for the named subject only;
- it is idempotent, and re-running still reports the tombstone;
- after a shred what was sealed no longer opens, and nothing may be re-sealed;
- a different subject in the same scope stays fully readable;
- the spine's other copies go too, each with an untouched twin for another subject: a
  platform intent that carries the event, a failed delivery's error, and a job run's
  payload, cursor and step output;
- so does failure text that names the subject. That covers an ops-failure message, an
  issue's exemplar, a sweep record's error and the same error still queued in a
  `sweep-runs` intent. Another tenant's row is never touched, an issue exemplar is
  rewritten only for the tenant (or the platform) its writer recorded, and an exemplar
  of unknown origin is left alone;
- the scheduled pass prunes ops failures, issues and sweep runs past their retention, a
  bounded batch per table, so a large backlog drains over passes;
- the erasure lands in **both** logs — the mutation trail and the evidence-destruction one.

**Introspection and the SQL console** (§5.4, #219)
- the table list flags the spine as system;
- `queryScope` runs a read-only `SELECT` (joins included, spine readable), caps the result
  and *reports* truncation rather than erroring, and rejects every write shape — leaving no
  trace when it does.

**Connections and connectors**
- a connection is a subject that opens the door and confers nothing: no memberships, no
  roles, a grant is a separate act;
- it cannot reach a scope outside its own tenant or app, and stops working the moment
  it is revoked;
- credentials seal at rest and never come back out;
- a connection's key can be held on one entity of a scope (#4857): it reaches that entity
  and what lies beneath it and nothing else in the scope, a re-grant on another target moves
  it, a revoke takes it from whichever target holds it, and a key reserved to a system
  principal is refused there too (`permissionContractSuite`, `reservedRoleContractSuite`);
- such a grant is recorded apart from the scope-wide ones, so the directory's
  `_substrat_connection_grants` never holds a live row for it — the table code from before
  the entity reads alone (`directoryAdminAuditTransactionSuite`).

**Permissions** (the second suite)
- deny by default, reporting the checked permission and node;
- tenant roles inherit downward into scopes, with a proof path;
- scope roles stay confined to their scope;
- entity-narrowed grants resolve through declared parent edges, and expire;
- `ctx.grant` delegates and **cannot elevate** — a caller may narrow only what it holds;
- revoking a membership stops it granting but keeps it readable as evidence;
- identity is keyed per tenant: the same `externalId` in two pools is two people, and a
  tenant-bound pool refuses to enumerate tenants.

**Paged reads** (`listContractSuite`, #811)
- a module that only *declares* which columns are sortable and filterable gets a correct
  keyset walk in every scope, over indexes it never wrote;
- the sort column in the fixture is deliberately non-unique and the page sizes force ties
  to straddle a boundary — the walk that drops tied rows emits SQL that *reads* perfectly,
  so the assertions are behavioural, never string comparisons;
- the count matches the filter, and the cursor neither skips nor repeats a row.

**Input parsing at the door** (`inputParseContractSuite`, #893)
- the declared `input` is parsed by the host before the guards and the handler — so a
  malformed call is refused on every adapter, and "parse, don't trust" is not a fact about
  which substrate a tenant landed on;
- it holds for `stub.invoke`, not only the HTTP mount: a scenario test, a seed and a
  schedule all go through the parsed path.

**Entity versions and optimistic concurrency** (`entityVersionContractSuite`, #901;
`concurrencyContractSuite`, #129)
- an entity's version is the ULID of the last event that touched it — no table has a
  version column, and none is going to;
- a shred keeps the version: an erased entity can still refuse a stale write, rather than
  failing open at the moment the data was most sensitive;
- a silent mutation (one that emits nothing) does not move the version — pinned as a known
  property, not papered over;
- `If-Match` is compared inside the write's own transaction; a `412` is never a partial
  write with an error attached;
- an `If-Match` on an operation that declares no concurrency is **refused**, not ignored — a
  caller must not believe its write was serialised when nothing was compared.

**Idempotency** (`idempotencyContractSuite`, #116)
- every case counts *executions*, not responses — a host that re-ran the work and produced
  the same answer would pass a response comparison, and a duplicated work order looks a
  great deal like the original;
- a failed request leaves no recording, so the retry runs;
- a key belongs to the subject that sent it; a reused key with a different request is
  refused, never served; a replay that cannot be answered is a `409`, not a second run;
- a recorded response that named an erased subject is refused the same way: never
  replayed as the tombstone, and never run again.

**Timelines** (`timelineContractSuite`, #800)
- a burst of events from one operation shares one instant (`ctx.now()` is stable for the
  invocation), and a page boundary inside that burst loses nothing — the timestamp-cursor
  bug two demos shipped;
- `actor` decodes to the principal or the system actor, not the JSON-quoted string the
  column holds;
- a shred keeps the row: the history says something happened here, even when the payload
  is gone.

**Impersonation** (`impersonationContractSuite`, K-42)
- the permission model answers as the *impersonated* principal, resolved the ordinary way —
  a session against someone who holds nothing is refused exactly as they would be, with the
  denial recorded against both actors;
- the stamp cannot be supplied or suppressed by module code: the same handler writes a null
  stamp through the ordinary door and both actors through the impersonation door;
- read-only is a mechanism — a handler that writes with plain `ctx.sql.exec` is refused,
  not only one that calls `ctx.emit`;
- the time box is checked per invoke, so an expired session expires for the caller holding
  the stub too.

**Grant expiry under an injected clock** (`grantExpiryContractSuite`, #956 —
[SQLite only](#the-suites-the-two-adapters-do-not-share))
- a grant with an `expiresAt` is live before it and denied after it, node-level and
  entity-narrowed alike — the transition, which against the wall clock a test could only
  reach by sleeping through the window;
- expiry is judged at **check** time, not at grant time: the same grant is live again once
  the clock moves back before it, and a re-grant grants on its own `expiresAt`;
- a grant with no `expiresAt` is not touched by the clock at all.

**Facet recency under an injected clock** (`facetRecencyContractSuite`, #1234 —
[SQLite only](#the-suites-the-two-adapters-do-not-share))
- a bucket's `lastSeen` is the **latest** event in it: three events a day apart report the
  third, where `MIN` would report the first and a consumer that stopped two days ago would
  read as one that just ran;
- recency moves with the window asked about — narrowed by `until`, the bucket reports the
  latest event *inside* the window, never an all-time maximum the caller excluded;
- the payload grouping answers the same way as the envelope grouping — it runs its own
  query, so it carries its own proof rather than inheriting the other branch's.

## The entity-check kit

The suites above hold an **adapter** to the contract. The same package also ships the kit
that holds an **app or published module** to its own permission declarations — the evidence
behind the `CONFORMANCE.md` each one checks in beside its `PERMISSIONS.md`.

The problem it exists for (#747): an operation declares what its permission checks against
— `{ key, entity, idFrom }` for one entity, a bare key for the node — and nothing verified
it. A declaration of `entity: 'list'` beside a handler calling `ctx.check(perm)` typechecks
and fails *open*: everyone holding the key anywhere in the scope passes, which in a sharing
app is every member against every record.

`entityCheckConformanceSuite` reads the declared operation set and generates, for every
operation that declares an entity check, the behavioural pair that tells the two apart. A
probe principal holds the key **only** through entity-narrowed grants, never scope-wide:

- **grant on A, invoke against A → not denied.** A real entity check resolves the grant; a
  node check asks for the key at the scope, which a narrowed grant does not widen, and
  denies. This is the case that catches the node-check bug — and it fails in the direction
  nobody files a security bug about (a baffling denial, not a breach).
- **grant on A, invoke against B → a permission denial, specifically.** The breach
  direction: a handler that checks nothing, checks a constant entity, or reads the id from
  the wrong field. A business error here is a *failure*, which also pins that the check is
  the operation's first line and answers before a not-found ever can.

Neither case alone is the test; the pair is.

### Declaring the claim

The claim lives in `test/conformance.ts`, which both the vitest file and the
`CONFORMANCE.md` emitter (`pnpm lint:conformance`, `--check` in CI) import — one object, so
the receipt cannot disagree with what the suite runs. There are three helpers, because
there are three strengths of evidence, and the helper stamps the kind rather than letting a
package label itself:

| helper | kind | what it proves |
|---|---|---|
| `declareEntityChecks({ subject, operations, … })` | `driven` | the pair runs against every declared check; a wrong implementation fails |
| `declareNodeOnly({ subject, operations, because })` | `declared` | the operation set is declared and narrows nowhere — the day one narrows, the plan stops being empty and this goes red (`declaredNodeOnlySuite`) |
| `assertNodeOnly({ subject, sources, because })` | `asserted` | a lexical tripwire over the module's source for a two-argument `ctx.check` (`nodeOnlySuite`) — proves an absence on the obvious path, nothing more, and the report says so |

A driven claim, from `demos/todo/test/conformance.ts`:

```ts
import { declareEntityChecks } from '@substrat-run/contract-tests/conformance';
import { todoOperations } from '../spec/model.js';

export const conformance = declareEntityChecks({
  subject: 'todo',
  operations: todoOperations,
  // Only what each schema REQUIRES beyond the entity id — the kit reads the input
  // shape and supplies the id itself.
  inputs: {
    'todo/rename-list': { name: 'Renamed by the conformance kit' },
    'todo/share-list': { email: 'ada@example.com' },
  },
  // A declared permission is the gate an operation opens with, not necessarily the
  // whole authority it exercises. `share-list` honours `list:manage`, then delegates
  // `list:contribute` via ctx.grant — and delegation only narrows a permission the
  // caller HOLDS. The reason is required, not a comment.
  alsoGrant: {
    'todo/share-list': {
      permissions: ['list:contribute'],
      because: 'the handler delegates list:contribute to the invitee via ctx.grant, …',
    },
  },
  // What the kit cannot generate, asserted EXACTLY: losing coverage fails here until
  // this list says so, which is the gap made visible in the diff.
  uncovered: {
    'todo/set-item-done': "declares 'resolved' — the entity id is not in the input",
  },
});
```

The test file passes that same object through as the suite's options, with a fixture the
app supplies:

```ts
entityCheckConformanceSuite(conformance.subject, conformance.operations, async () => ({
  createEntity: async (type) => /* make one, return its id — fresh per case */,
  grantOnEntity: async (permission, ref) => /* the ADMIN grant, never the vertical's own share op */,
  invoke: async (operation, input) => /* as the probe principal */,
}), conformance);
```

Two more options cover shapes the plain form cannot:

- **`coEntities`** (#939) — an operation naming a *second* entity of the kind it narrows to
  (`ticket0/merge` folds one conversation into `intoConversationId`). A made-up id is
  refused before the check under test answers, so the kit creates the co-entity the way it
  creates the target, fresh per case, and grants the same keys on it. What it does **not**
  assert is that the handler checks the co-entity at all — that is the operation's own
  claim, proved where its scenario is written.
- **`refEntityType`** (#896) — a published module narrowing to a `refFrom` ref the caller supplies
  whole has no entity type of its own to name; the harness names one and `createEntity`
  makes it. A published module that cares which noun it was handed has a finding, not a fixture
  problem.

### What it reports rather than drives

A kit that quietly covered the easy half would read as "checked" when it is not, so
anything it cannot generate lands in `uncovered`, asserted against the list the author
wrote down:

- a `resolved` check — the entity id is not in the input, so the harness cannot reach it;
- an `entityFrom` field whose schema is an open `z.string()` — the kit reads admissible
  types off a literal or enum and refuses to pick one;
- an operation whose input has required fields nothing supplied.

And three guards keep the receipt honest: an `alsoGrant` or `coEntities` entry naming an
operation the kit does not drive fails (a stale note reads as coverage), and a suite that
generated no pair at all fails — silence must not read as success.

## The payment landing suite

A payment connector lands an outcome **at least once**, so an app may be told of the same payment
twice. An app that lands checkouts runs this over its own landing operation:

```ts
import { paymentLandingConformanceSuite } from '@substrat-run/contract-tests';

paymentLandingConformanceSuite('shop', async () => ({
  openOrder: async () => ({ reference: await newOrder(), amount: '10.00', currency: 'SEK' }),
  land: (change) => connection.invoke('shop/record-payment', change),
  checkouts: (reference) => rowsOf(reference), // every row, not made unique on the way
  isPaid: async (reference) => (await orderOf(reference)).paidAt !== null,
  effects: (reference) => releasesOf(reference), // what must not happen twice
}));
```

| Case | Lands | Holds |
|---|---|---|
| The same payment twice | `paid`, then `paid` again with a later `observedAt` | one row, and the payment's effect once |
| An older status late | `processing`, `paid`, then `processing` again | still paid, nothing more set off |
| Two checkouts, one order | `failed` for the first, `paid` for the second, then `failed` and a late `processing` for the first | a row each, the first still failed, and the order paid |

The second landing is never an exact copy: the connector reads the provider again each time, so
`observedAt` moves, and `paidAt` with it when there was nothing to charge. An app that compares the
whole message, or goes by a time alone, fails here.
A landing that throws on a repeat fails too, since the connector would send it again.

The contract asks for a row for every checkout that lands, also one that failed.

It does not check that the app refuses a test payment (`live`), or an amount that is not the order's.
Compare amounts as decimals (`compareDecimal`), never as text: a provider's carries its currency's
decimals, so an order of `10` is paid with `10.00`.
[`packages/adapter-sqlite/test/payment-landing.test.ts`](https://github.com/substrat-run/substrat/blob/main/packages/adapter-sqlite/test/payment-landing.test.ts)
runs it over a small shop, whose landing operation is the shape to copy.

## `connectorTestFetch` — the third party, in memory

Connector conformance needs an outside world, and a suite that reached a real API would be
neither hermetic nor able to produce the failure paths that matter. The package ships one:

```ts
import { connectorCalls, connectorTestFetch, resetConnectorCalls } from '@substrat-run/contract-tests';
```

`connectorTestFetch` is a `fetch` the host can be constructed with; `connectorCalls`
records what was attempted, so a test can assert on the request an adapter *made* as well as
the result it returned.

## The fixture modules

The suites need modules to run, and they bring their own rather than borrowing a demo's —
so a change to a demo can never quietly change what an adapter is held to:

| export | what it is for |
|---|---|
| `contractTestModules` | the standard registration set most of the suite runs against |
| `contractTestInitialModules` | the pre-migration set, for the lazy-migration assertions |
| `contractTestBareOps` | operations with no migrations, for the paths that must not need any |
| `brokenMod` | a module whose handler throws — the rollback assertions |
| `connectorMod` | exercises the connector dispatch path |
| `scheduleMod` | a registered schedule, for the schedule suite |
| `billedMod` | emits meter readings |

## Why this matters if you never write an adapter

This package is why your local test run means something. The pure-SQLite host your CI uses
and the Cloudflare host your customers hit are held to identical, executable semantics —
so "works locally" and "holds in production" are the same claim, and it is tested on every
commit rather than asserted in a README.

## See also

- [`@substrat-run/adapter-sqlite`](/reference/adapter-sqlite) — the local/CI/self-host host
- [`@substrat-run/adapter-cloudflare`](/reference/adapter-cloudflare) — the production one
- [Operations & the scope host](/concepts/scope-host) — the contract in prose
