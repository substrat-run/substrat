# @substrat-run/adapter-cloudflare

The **Durable-Object scope host** — the production backing for the same scope-host
contract the [pure-SQLite adapter](/reference/adapter-sqlite) implements. One
SQLite-backed Durable Object per scope, a durable control-plane DO for the directory, and
a stateless coordinator that mints capability stubs.

Both adapters pass the **same** [conformance suite](/reference/contract-tests) unchanged
(decision 14), so an app developed and CI-tested on pure SQLite runs on Cloudflare with
no code change. Several apps run deployed on it today, [OIDC-only](/concepts/identity)
against a shared relying party.

```sh
pnpm add @substrat-run/adapter-cloudflare
```

## The pieces

- **`ScopeDO`** — one scope = one SQLite-backed Durable Object. `defineScopeDO([…modules])`
  bundles the kernel, published modules, and the app's modules into the DO at build time (a DO
  can't receive handler closures over RPC). Each operation runs inside
  `ctx.storage.transaction(async …)` — the DO analogue of `BEGIN IMMEDIATE … COMMIT`, which
  rolls back on a throw *across `await`s* — with strict per-scope serialization, lazy
  migrations on wake, manifest guards, and the outbox→consumer dispatch loop.
- **`ControlPlaneDO`** — the durable directory: tenants, scope lifecycle, roles,
  entitlements, identities, tenant-level tuples, and the append-only admin audit log. Under
  scope-local permissions (below) it is a **write-time** authority that projects into scopes,
  not a read-time dependency — and a CP-less app binds no control plane at all.
- **`CloudflareScopeHost`** — the coordinator. Stateless (rebuilt per request); it validates
  and gates against the control plane, then mints a `ScopeStub` that RPCs `invoke` into the
  scope's DO. Implements the same `ScopeHost` contract as the pure adapter. Its `controlPlane`
  binding is **optional**: omit it (with `scopeLocalPermissions`) for a CP-less app that
  provisions via `provisionScopeLocal` and trusts the router-asserted node.
- **`createRouteResolver`** (the `@substrat-run/adapter-cloudflare/routing` subpath) — resolves
  an inbound `hostname → RouteTarget` (tenant, scope, `deploymentRef`, `verticalSlug`) for
  Workers-for-Platforms dynamic dispatch. The environment [router](/platform/router) is built on
  it.
- **`cloudflareClientContext`** / **`cloudflareGeo`** — the one place `request.cf` is read.
  Normalises the edge's geo (country, region *name*, city, timezone, continent; the `T1` /
  `XX` sentinels become null; latitude, longitude and postal code are not carried) and
  joins it to the header half from contracts (`clientContextOf`) into a
  [`ClientContext`](/reference/contracts) — the shape an app takes as operation input
  on every runtime, so a desk can show "Safari 17 on iOS · Stockholm" without knowing
  which host it is on.
- **`cloudflareRoutedGeo(cf)`** (also on the `@substrat-run/adapter-cloudflare/client-context`
  subpath) — the coarse geo the [router](/platform/router) asserts to an app: country, ISO
  3166-2 region (`regionCode` joined to the country) and continent, as codes, through contracts'
  `routedGeo`.
- **`definePlatformSweeperDO`** — the alarm-driven Durable Object that runs the platform's
  scheduled maintenance. A singleton (`PLATFORM_SWEEPER_NAME`) whose `alarm()` runs one
  `runPlatformSweep` pass — reaping expired previews, an archived scope's DO storage, and
  connection reconciliations — then re-arms itself. A DO alarm, not a cron, because a
  hosted app pushed into a dispatch namespace gets no `triggers.crons`; `ensureArmed()`
  is idempotent and self-arms from code. The workerd analogue of the kernel's node-side
  `startPlatformSweeper`.
- **`defineScopeSweeperDO`** — the *app's own* timer, and the piece a CP-less app
  cannot do without. Same singleton shape (`SCOPE_SWEEPER_NAME`, one alarm, one pass at a
  time), but the roster is this deployment's scopes and the pass is the work that must happen
  inside them: draining retryable executor deliveries and firing the
  [schedules](/concepts/modules#recurring-work-schedules) the manifest declares. The platform
  sweeper reaps and reconciles from above; this one runs *your* recurring work where your data
  is. A pushed app that declares schedules and exports none is given one at upload, as
  `SweeperDO` bound to `SWEEPER` ([`substrat push`](/reference/cli)); wire your own only to
  change what it does.
- **`defineCopyJobDO`** — one Durable Object per background scope copy, stepped by its own
  alarm: a [preview](/guide/environments-and-previews) copy too large for one request runs as
  a job (`start`, `get`, `claim`, `cancel`, `forget`) that survives the request, and a newer
  push replaces it. The control plane exports its class as `ScopeCopyJobDO`, bound as `COPY_JOBS`.
- **`defineKickCoalescerDO`** — the bound on the router's cross-app kick: one object per
  producer scope, so a burst of kicks costs the pass that started it plus one trailing pass at
  the window's end (`CROSS_VERTICAL_KICK_WINDOW_MS`, 5 s), fleet-wide rather than per isolate.
- **`analyticsEngineConnectorCallRecorder`** — the hosted recorder that writes one Analytics Engine
  point per connector call, in its own dataset. The kernel keeps the record and a no-op
  default for self-host.
- **Per-tenant stores** — `createD1TenantStores` and `createR2BlobStores`, the platform's
  reach into a minted D1 database or R2 bucket. Worth understanding for what they are *not*:
  this is the **control-plane** path — minting at provision, out-of-band SQL, ops inspection.
  Request-time access is not HTTP at all. The serving script carries a real `d1` /
  `r2_bucket` binding per store, named by the contracts helpers, attached by the control plane
  at provision and re-derived from the ledger on every serving upload. An app is *handed*
  a store; it never mints one, and never learns a database id or bucket name.
- **Scope stores** — additional storage declared per scope, reached through
  `host.getScopeStore`. With no in-process runner or explicit `transport: 'binding'`, the
  host uses the platform hop; merely supplying a control plane does not select a direct
  binding. Calls carry a signed envelope to an approved store release. Backup, restore,
  erasure, reap and metering also reach the stores. The `graph` driver is registered, but no
  release of it is approved yet, so this is implemented infrastructure rather than a store an
  app can deploy today.
  See [Scope stores](/concepts/scope-stores) for the lifecycle, dropped bindings and limits.
- **The delivery broker** — one Durable Object per (tenant, app, environment) that takes a scope's
  outgoing messages after commit and owns their delivery: retries, a pause per receiver, ordering
  per key and a dead letter kept 14 days. Production's is named `<tenant>/<app>`, as it was before
  environments; a named environment given connections of its own has a broker of its own. A
  production install hands its intents to its broker once its running version is recorded as handing
  everything to it; any other install keeps the control plane's drain. The pure host runs the same contract.
- **The directory's split objects** — a registry object and one directory object per tenant
  (K-68), created beside `ControlPlaneDO` and kept as a copy of it by a trigger-captured
  dual-write, a backfill and a comparison, each behind its own switch (`DIRECTORY_MIRROR`,
  `DIRECTORY_BACKFILL`, `DIRECTORY_VERIFY`), all off by default. The backfill remembers, per owner,
  which tables its object already holds: a table added to the mirror, or switched off and on again, is
  the only one a new run sends, and a restore of the directory still refills everything. With
  `DIRECTORY_REFILL_REMOVE`, off by default, a refill also removes from a tenant's object the copies the
  directory no longer holds (a row deleted while the dual-write was stopped); off, the comparison still
  reports them as extra, by table. The first cut-over (a verified
  tenant reads and first-writes its role definitions in its own object) is behind
  `DIRECTORY_CUTOVER`, also off. Until it is switched, the one directory is what every read and
  decision uses. Who decides a flip is `DIRECTORY_CUTOVER_AUTHORITY`: the directory by default, or,
  set to `registry`, the registry object, whose recorded want the directory then adopts.
  A provider's callback and a delivered mail name no tenant, only a connection id or a minted
  address; `DIRECTORY_CONNECTION_LOOKUP` says whether the one directory answers whose it is (the
  default) or the registry, where each tenant's object claims them.
  The access and admin logs are not copied: each is written once, in the directory, which is the only
  place that ships it to the lake. An access row is deleted there once the lake has confirmed that very
  row. A comparison and the mirror's
  status name both as not mirrored, and a directory that used to copy them drops their triggers on
  its next start and deletes nothing.
  Staff recover one split object by a point-in-time rewind, or a tenant's object from its export
  (D-78); either way the backfill then sends again what the directory wrote since. A rewind of a
  tenant that is cut over holds the tenant's first writes while it is asked, and numbers every later
  one above both what the directory applied and what the object's ledger had reached, so none is
  skipped. Its answer counts the writes the object still owed, which the rewind loses (`owedLost`).
  When the hold ends, the directory drops any answer about owed writes that it read before then and had
  not yet applied. Where the rewind's own answer is lost, the hold stays until the object is past the
  call, and the refill is asked as for an answered rewind.
- **A written RPC surface** — Workers RPC answers every function on a Durable Object's prototype,
  and TypeScript's `private` is gone at run time, so a class's internal helpers are callable by
  whoever holds its namespace. `defineScopeDO(modules, ops, { rpc: 'listed' })` serves the scope
  behind a prototype that holds only its listed methods (`SCOPE_RPC_METHODS`) and the runtime's own
  hooks, and `ListedControlPlaneDO`, exported under the name `ControlPlaneDO` in its place, does the
  same for the directory (`CONTROL_PLANE_RPC_METHODS`). The compiler holds each list to the class's
  public methods. Both are opt-in: without them, each class is served as before.
- **A supervised scope, and a supervised broker** — `defineScopeSupervisorDO` serves a fresh scope
  as a facet (`defineScopeFacet`) loaded in an isolate of its own: the supervisor keeps the
  platform's bindings, the alarm and the live-read sockets, and forwards the facet only the listed
  surface; `defineDeliveryBrokerSupervisorDO` and `defineDeliveryBrokerFacet` do the same for the
  delivery broker, whose queued peer calls the supervisor makes for it. A generated entry opts in with
  `substrat.entry.scopes: "supervised"`, and with `substrat.entry.broker: "supervised"` for the broker.
  An entry written by hand can carry the supervisor beside its own scope class
  ([`substrat.handWrittenEntry`](/reference/cli#entry)): `supervisedScopesFrom(env)`, spread into every
  `CloudflareScopeHost`, hands the host the second class where the push bound one and nothing where it did not.
  Registered with `keepObjectBrokers`, a broker object that already holds rows stays an object and every
  other runs through the supervisor (`chooseBrokerForm`). Staff can have one such broker moved into a
  facet and back, with a limit on what it may copy, and one moved into a facet put back to its rows from
  before. `BROKER_MOVES`, off by default, gates a move and shutting a broker to put it back; one that is
  shut can be put back, opened or cancelled without it. It is shown
  in local workerd; an upload carries the scope's facet only for an app the platform has opened it for, and the
  broker's only where that is opened too; `substrat push` asks first and says no before it uploads.
- **An app's routes in an isolate of their own** — `loadRoutesFacet` loads an app's routes per
  (release, tenant, app) with no network and two handles alone, each pinned to the tenant the router
  asserted: `defineRoutesLiveDoor` for a live read and `defineRoutesDoor` for the rest of the door. The
  app's door hooks run there too, through the `RoutesHooks` entrypoint (`defineRoutesHooks`), each
  handed the scope the platform opened as an RPC target (`routesScopeTarget`). So does its sample
  world's `build`, handed the world being seated (`routesWorldTarget`): an invoke as a persona seated
  there, and a grant between two of them. A generated entry opts in with `substrat.entry.routesFacet`
  beside supervised scopes; no environment ships it yet.
- **The tenant's due-work object** — `defineTenantDueWorkDO` keeps one object per tenant whose one
  alarm runs that tenant's due work, instead of a phase of the `*/15` pass (K-69): reaps, the
  cleanup after a preview copy, a custom hostname's issuance and heal, every lifecycle delivery the
  heal used to make, a scope's storage-gauge reading, an install's provision reconcile, the tenant's
  meter reading of the day, and an erasure still owed, a dependent app's or a person's. A directory write arms it after commit,
  and the pass still hands it what a missed handoff left. Reaps, copy cleanup, lifecycle deliveries
  and gauge readings are the alarm's wherever the object is bound and the deployment can reach a
  script: the pass no longer does them itself. A custom hostname's issuance and heal still move behind
  their own switches (`HOSTNAME_OWNER`, `HOSTNAME_HEAL_OWNER`, each `tenant` to move it), unset by
  default.
- **A connection's own sweep, and the index that finds what is overdue** — `defineConnectionSweepDO`
  keeps one object per connection, holding its address and its alarm and no credential. Each alarm
  runs the deployment's sweep for that one connection and arms the next, at the connection's interval
  or at the time the sweep said was worth another try, so a slow or failing connection holds no other
  behind it. The sweep is the pass's own: the attempt rows, the crash back-off, the per-connection
  budget and the operator's pause all hold. `defineTenantDueIndexDO` is one object per environment
  that keeps one row per tenant and one per connection (and the oldest pending intent per scope),
  each noting when its alarm is next due. The `*/15` pass reads from it the tenants and connections
  overdue by more than an hour, a page at a time, instead of walking every one; the scope rows are read
  with their own bound (no grace for the intent drain, `SCOPE_WAKE_CHECK_GRACE_MS` for a wake check). A note is a hint: an
  object's alarm still decides when its work runs, and a lost note leaves the index behind its object
  while the pass's own handoff still covers it.
- **An app's exit to the internet** — `defineEgressGate`, from the `@substrat-run/adapter-cloudflare/egress-gate`
  subpath, makes an entrypoint a facet's `fetch` can be pointed at. It judges only the host and the
  method of a call, never a header, a body or a credential, with the calling tenant, app and version
  and the hosts that version declares taken from the props the loading script sets. A refused call is
  answered 403 with a problem document and nothing is sent; an address literal is refused; and a gate
  whose deployment names no platform domains (`SUBSTRAT_PLATFORM_DOMAINS`) refuses every call. A
  credential reference passes through unresolved, for the fence to inject or refuse. Given a
  `tenantPolicy` port, it also holds the call to the tenant's own list for the app, asked only once the
  app's version admits the host: it narrows, and one that cannot be read refuses the call.
- **Live reads** — `host.liveReads` subscribes a principal to a scope's change feed. The
  scope checks the declared read permission before sending a hint; the client re-reads
  through its normal operation. Narrowed feeds, session expiry and per-principal socket
  limits are described under [`mountLiveReads`](/reference/vertical-host#mountlivereads-app-options).
  The pure-SQLite host has no equivalent push surface, so clients keep polling as a fallback.

## Usage (a Worker)

```ts
import { defineScopeDO, ControlPlaneDO, CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { workorderModule } from '@substrat-run/engine-workorder';

export const ScopeDO = defineScopeDO([workorderModule /*, …engines, vertical */]);
export { ControlPlaneDO };

export default {
  async fetch(req, env) {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    // authenticate → getScope → invoke (the ticket0 demo wires a full Hono API + an OIDC relying party)
    const stub = await host.getScope(principal, tenantId, scopeId);
    return Response.json(await stub.invoke('workorder/list', {}));
  },
};
```

`wrangler.jsonc` binds `SCOPE` + `CONTROL_PLANE` as SQLite-backed Durable Objects
(`new_sqlite_classes`). Run it on real `workerd` with `wrangler dev` (no account needed);
deploy with `wrangler deploy` (DO SQLite needs a Workers Paid plan).

Three options change the topology:

- **`scopeLocalPermissions: true`** turns on projection-on-write — the host projects a tenant's
  roles and tenant-level tuples into its scopes on every tenant-level write, and those scopes
  evaluate permissions from their own storage. This takes the control-plane DO off the request
  hot path (see [Permissions](/concepts/permissions#where-tuples-live-a-scope-reads-only-its-own-state)).
  Default off. Enabling it for scopes provisioned earlier wants a one-time
  `reconcileTenantProjection` back-fill.
- **`projectsVerticals`** names the apps whose scopes this host's scope namespace serves. With
  it set, the permission fan-out and the projection on provision and unarchive skip a scope of any
  other app; a scope it does include still takes a revoke. Skipping is safe only for a scope
  never projected, which keeps reading the directory. A scope of another app that is already on
  its local projection (`scopeLocalPermissions`) has no path back to the directory, so it would stop
  receiving revocations: before a host sets this, keep that scope's projection current from the host
  that serves it, or reconcile it. Unset, every scope is projected, as before.
- **omitting `controlPlane`** makes a **CP-less** app: it binds no control-plane DO, holds
  its role definitions locally, receives only scope-level assignments, provisions via
  `provisionScopeLocal`, and trusts the router-asserted node for tenancy/lifecycle. This is what
  lets an app deploy as its own isolated Workers-for-Platforms script with no platform
  binding — the shape [ticket0](/verticals/ticket0) ships in.

  A CP-less host has no directory to hold a `(tenant, scope)` pair against, so each scope checks
  the tenant against its **own storage**: the receipt written when it was provisioned, or failing
  that a role row for the tenant. A scope with **neither** is *unrecorded*, and the host refuses it
  exactly like a foreign pair — `not_found`, `unknown scope for tenant` — even when the router
  routed the request to this deployment. Routing alone does not admit it.

  The caller cannot tell the two refusals apart; the host's own log can. Every refusal of an
  unrecorded scope writes one `warn` line, `{"substrat":"tenant-unrecorded-refused", "tenantId",
  "scopeId", "door"}`, where `door` is the host method the call came through. Seeing it on a 404
  means the scope has not converged, not that the request named the wrong tenant. The platform's
  own paths record the tenant without passing that door — a provision or reconcile (every
  `substrat push` runs one), a restore or snapshot, a lifecycle delivery to a scope that already
  holds data — so re-pushing the app, or re-provisioning the scope, clears it.

## How the semantics map

| Contract guarantee | Implementation here |
|---|---|
| strict serialization per scope (K-6) | per-DO operation queue — the DO input gate over-delivers, so serialization is enforced explicitly |
| scope storage isolation | one SQLite-backed DO per scope |
| transactional operation + rollback (K-4) | `ctx.storage.transaction(async …)` — commits on success, rolls back on a throw across `await`s |
| structured-clone boundary | the coordinator→DO RPC boundary itself |
| fail-closed addressing + lifecycle gates | validated in the `ControlPlaneDO` before the stub is minted |
| permission checks | tuple checker, evaluated entirely from the scope's own storage — scope tuples written locally, tenant tuples + roles **projected** in by the control plane at write time (`scopeLocalPermissions`); no per-request control-plane read |

A host serving its own ScopeDO now records directory intent and outcome rows around scope-node
`assignRole`, `unassignRole`, `grant`, `grantToOrg`, `grantToSystem`, `grantEntityShape` and
`mintCapability`. Each pair carries one operation id; a request or uncertain outcome is not proof
of a permission change. The shared control plane still has only a module-less placeholder for a
scope served by another deployment. Until it has an authenticated permission delegation route,
those six non-mint writes keep their previous single-row audit path there, while hosted mint
still refuses before writing an audit intent. See [Permissions](/concepts/permissions) for where
the tuples live.

## Status

The shared contract suites run **green in workerd against real Durable Objects** (one
runtime-late-registration test is skipped — a deployed DO bundle is code-time), the control
plane is durable, and a fleet of apps is deployed on it. Landed since this page first
listed them as deferred:

- **Scope-local permissions** (`scopeLocalPermissions`, `provisionScopeLocal`) — the control
  plane off the request hot path, projection-on-write, and a CP-less host mode.
- **The `hostname → (tenant, scope, deploymentRef)` router** — `createRouteResolver`, feeding
  Workers-for-Platforms dynamic dispatch, with custom domains issued end to end.
- **Per-tenant D1 and R2** — minted by the platform at provision, handed to the app as a
  binding.
- **Both sweepers** — the platform's maintenance pass and the app's own scope sweep, each
  an alarm-driven singleton because a dispatch-namespace script gets no crons.
- **The outbound seams** — connector dispatch riding platform intents, the declared egress
  allowlist, and the platform email relay, so a CP-less app reaches the outside world
  without ever holding a credential.
- **The schedule kill switch, and a record that outlives the scope's storage** —
  `revokeFromSystem` / `restoreToSystem` move a hosted scope's switch in the deployment serving
  it (over `systemSwitchDelegation`), and the `ControlPlaneDO` records each switch beside it.
  `reassertSystemSwitches` puts a recorded OFF back after a wipe, a stale restore or a rewind
  (always after provisioning's seat), and `listSystemSwitches` is the fleet read of what is
  off. A point-in-time rewind replaces the scope's whole storage, so it first claims the
  scope's switched-off modules on one object outside it (`SWITCH_HOLDS_NAME`). The system door
  (`getSystemScope`, which every schedule fire, job run and module attachment open goes through)
  refuses a claimed module until a switch move lands on the restored storage, and
  `runDueSchedules` reports its schedules skipped. Each call through the door is pinned to the
  scope instance the door checked. A rewind always restarts the scope, so a door opened before
  the rewind checks again before its next call runs.
  With no delegation configured, a hosted scope's status read and re-assert refuse
  `unavailable` rather than answer from this host's placeholder namespace.

- **Scope types and child scopes** — the Durable Object runs its scope's declared type (only that
  type's modules), and a scope may have a parent on the hosted path too. Each (tenant, app,
  environment) has one home scope, found by a lookup rather than stored.
- **Work due by an event, from the scope's own alarm** — a purge, or a schedule declared
  `due: 'event'`, arms the scope's one alarm for its earliest due row and runs there, without the
  sweeper in between. The hosted control plane's uploader binds
  `SUBSTRAT_PURGE_DUE=event` on every app it uploads or serves; a job run moves to the
  alarm only once a pass has left one of the scope's `due: 'event'` schedules to it. With
  `SUBSTRAT_CADENCE_DUE=alarm` beside it, which the hosted uploader binds too (unset in a self-hosted
  adapter's own configuration), a schedule with a fixed cadence runs
  from the same alarm, its cadence after its last run, and the sweeper's pass only re-arms it. The
  platform-intent drain arms the scope's own wake too. The lake drain stays the hosted control
  plane's pass, which answers a scope's ask for it `pass`, except for a scope whose lake its delivery
  broker owns: that one leaves an event to the broker for ten minutes (`SCOPE_WAKE_LAKE_HOLD_MS`) and
  then asks for the shipment from its own wake. The `*/15` pass still runs, as the check.
- **An erasure that reaches a master's dependents** — the `ControlPlaneDO` keeps a ledger of the
  erasures owed to apps that take their people from an erased person's app
  (`_substrat_dependent_erasures`, tenant-placed for the split). Each dependent is held as owed
  before anything is erased, and leaves the ledger only once its door has answered
  ([Identity](/concepts/identity)).

Still deferred, honestly:

- the directory split is not cut over: the per-tenant objects above are copies, and only the role
  definitions of a switched-on tenant are read from them. Every other family of a tenant's rows,
  and every write after the first, is still the one directory's;
- per-jurisdiction DO ids (K-7) are not built yet;
- Shape B (DO control plane fronting per-tenant D1) is not built.
