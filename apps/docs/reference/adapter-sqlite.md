# @substrat-run/adapter-sqlite

The **pure-SQLite scope host** — real kernel semantics with no Cloudflare dependency.
One SQLite file per scope, a per-scope actor for strict serialization, a directory
database for fail-closed addressing, and a kernel-stamped event outbox.

It is **not a mock**: it is the adapter local development and CI run on, it passes the
[full conformance suite](/reference/contract-tests) that the production adapter passes, and
it is the reason the self-host and escrow story is literally true rather than aspirational.

```sh
pnpm add @substrat-run/adapter-sqlite
```

## Usage

```ts
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { UNSAFE_allowAllChecker, webCryptoSecretBox } from '@substrat-run/kernel';

const host = new SqliteScopeHost({
  dir: './data',                    // one .sqlite file per scope + _directory.sqlite
  checker: UNSAFE_allowAllChecker,  // omit for the default tuple checker (deny by default)
  secretBox: webCryptoSecretBox('k', key), // omit if you use no connectors — see below
  fetch: myFetch,                   // omit for the runtime's fetch
  permissions,                      // the vertical's definePermissions(...) value
});

host.registerModule(myModule);
host.admin.createTenant(actor, { id: tenantId, slug, name });                // tenant first
await host.provisionScope(actor, { tenantId, scopeId, jurisdiction: 'eu' }); // idempotent
const stub = await host.getScope(principal, tenantId, scopeId);
await stub.invoke('workorder/create', input);
await host.close();
```

### The options

| option | default | why it is shaped that way |
|---|---|---|
| `dir` | required | holds `_directory.sqlite` plus one `<tenantId>__<scopeId>.sqlite` per scope, and `tstore__…` files for [per-tenant stores](#per-tenant-relational-stores) |
| `checker` | the built-in tuple checker | deny-by-default on empty tuples. The permissive one is called `UNSAFE_allowAllChecker` because the name is the warning |
| `secretBox` | *unconfigured* | seals per-tenant credentials at rest. Omitted, the host **refuses to store a credential at all** rather than storing it in the clear — every other surface keeps working, so a deployment using no connectors needs no key |
| `fetch` | the runtime's `fetch` | egress for connectors, injectable so a test or a dev server can stand a provider up in memory. It is the only way to exercise a connector end to end before real credentials exist, and it stays the way to test failure paths a real provider will not produce on demand |
| `clock` | the wall clock | what `ctx.now()` reads, and what the host judges elapsed time against: tuple and session expiry, entitlement expiry, schedule cadence. Hand in a frozen or scripted clock and an expiry becomes assertable without waiting. Rows that only stamp *when* something happened (an outbox row, an admin-log entry) stay on the real clock |
| `attachmentExtractors` | none | the parsers attachment text is extracted with, e.g. `defaultAttachmentExtractors()` from [`@substrat-run/attachment-extractors`](/reference/attachment-extractors). The adapter parses no file format itself; omitted, every upload records `unsupported`, which is a valid configuration |
| `logSink` · `invocationLineSink` | the console | where `ctx.log` lines and the per-delivery / per-schedule-run invocation lines go, one JSON line each. A test passes a collector |
| `connectorCalls` | a no-op | where each connector call's data point goes. Self-host keeps the same shape and writes nothing; the hosted platform records them instead |
| `versionId` | none | the registry id of the app version this host runs, stamped into every outbox row's `version`. Handed in by the harness, never read from the directory; omitted, rows read `NULL` |
| `migrationsDigest` | none | the digest of the migration set stored for that version. A migration pass with anything pending applies nothing unless the registered set matches it; omitted, nothing is compared |
| `permissions` | none | the app's declared permission surface, the `definePermissions(...)` value `substrat push` reads. Given, `registerModule` refuses a module it leaves out, since nothing that module declares would be judged by the push or the permission diff. `pnpm lint:host-permissions` refuses an app's host that registers modules without it. Its [scope types](#scope-types-and-child-scopes), when it declares any, decide what each scope runs |
| `scopeStores` | none | the runners that answer [scope stores](#scope-stores). Omitted, every store call is refused |
| `purgeDue` | `'cadence'` | `'event'` makes a derived purge schedule run when its earliest binned row falls due, rather than on its cadence, as the hosted adapter does with `SUBSTRAT_PURGE_DUE=event` |
| `deliveryBroker` · `brokerTelemetry` · `deliveryHandoff` | off | the delivery broker each scope hands its committed messages to (K-74), where each handoff round is reported, and whether every commit is handed off or only a scope whose mode says so. Omitted, nothing is handed off |
| `intentCaps` | unset | `'broker'` lets a scope's pending-intent cap give way while its intents are its broker's (a broker given and the scope's mode `live`), as the hosted `SUBSTRAT_INTENT_CAPS=broker` does. Unset, the cap refuses as it always did |
| `ownRoles` | off | K-82: every door that writes a scope role at a scope whose roles are its own also records a `membership.roles-changed` event and a row in the scope's own admin log, and a removal raises the person's removal fence. Off, nothing is recorded |
| `secretBoxCanary` | off | whether every seal first proves `secretBox` holds the directory's key, against a canary kept in the directory, and how a directory with none is seeded. Ignored without a `secretBox` |
| `personProfiles` | none | where `ctx.personProfile` reads the platform's copy of a person, for an app that takes its people from another. Omitted, every read answers null, as it should for an app that owns its people |
| `readSignals` · `readSignalLimits` | off | signals for reads (`GET /api/reads` as a socket): a commit that changed a watched read's tables tells its page. The notes are this process's, so a host run as several processes leaves it off and its pages poll |
| `containerPasses` · `passRecords` | none · off | where the passes of a job placed in a container run (`localContainerPasses(...)` runs each in this process), and whether each pass leaves a record, read back with `jobPasses`. Omitted, a container-placed job runs through the handler `registerJob` gave it |

More exist for tests and unusual deployments. Five have defaults of their own; the rest are off
unless given:

- `scheduleClaimMs` is how long a caller's claim on one schedule's run lasts: callers that overlap on a
  scope run a due schedule once, and a run that hangs holds the claim no longer than this
  (`SCHEDULE_CLAIM_MS` by default). `beforeConnectionsEnd` is work done as a connection just before it
  ends (before a revoke, before a team is deleted, before a scope is archived), run outside any
  transaction and bounded by `beforeConnectionsEndMs` (`BEFORE_CONNECTIONS_END_MS` by default); it never holds up or undoes the change.
  `afterScopeReturns` is work done once a suspended or archived scope is active again, as the last step
  of `unsuspendScope` and `unarchiveScope`, and for each active scope of a tenant that `setTenantStatus` makes
  active again, bounded by `AFTER_SCOPE_RETURNS_MS`; it never fails or undoes the return.
- `declaredRoles` hands the host the role definitions its code declares. While its `when()` answers
  true, a check inside a scope resolves a role against them and not against the stored definition; a
  check at the tenant node, and every directory unit, still read the stored one.
  `declaredEntitlements` does the same for a tenant's entitlements, and is for the platform's own apps
  alone, not for a pushed app.

- `streamIdleTimeoutMs` is how long a streamed connector response may go without a byte before it
  errors, 30 seconds by default (`STREAM_IDLE_TIMEOUT_MS`). `attachmentTextBounds` defaults to the
  kernel's bounds and can only tighten them. `readSignalLimits` defaults to `READ_SIGNAL_LIMITS`.
- `wrapBlobStore` wraps each per-tenant attachment store.
- `secretBoxCanary` makes every seal first prove the `secretBox` holds the directory's key, against
  a canary kept in the directory.
- `personProfiles` is where `ctx.personProfile` reads a person's profile, for an app that takes its
  people from another. Omitted, every read answers null, as it should for an app that owns its people.
- `readSignals` lets a page's watched reads be told of a commit that
  changed their tables. The notes are this process's own, so a host run as several processes leaves
  it off and its pages poll.
- `ownRoles` makes every scope hold its roles as its own (K-82): each door that gives or takes a
  person's scope role records the change in the scope, beside a row in the scope's own admin log.
- `containerPasses` runs the passes of a job placed in a container, and `passRecords` writes a
  record of each pass.
- `intentCaps: 'broker'` lets a scope's pending-intent cap give way while its intents are its
  delivery broker's.

## How the semantics map

| Contract guarantee | Implementation here | In production ([the Cloudflare adapter](/reference/adapter-cloudflare)) |
|---|---|---|
| strict serialization per scope | in-process actor, one queue per scope | Durable Object single-threaded execution |
| scope storage isolation | one SQLite file per scope | one DO (SQLite-backed) per scope |
| fail-closed addressing | `_directory.sqlite` cross-check | directory + DO addressing |
| structured-clone boundary | explicit `structuredClone` both directions | the RPC boundary itself |
| stamped event envelopes | outbox table written in the same transaction | same, drained to the event spine |
| per-tenant relational store | a separate `tstore__*.sqlite` file | a minted per-tenant D1 |

## What lives in the spine

Every scope database carries the kernel's own tables alongside your module's. Module code
may **read** them for projections like a timeline; writing to them is a
[boundary-lint](/reference/boundary-lint) error, because a forged spine row is
indistinguishable from a real one.

| table | what it holds |
|---|---|
| `_substrat_outbox` | stamped domain events, with the checks that authorized them (K-34) and a `drained_at` marker |
| `_substrat_denials` | refused permission checks — recorded *outside* the transaction the denial rolled back (K-35) |
| `_substrat_refusals` | refused state changes: the entity, the state it was in and the one attempted, the operation, the guard and the actor. Never the error's message, an input or a guard's configuration, since any of those can quote what a person typed. A row is marked `drained_at` once shipped, and rows drain rather than expire |
| `_substrat_migrations` | the applied journal, per `(module, version)` |
| `_substrat_tuples` | scope-local permission tuples |
| `_substrat_deliveries` | executor delivery attempts, retries, and dead letters |
| `_substrat_attachments` | attachment records against your entities |
| `_substrat_platform_requests` | durable [platform intents](/concepts/platform) an app enqueued for the platform to execute |
| `_substrat_schedule_state` | the platform sweep's gating state, one row per *unit* it sweeps, keyed `(kind, schedule_op)`: `kind = 'schedule'` for an operation keyed `module/verb` (when it last ran, how it ended), `kind = 'freshness'` for an expectation keyed `freshness:<eventType>` (when its verdict was last recorded, and what it was — nothing ran). The `kind` column is what tells the two apart, so a schedule operation that happens to be *named* `freshness:…` gets its own row rather than sharing the evaluator's |
| `_substrat_wire_nonce_ledger` | the nonce of each signed call that changes state and that this scope accepted, so the same envelope is accepted once. One claim writes one row: it reuses the oldest row once that row's window has passed, and inserts only when every row is still live. It belongs to this store alone: a dump does not carry it, and a restore or a delete replaces it |
| `_substrat_outbox_pruned` | the outbox prune's state, one row: the highest event id a prune ever removed, so a scope walk resumed below it refuses rather than answering with a silent hole, and where a lap stopped when it hit its cap. It travels in a dump with the outbox it describes |
| `_substrat_idempotency` | recorded responses per `(subject, Idempotency-Key)`, with the request fingerprint that tells a replay from a reuse; pruned after 24 hours |
| `_substrat_job_runs` | one row per long, resumable run: its status, the resume cursor the last committed pass handed forward, a counter bag, start/end and last error. Retained after the run ends — it is what says afterwards what the walk did |
| `_substrat_job_passes` | with `passRecords`, one row per container pass: what it ran on, from when to when, and how it ended |
| `_substrat_scope_admin_log` · `_substrat_scope_membership_fences` | with `ownRoles`, the scope's own record of each role given or taken, and the fence a take raises against a late admission |
| `_substrat_job_steps` | the named steps of the pass a run currently has in flight, with each one's committed result — what makes a resumed pass skip the steps that already succeeded. Dropped when a pass commits; a *failed* run keeps its last pass's rows as the record of how far it got. Either way it holds one pass's worth of steps rather than growing with the length of the walk |

The directory database holds the other half — tenants, scopes (with the type each was
provisioned as), hostnames, apps and their versions and channels, an app's named
[environments](/concepts/deploying) (`app_environments`, with the record of the script each
serves from once it has one of its own), peer bindings, orgs, roles, entitlements, identity pools
and links, connections and their sealed secrets, subject keys, impersonation sessions
(`_substrat_impersonations`), the support grants a tenant gives an app's developers to read its
traces (`_substrat_support_grants`), the admin, access and ops-failure logs, with the keys the
admin log's archive is sealed under per owner, the daily meter readings (the scheduled pass's
snapshot and, beside it, each tenant's own reading on its first wake of a day) and the storage
gauge's samples, which the [directory lake](/reference/kernel) can capture before they are pruned.

## The host surface

Beyond `getScope`, the host implements the admin-side contract the platform drives:

- **lifecycle** — `provisionScope`, `migrateScope`, `migrationFrontier`, `close`
- **child scopes** — `getChildScope`, `getChildScopeStore` ([above](#scope-types-and-child-scopes))
- **copies** — `snapshotScope`, `importScope`, `restoreScope`, `deleteSnapshot`
  ([snapshots & test copies](/concepts/snapshots))
- **stores** — `provisionTenantStore`, `openTenantStore`, `provisionBlobStore`
- **delivery** — `registerExecutor`, `drainDue`, `executorOwed`, `executorDeadLetters`
- **connectors** — `registerConnector`, `dispatchConnector`, `getConnectorScope`,
  `getConnectorAttachments`
- **schedules** — `registeredSchedules`, `runDueSchedules`, `getSystemScope`
- **resumable runs** — `registerJob`, `startJobRun`, `runDueJobs`, `jobRuns`, `jobPasses`
- **platform intents** — `listPlatformRequests`, `listPlatformRequestPage`,
  `getPendingPlatformRequest`, `listPlatformRequestHistory`, `settlePlatformRequest`
- **attachments** — `attachments`, `getSystemAttachments`, `openDownloadLink`, `inspectUploadLink`,
  `redeemUploadLink`, `sweepOrphanAttachments`

…plus `host.admin`, the [`HostAdmin`](/reference/kernel) surface every control-plane
operation goes through.

### Scope types and child scopes

An app that declares scope types (`scopeTypes` on `definePermissions`) hands them to this
host in `permissions`. A scope's type is named when it is provisioned
(`provisionScope({ …, scopeType })`), recorded in the directory and fixed for the scope's life.
The scope then runs only its type's modules, holds only its type's roles, and answers another
type's operation `not_found`. A host given no types has one, `home`, running everything.

A child scope is provisioned with `parentScopeId`, which only the `provision-child` platform
intent sets. The host refuses a parent in another tenant or app, one that is not active, a copy,
a child of a child, and a type the parent's type does not declare as a child. Host code reaches a
child through `getChildScope`, as a person whose own grants in the child are checked. Where the
child's type declares `accepts: ['app']`, host code may also call it as the app itself
(`actor: { kind: 'app', moduleId }`): the call runs through that module's system door in the child,
and every check is the module's own `system:` grants there. A type that does not declare it refuses
the app. A child whose type accepts `parent` only refuses a direct `getScope` and a direct
`getScopeStore`. Its store is reached through `getChildScopeStore`, which judges the link as
`getChildScope` does and then spends a proof the same person minted in the child, as every store
call does. Where the child's type accepts `app`, the app reaches the store as itself too: its call
spends a proof the module's system door minted in the child, under the module's own `system:` grants
there. No person's door spends that proof, and a direct `getScopeStore` refuses the app.

As a platform directory with no modules of an app's own, the host judges a provision of that
app's typed scope by the types its deployed version declares (the serving version, else
`prod`). It also refuses a promote, or an in-place serve, of a version that leaves out a type some
scope of the app holds.

### Per-tenant relational stores

An app that needs one database per *tenant* rather than per scope gets a handle, never
a path: `provisionTenantStore` returns an opaque `ref` — here a `tstore__…​.sqlite`
filename, in production a minted D1 id — and `openTenantStore` turns it back into a store.
The prefix exists so a store file can never collide with a scope database.

### Scope stores

A [scope store](/concepts/scope-stores) is answered here by a runner, one per driver, which the
driver ships. `scopeStoreRunnersFor` reads the bindings from the app's own declaration, so
the bindings a dev host answers are the ones a push declares:

```ts
import { SqliteScopeHost, scopeStoreRunnersFor } from '@substrat-run/adapter-sqlite';

const host = new SqliteScopeHost({
  dir: './data',
  scopeStores: {
    // `graphRunner` is the driver's own factory; the map takes the runner it returns.
    runners: scopeStoreRunnersFor(manifest.runtimeNeeds.scopeStores, {
      graph: graphRunner({ dir: './data/graph' }),
    }),
  },
});
```

Two bindings of one driver share its runner. A declared driver with no runner is refused, and so
is a runner given under a key that is not its `driver`.

## Debugging is opening a file

Scope databases run in WAL mode and can be opened read-only with any SQLite tool, which is
the single biggest practical reason to develop against this adapter:

```sh
sqlite3 ./data/<tenantId>__<scopeId>.sqlite '.tables'
sqlite3 ./data/<tenantId>__<scopeId>.sqlite 'SELECT type, entity_id, actor FROM _substrat_outbox ORDER BY occurred_at DESC LIMIT 20;'
sqlite3 ./data/_directory.sqlite 'SELECT * FROM scopes;'
```

## Notes

- Uses [better-sqlite3](https://www.npmjs.com/package/better-sqlite3) (a native module).
  It ships prebuilt binaries: do not list it in `pnpm.onlyBuiltDependencies`, which would make
  pnpm run a needless `node-gyp rebuild`.
- **Single-node by design.** It preserves the serialization *semantics*, not the scale-out;
  production scale-out is the Cloudflare adapter's job. That is a deliberate split, not a
  gap — the semantics are what the contract tests pin, and they are identical.
- **One JavaScript thread owns a `dir`.** The first host to open it takes an exclusive lock
  on `_host.lock`. Further hosts on the same thread share the directory, as two apps on one
  platform directory do, and the lock is released when the last of them closes, or when the
  process exits however it exits. A host in another process, or on another worker thread of
  the same process, is refused with `conflict` (reason `host_dir_in_use`) naming the directory. The reason: some guarantees read the
  directory and a scope's file with nothing awaited before the commit, which no code on the
  same thread can interleave but a writer on another thread or in another process could. Opening
  the files read-only
  with a SQLite tool, as above, is unaffected.
- **Contract bindings converge like a deployed scope's.** When a tenant binds an install of one
  app to an install of another for a contract (`host.admin.setPeerBinding`), the host reads the
  binding list for the target from its own directory and writes the target's markers in the
  scope's own turn. It reads the list together with the contracts each caller's *running* version
  uses with personal data or as the person. A use as the person gets a `bound-person:` mark
  beside the bound marker. The offer's keys are then not seated for the calling app, and the door
  admits that app to the contract's operations only on a call it makes for a person (D-89). A
  local test that binds two apps this way needs the caller's version published, admitted and bound
  in the same directory, or the use is read as the app's own.
- The directory schema is re-applied on every open **and after a restore**, because a dump
  taken before a directory migration carries the old shape and replaying it verbatim would
  roll the schema backwards.
- Pre-release: interfaces change without notice until the first app ships.

## See also

- [Operations & the scope host](/concepts/scope-host) — the contract in prose
- [`@substrat-run/contract-tests`](/reference/contract-tests) — what both adapters must pass
- [Running locally](/guide/running-locally) — this adapter as a development loop
