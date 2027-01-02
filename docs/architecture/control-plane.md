---
status: built
layer: plan
description: The shared platform layer N per-app deployments sit on.
---

# Control plane design

> **Target architecture — this document describes today's shape.** The target changes where the
> directory lives ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)), how
> work reaches a scope ([target §5](../target-architecture.md#5-delivery-the-broker)) and how the
> platform and an app authenticate each other
> ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)).
> Whether each change is decided, and how much of it is built, is in
> [target-architecture.md](../target-architecture.md) and only there. A marker below stands at each
> place this document describes something the target replaces.

**Status:** partly implemented. Implements plan decision 30; kernel design log K-20.
§4.1 (tenant record), §4.2 (scope lifecycle, minus hostnames), §4.3 (entitlement store), and
§4.4 (`PlatformActor` + admin audit log) are **shipped on both adapters and covered by
contract tests**. §4.5's permission diff shipped its **build-time half** outside the console
(`tools/permission-diff.mts` → checked-in `demos/*/PERMISSIONS.md`, CI-diffed) — see §4.5.

The **directory read side** now exists — `listScopes`, `getScopeRecord`, `listRoles`, and a
filtered/paged `auditLog` — which is what the console needed and what §3.2's "only complete
inventory" claim required to be true at all. `packages/control-plane-api` is the audited HTTP
surface over `HostAdmin` (§4.5), and `apps/console` is the console: tenants, the fleet scope
directory, lifecycle, entitlements, the admin log with before/after diffs, and the review
queue over runtime permission changes.

§4.6's **staff access log** is built (K-24, #43 closed): both adapters record every
`HostAdmin` read into `_substrat_access_log` — actor, method, the tenant/scope asked
about, a bounded parameter summary, and the result count — reading the log is itself
logged, and the permission suite in `packages/contract-tests` holds all of that. K-35's
refused checks are built too, in the scope-local `_substrat_denials` twin §4.6 describes,
with the reader #867 gave it. So is the retention half: the
platform sweep's last phase (`packages/kernel/src/platform-sweep.ts`) ships drained
batches to Tier 2 as `access-log/<firstId>-<lastId>-<digest>.ndjson` in R2 and prunes what it
shipped, and old batches age out of R2 on their own window
([#557](https://github.com/substrat-run/substrat/issues/557)). What is **not** built
is a read surface: the log is queried through `HostAdmin.accessLog`, with no HTTP route
on `packages/control-plane-api` and no console view — an incident is answered from the
adapter today, not from the console.

§4.7's **hostname map and router** are built: the directory data and its lifecycle in
both adapters, and `apps/router` — the environment-wide worker that resolves a hostname
and dispatches over a service binding. The staff actions are on the audited HTTP surface and in
the console's **Domains** view, and the console's per-scope portal link now reads the
scope's canonical hostname instead of a `VITE_PORTAL_BASE` env var. Hostname
**provisioning** is now built (#305): binding a custom domain drives the Cloudflare for
SaaS custom-hostnames API through `pending → verifying → active|failed` — DNS-record
issuance on bind, and a scheduled reconcile pass that polls validation + cert state (no
more setting `active` by hand). A PLATFORM hostname under a base domain we control still
rides the wildcard and skips issuance. Registrable-suffix (PSL) isolation is enforced at
bind (`@substrat-run/psl`), so a custom domain that is a bare public suffix is refused.
The `verifying` state and the `custom_hostname_id` / `validation_records` columns are
the issuance record. §5's two computable meters are now read and rendered
([#38](https://github.com/substrat-run/substrat/issues/38)); §5 says which parts of meter 3
are computable now (all but exact API counts) and why meter 4 is not.
Also still unbuilt: **capability-grant enumeration** — a grant is a tuple in the
scope's own database, so listing them needs §5.4's admin-query RPC, unlike roles which are
directory-local (this is the sharpest remaining consequence of §7's "no back door into scope
DBs"); and **four-eyes approval**, which §6 says the action list should settle — the action
list is now real (kernel open question 14). §2's "the tenant does not exist" finding is
**historical** — it is what this document caused to be fixed; it is kept because the argument
for the shared layer still reads from it.
**What this is:** the **shared platform layer that N per-app deployments sit on** —
the tenant registry, scope lifecycle, entitlements, custom hostnames, the audited admin
surface, and the console over them. Plus what is deliberately *not* built: billing.

Read alongside [kernel-design](kernel-design.md) §3.2 (directory), §3.3 (provisioning
lifecycle), §5.4 (operating the scope fleet), §5.5 (deployment topology), and
[master-plan](../master-plan.md) §9 (the four meters).

---

## 1. The frame: one platform, N deployments

§5.5 pins **one kernel-runtime deployment per app** — separate DO namespaces,
separate code, per-app blast radius and versioning. It is tempting to read that as
"every app replicates the platform." It does not, and the distinction is the whole
design:

| Layer | Shared (kernel-owned) | Per-app |
|---|---|---|
| Routing | Router worker resolves `hostname → (tenant, scope, vertical)` (§5.5) | — |
| Custom domains | Cloudflare for SaaS: custom-hostnames API, DNS validation, cert lifecycle — part of **scope provisioning** | — |
| Tenancy | Tenant registry, scope directory, provisioning lifecycle | — |
| Identity | Auth callbacks, principal derivation, capability minting (D-16) | — |
| Entitlements | The store; the module-load gate (D-20) | The `entitlementKey` each manifest declares |
| Analytics / history | Outbox → Pipelines → Iceberg; Tier 2 (§5.3) | — |
| Admin | This document: console, audit log, admin-query RPC | — |
| **Execution** | — | **The scope-DO class**: kernel + published modules + that app's modules, and their migrations |

Everything an app would hate to rebuild is already shared. The *only* per-app
thing is the code that executes inside a scope. **The DO class is the app binary; the
platform beneath it is one platform.** The router already returns a `vertical` — multi-
app is designed in, not bolted on.

**The control plane is that shared layer.** Not an admin screen with a database behind it —
the layer that makes N independently-versioned, independently-owned app deployments
behave like one product. Orchestrating those N deployments (open question 9) is therefore
not a footnote to this design; it is the thing the design is *for*.

### 1.1 Why the deployments do not merge

Collapsing the N scope-DO classes into one shared deployment buys a single deploy to
operate. Rejected, on the layer it would damage:

- **Migrations become globally ordered across unrelated apps.** Every scope would
  carry every app's modules, and module registration order is already a migration-
  ordering contract. A change to app B's migration list would touch app A's
  scopes.
- **Blast radius merges.** A bad deploy of B's module code takes down A's scopes — the
  exact property §5.5 splits deployments to keep.
- **Versioning goes lockstep**, and this is the disqualifying one. A shared binary means
  every app upgrades together — but per §9's ownership map, apps are owned by
  *different companies*. Forcing one company's app to upgrade because another shipped
  is push-upgrade-across-a-fleet-you-don't-control: §7.8 and open question 12 name it as
  *the most documented failure mode across every platform ecosystem studied*. Adopting the
  Odoo/SAP treadmill to save operating a deployment is a bad trade.

The coherent counter-design is a shared bundle where the entitlement store registers only
the relevant app's modules per scope. It is not stupid — it is how ordinary
multi-tenant SaaS works — but it converts a **structural** guarantee into a **config**
guarantee, the move this codebase refuses everywhere else (K-8 bans the raw DO namespace
binding rather than trusting app code not to use it; K-3 fails closed rather than
trusting the caller). It also puts every app's code in every isolate, against a real
Workers bundle ceiling as published modules accumulate.

**A third shape exists, and this section predates it.** Durable Object facets (Dynamic
Workers, open beta) would allow *one supervisor loading N independently-versioned app
bundles per scope* — which is not the shared bundle rejected above, and dodges all three
objections: migrations stay per-facet, code blast radius stays split across worker versions,
and each bundle pinning its own published module versions makes per-app upgrade cadence
structural rather than incidental. It is not adopted, and the argument above stands for now
— but the reasoning is "one bundle with everything compiled in is wrong," not "N deployments
is the only answer." See [generated-verticals](../strategy/generated-verticals.md) §6.3, which is where
the pressure to revisit will come from, and §3.2 there for why facets do *not* buy
untrusted-app safety.

## 2. The finding this starts from

**The tenant does not exist.** §3.2 specifies the directory as "the **only** complete
inventory of tenants and scopes, and the input to reconciliation, migration sweeps,
billing, and ops." What is implemented is the *scope* half of that sentence. There is no
`tenants` table in any adapter: a tenant is a foreign-key string on scope rows and a
subject in tuples. The `tenant` schema in `packages/contracts/src/tenancy.ts` — slug, name,
status, createdAt — is parsed by nothing and persisted nowhere. You create a tenant by
provisioning a scope with a ULID nobody has used before.

The hole runs through the whole shared layer:

| Designed | Implemented |
|---|---|
| Tenant registry (§3.2) | — nothing; tenant is an FK string |
| Lifecycle `provisioning → active → suspended ⇄ active → archiving → archived` (§3.3) | `provisionScope` only; `status` exists, nothing transitions it |
| Entitlements gate module loading (D-20); `manifest.entitlementKey` on every module | The field is declared and **read by nothing** |
| Audited admin-query RPC in an ops console (§5.4, plan §6) | `HostAdmin` — five methods, no caller identity, no record |
| Active-scope billing meter (§9; §3.3 "keeps the meter honest") | No meter, and nothing ever leaves `active` |
| Hostname → (tenant, scope, app) map as directory data (§5.5) | — |

The console is not a feature on a finished kernel. It is what forces the shared layer that
a year of decisions already specified to actually get built. The UI is the cheap half.

## 3. What can be an app, and what cannot

The admin's two halves have different answers, and conflating them was an error worth
naming.

**The effecting half cannot be module code.** Provisioning, suspend, archive, entitlement
flips, hostname issuance, the admin-query RPC — these mutate the directory and reach into
*other deployments'* DO namespaces. Module code cannot do this and should never be able
to: an app's app worker holds exactly one privileged binding, a service binding to its
own kernel entrypoint, and **never a raw DO namespace binding** (K-8). An admin app
would run in its own deployment, in its own DO namespace, and would have no addressable
path to another app's scopes. It is not *dangerous* — it is **impotent**. Granting it
the path means building the out-of-band control plane anyway, with extra steps.

**The record-keeping half can be an app**, and probably should be, eventually. The
tenant registry, plan and contacts, staff roles, and the admin action trail are ordinary
scope-shaped data. A "platform tenant" scope would get the outbox (audit for free),
the tuple engine (staff permissions, and the permission-diff checkpoint on real
machinery), and migrations — from the kernel, rather than reimplemented beside it. The
tell that this is right: §4.4 below proposes an append-only admin log, stamped
platform-side with actor/action/target, which the caller cannot forge. *That is
`_substrat_outbox`.* Rebuilding the kernel's audit mechanism next to the kernel is a smell.

The bridge between the halves is a pattern the plan already owns — **D-18's triage rule:
effects on the outside world are connectors.** The control-plane app emits
`tenant.provision_requested`; a privileged executor outside module code consumes it, acts
through the host admin surface, and emits the result back. Module code still never obtains
a cross-tenant stub, so K-3 and K-8 are untouched.

**That executor is now built** (K-22 §4.2, #61), for membership rather than
provisioning: `host.registerExecutor(id, eventType, handler)`, dispatched inline after
commit with the outbox as the retry backstop, and stamping `causedBy` on every admin row
it writes so the split trail joins. Provisioning would be a second registration on the
same mechanism, which is what "not a one-off" meant.

**Sequencing, honestly.** The split is more elegant, it dogfoods, and the dogfooding is a
sales asset. It is also more moving parts: provisioning becomes async (compatible — §3.3
already requires idempotent and journaled — but *suspend-for-incident* being async is worse
than a synchronous call); the audit trail splits across the app's outbox and the
executor's log and needs correlation; and there is a bootstrap chicken-and-egg (who
provisions the platform tenant's scope? an out-of-band seed — trivial, but real). Against
that, the hand-rolled audit log the split would save is perhaps fifty lines.

So: **build the effecting half out-of-band now** — there is no alternative — and treat
record-keeping-as-an-app as a sequenced option, taken when the platform tenant holds
enough data to earn a deployment. Decide it at the second app, which is also when
open question 9 stops being theoretical. What must *not* happen is writing "the admin is
never an app" into the log: it is false, and it forecloses the dogfooding.

**Taken (D-31, [membership.md](membership.md)).** The trigger fired earlier than this
section predicted, and for a different reason: self-service, not accumulated data. The
effecting/record-keeping line above is unchanged; what moved is that membership, invites
and plan-shaped entitlements turn out to be published modules with two consumers (the admin and
every hosted app), and that membership is not reachable from module code at all —
see membership.md §4 for the kernel seam that blocks it.

## 4. What gets built

### 4.1 The tenant record

A `tenants` table in the directory, persisting the `tenant` contract that already exists.
`createTenant` becomes a real idempotent control-plane operation instead of a side effect
of minting a ULID.

`status: active | suspended | deleting | reaped` acquires meaning: `suspended` fails `getScope`
for every scope under the tenant — fails closed, the same path as K-3 — which is what makes
non-payment or an incident containable without deleting anything. `deleting` and `reaped` are
the tenant delete lifecycle; see §4.8.

### 4.2 Scope lifecycle

> **Target architecture — the target changes how a lifecycle change takes effect.** A suspension
> reaches the router through the edge read model, and the heal that delivers a lifecycle to a scope
> again stops being a phase of a pass over every scope
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)).

Implement the §3.3 transitions that exist only on paper: `suspend`, `unsuspend`, `archive`,
`unarchive`. Two properties carry over from the design doc and must not be quietly softened:

- **Un-archive is a restore, not a flag flip.** §3.3 says so, and §9's meter depends on it:
  if archiving is free to reverse, "active scope" is not a number anyone can charge on.
- **Jurisdiction is immutable** — fixed at provisioning (K-7). The console displays it and
  offers no edit affordance.

Hostname provisioning (custom-hostnames API, DNS validation, cert lifecycle) is part of
this lifecycle, per §5.5 — it is control-plane work, and the `hostname → (tenant, scope,
vertical)` map is directory data the router reads.

#### A suspension reaches a CP-less deployment ([#1713](https://github.com/substrat-run/substrat/issues/1713))

A suspended or archived scope, or any scope under a suspended or deleting tenant, runs none
of its work. On a host with a directory, `getScope`, `drainDue` and the sweep read that
directory. A hosted app has none, and the router's gate (#1730) only ever meets a
request. The deployment's own timer, its retries and its background work never pass through it.

So the platform **delivers** the lifecycle. After every scope transition, and after a
tenant transition (fanned out to every hosted scope under the tenant), the control plane
posts the scope's state, `{ scope, tenant, at }`, to the deployment's `/internal/lifecycle`.
The deployment stores it in the scope's own storage. It is a state, not a toggle, ordered by
the directory's own revisions and never by a clock: each scope transition bumps the
scope's revision, and each tenant status change the tenant's, in the same transaction as
the change. The scope keeps a delivery only when it is strictly newer on one revision and
older on neither, so two transitions' overlapping deliveries settle on the later one
whichever lands last. A directory restore rolls those counters back with everything else,
so every restore also mints a newer **epoch**, compared before the counters: the restored
directory's deliveries outrank whatever the history it replaced delivered. The epoch
describes the directory's store, not its data, so no dump carries it. A restore onto a
fresh directory object has only the clock to mint from, which may be behind an epoch a
scope already holds; such a scope refuses the delivery and answers what it holds, and the
directory then raises its epoch past that (monotonically), re-reads its own store and
delivers what it says. The raise is bounded: only a directory that has been restored raises
at all, and never past an epoch more than a day ahead of the clock, because the deployment
answering is the app's own code and an epoch is a mint time. Anything else is an
ops-failure row (`scope.lifecycle` / `foreign-epoch`) and no raise.

This rests on **one authority per environment**: the directory is the singleton
`CONTROL_PLANE.idFromName('control-plane')`, so a restore, even onto an emptied object,
replaces that one writer rather than adding a second, and every raise delivers what the
current store says. Two control planes healing one dispatch namespace at once is a split
brain that would corrupt far more than lifecycle. It is out of scope here, because fencing it
in lifecycle alone would guarantee nothing.

- **One gate.** The CP-less host's `assertLive` reads it at every door that runs the scope's
  work: a request's stub, attachments, a capability or impersonation session, a peer call,
  a subscription, the system door a schedule and a job take, the retry driver, the job
  runner, and the connector doors the platform's connector pass reaches (invoke, land and
  open bytes). It refuses in the directory's own words. An operator's reads (dead letters, job
  runs, platform requests) stay open.
- **Deferred, never dropped.** The sweeper skips a held scope whole. `runDueSchedules`
  reports every schedule `skipped` with `lifecycleHeld` and moves no cadence row. The
  executor drain attempts nothing, so every due delivery stays due. The first pass after
  the scope is live again does what it deferred, and does it once.
- **A missed delivery heals.** A failed delivery never refuses the transition: the directory
  moves and the router refuses at once. Instead, the failure lands as an ops-failure row and
  no receipt is written. The cron's heal pass re-delivers to every hosted scope whose
  receipt (`scope_lifecycle_receipts`: the statuses and the full revision the deployment
  acknowledged) differs from the directory, to every scope with no receipt once the directory
  has been restored, and again to every scope held now. That second rule puts a hold back on a store that a carry or a restore landed
  without one.
- **The platform's own drain waits too.** A held scope's platform intents (a connector
  delivery the control plane runs on the app's behalf, a sibling to provision) are
  listed, so the backlog still counts them, but never run or settled, so no attempt counts
  toward the give-up ceiling. `PlatformDrainContext.lifecycle` carries the scope's and the
  tenant's status from the directory, and the drain is the one place that judges it.
- **Loads.** The stored lifecycle travels with a dump onto the same scope. A load keeps the
  newer of the store's and the dump's, so restoring a backup taken before a suspension does
  not lift it. A copy never inherits its source's lifecycle.

#### A reap leaves a recoverable copy ([#493](https://github.com/substrat-run/substrat/issues/493))

`reapScope` is the one lifecycle step with no undo: it frees the scope's Durable Object
storage — Cloudflare never garbage-collects a DO, so an archived app's bytes persist
forever otherwise — and the row survives only as a tombstone. Before #493 the copy that
made that survivable was **the operator's job to remember**, taken from a different
surface, which is a guarantee only for as long as nobody is in a hurry.

So the copy moved into the route. `POST …/scopes/:s/reap` writes a **full-fidelity dump**
to a platform-held store *before any byte is wiped*, and records its address on the
reap's admin-log entry (`after.backupRef`, `null` when none was taken — "nobody backed
this up" is a fact the witness states, not one an operator infers). The ordering is the
whole guarantee: a store that throws aborts the reap with the scope intact, answered as a
`502` that says so rather than a bare 500.
A reap takes the copy unless the body says `backup: false`; on a plane with no backup store it is refused (`501`), and `backup: false` is what reaps there. An archive that asks for its copy first refuses in its own words: it was not archived and still serves.

Three decisions worth not re-litigating:

- **A dump, not a snapshot fork.** The cheap move — fork the scope before reaping — fails
  the case the flow exists for. `orchestratedSnapshot` provisions the fork *inside the
  app's own deployment* and activates it, so its bytes live in the very deployment a
  retirement is about to delete, and it counts as a live scope in `countScopesForVertical`
  — re-blocking the `deleteVertical` the reap was clearing. A dump leaves the deployment,
  and `POST …/backups/:capturedAt/restore` loads it back, so export → store → restore is the
  round trip that closes.
- **Stored a page at a time** ([#2839](https://github.com/substrat-run/substrat/issues/2839)).
  A scope past one Durable Object RPC (32 MiB) cannot be read whole, so the backup moves out
  of the deployment as a paged copy does (#2450, with its capture, so a scope taking writes is
  still copied as of one moment). Each page and each batch of writes caught meanwhile is one
  sealed object, and a manifest at `scopes/<t>/<s>/<capturedAt>.json`, written last, makes them
  a backup: a copy that did not finish has none, so it is never listed and never lets a reap
  wipe. The restore stages the entries back at the deployment, which loads the stage, and the
  reap's `backupRef` names that restore route. `GET …/backups/:capturedAt` serves only a copy
  stored in one entry, and answers `413` for one stored in several. A scope's stores (D-69,
  [#2872](https://github.com/substrat-run/substrat/issues/2872)) are stored the same way: each
  store page is its own `store-page` object, and the manifest holds only a descriptor per store
  in `storeEntries` (binding, driver, stage, entry count, revision), never the store's rows. A
  restore reads those pages one at a time, so no call holds a whole store. Limits that remain:
  the backup and its restore each run inside one request, which moves at most 300 store pages or
  20 s (past it the move is refused with nothing changed, 409), and a scope that keeps writing
  faster than the copy catches up is refused after three attempts (409), which aborts a reap that
  asked for a backup. A copy written before #2839 is one whole dump at the manifest's key, and
  reads, serves and restores as a copy of one entry; a manifest written before #2872 has no
  `storeEntries` and carries its stores inline in `stores`, which a restore still reads.
- **A copy that does not hold what the reap wipes refuses the reap** (409, nothing wiped and no
  backup kept). The backup reads the one script the scope routes to, and that can be the wrong
  one in two ways. A store the scope was moved to without its rows is empty: no migration,
  grant, event, schedule or module row. And a *kept* copy in another script (#1722) holds
  writes the routed store never took, while the reap wipes every script the copy ledger names;
  the refusal says how many there are. Each store named is asked whether it still holds its
  kept copy, so resolving one lifts the refusal, and a store that cannot answer refuses.
  `backup: false` is the way past both. A scope that never had a version has nothing to lose,
  so its empty copy reaps. A retry of a reap that wiped and then failed finds an empty store
  too: it goes on, and names the backup the first try took. Not caught: an `eligible` copy the
  sweep has not judged yet and a `retained` one, which a reap also wipes; and a store that was
  provisioned and never got the old rows, which has its migrations and so looks like any unused
  app. The retention sweep takes no backup, so neither check is in its way.
- **An archive may ask for its copy first** (`POST …/archive` with `{ "backup": true }`): the copy is
  taken and checked while the scope still serves, and one that cannot be taken (no store, a copy that
  does not hold the data, an app too large for one request's budget, a pinned jurisdiction) refuses the
  archive with the scope as it was. The dashboard's delete and bulk retire and the console's retire send
  it. The reap still takes its final copy after the archive, when nothing can be written. A copy past one
  request's budget is refused as `backup_too_large`, and the reap takes it in the copy job only when asked
  (`POST …/reap` with `{ "copyAs": "job" }`, an option no other caller sends): it answers `202 copying`
  until a whole, checked copy captured after the archive exists, wipes nothing meanwhile, and a call after
  that copy is whole wipes on it. The copy is made before the hostname guard, so with a name still bound the
  reap refuses `names_bound` with the copy whole, and the caller unbinds and asks again. The dashboard's
  delete of such an app takes it offline plainly, asks for the job, and says so; the record goes after
  the wipe, its snapshot forks go after it too, and a repeated Delete goes on from where the copy is. Until the wipe is done the app still counts toward the team's storage (intended). Once deletion has begun the dashboard's record of the app is marked (`failed`, `delete_unfinished`) before its names go, and the lists, the registration passes, Retry and recovery all leave it alone; if staff bring the archived scope back after that, the row stays "Deletion not finished" until Delete is pressed again, and nothing un-marks it by itself. The staff way past a refused copy is
  still explicit: a plain archive (the console's Archive, which sends no body), the copy taken as a job
  (`POST …/backups`), then the reap with `backup: false` naming that copy (D-71).
- **A fork's delete may take a copy first** (#5537): `POST …/scopes/:s/delete`, with an optional `{ "plan": … }`. The plan is
  compared as an archive's is, before the copy and again after it; the copy is taken and checked while the names are still bound, and
  one that cannot be made refuses the delete with the fork as it was. The console's retire and the dashboard's Retire use it.
  `DELETE …/scopes/:s` is unchanged and takes no copy. It is a route of its own rather than a field on the `DELETE`, so a control
  plane that cannot take the copy has no route to act on: a newer client is refused there and nothing is deleted.
  **No route reads a deleted fork's copy**: the fork's row goes with it, and the backup download and restore look that row up,
  so the object is only held, for up to `FORK_DELETE_COPY_DAYS` (30, K-84's window). An erasure of a person does not rewrite a
  stored copy. No procedure for bringing such a fork back is written.
  A fork holds a copy of real people's data, so **a refused copy is never a dead end**: the refusal is marked `copyRefused`, and
  `{ "withoutCopy": { "reason": … } }` on the same route then deletes the fork without one, the reason going into the
  `deleteSnapshot` audit entry. The console (on a single
  retire) and the dashboard's Retire offer it only after such a refusal, behind a typed phrase. A delete of an app still takes its
  forks with it and asks for no copy of them.
- **A retirement may be held to the plan the person confirmed** (#4696). `GET …/retire-plan` answers the
  scope's family (its unreaped children and itself), each member's status, archive time and archived-from
  status and whether it is a fork, every name bound to them, and `plan`, a digest of all of it. The whole
  answer is sent back as `plan` (a plan whose digest is not its contents is refused `400`). The archive
  checks it before its copy and again before the transition, and answers the plan it left; the reap checks
  it before anything and again once every copy is whole. A moved plan refuses `409 plan_changed` with
  nothing done, naming in words what joined, went or changed state and which names were bound or released
  (`changes`), and carrying the current plan. The reap admits a plan that only shrank — members reaped and
  names released since, nothing added and nothing left in another state — because it then removes less
  than was confirmed. With `plan` and `releaseNames: true` the reap releases the plan's names itself, after
  that second check, so a copy that fails leaves every name bound (`backup: false` with it is refused). It
  releases only the confirmed plan's names, each judged just before its own unbind: a name bound after the
  second check is refused there (`plan_changed`, naming it) and stays bound, and nothing is wiped. Every
  stop after the release says what state it left: a release that stopped part-way (`names_not_released`)
  leaves the scope archived, its copy kept, nothing wiped and some names possibly gone; a wipe that fails
  after the names went (`wipe_unfinished`) leaves the scope archived, its names released and its copy kept,
  with members reaped before the failure gone from the family. In both, the same request run again finishes
  it, taking the copy again. The console sends the plan from every retirement it offers (Reap, and the single
  and bulk retire); a fork's delete has no plan on the plane, so the console reads the plan again just
  before it and refuses a moved one. A request without `plan` is as before; making it required is a
  separate decision. Not covered: a change to the family or a state after the second check, and a name bound after its
  member's names are all released and before the wipe (no lock spans the directory, the storage and the
  routing), a fork's change between the console's read and its delete, and a status left and
  returned to without an archive, which the record does not count. A fork's delete takes no copy, as before.
- **Full fidelity, never masked.** The `GET …/export` route masks by default because it
  hands bytes to a *caller* (§6's governed pull). A backup goes platform→platform and is
  never handed out, so the masking default does not apply — and a masked dump restores a
  structurally-valid but factually wrong scope. A backup that cannot restore is a false
  promise, and the promise is the point.
- **The tenant reap defaults the other way.** §4.8 is partly an Art. 17 erasure path, so
  `POST /tenants/:t/reap` takes **no** backup unless staff explicitly ask: silently writing
  a customer's data into a bucket the reap does not clear would defeat the request it was
  made to satisfy. Retiring a tenant and erasing one are different acts, and the default
  should be the safe one for each.

Asking for a backup where the platform has **no** store configured is refused (`501`),
never silently skipped — the console always asks, so a control plane deployed with the
bucket unbound fails loudly instead of quietly dropping the guarantee. Retention of the
stored copies is an **operator-chosen window**
([#557](https://github.com/substrat-run/substrat/issues/557), the leg
[#36](https://github.com/substrat-run/substrat/issues/36) left unmade):
`SCOPE_BACKUP_RETENTION_DAYS` names how many days the sweep keeps a copy, and unset —
the default — keeps a living app's copies for good, the same opt-in posture as the reap windows. (Erasure does not wait for it: #37
seals per-subject payloads under per-subject DEKs, so an old copy's PII exposure is
bounded by key destruction — this window is the cost/hygiene bound, not the privacy one.)
`GET /platform/retention` returns the backup and archive (§4.4) windows to staff. A zero-day
backup window allows removal on the next sweep. The archive window (`SCOPE_RETENTION_DAYS`) is a day at
least: `0` reads as unset. Past it the sweep reaps an app only on a whole copy taken since its archive, and
takes none itself: an app without one stays archived and is recorded as a failure for staff, asked again a day later, until
one is taken. A copy counts only if it will still be there 30 days after the reap: with `SCOPE_BACKUP_RETENTION_DAYS` set, one older than that window less 30 days does not (the age prune deletes it at the window, whatever end the reap gave), so a window under 30 days leaves no copy the check can count, and the failure record says so in those words. An app refused on seven asks in a row files, on the eighth, one more record, `scope.retention-waiting`, which the staff failure digest mails. A copy also counts only if it was taken at the scope's current erasure epoch: each copy carries the epoch read before its first page, every erasure in the scope (a subject's shred, a dependent app's erasure of a person, a restore's re-erasure), and a removal of a member, role, grant or capability made while the scope is being moved to another script, moves the epoch, and a copy without the field, or from before either, does not count, so the sweep asks for a fresh one. A platform with no backup store reaps none by the window; a person's reap with `backup: false` is the only wipe without a copy. A null field means that window is unset. A null
response means the host did not report its policy.
**The copies a promote takes are the exception (K-79).** Each is born with its own end, 30 days on, filed at
`scope-backup-expiry/<expiresAt>/<t>/<s>/<capturedAt>` before the copy's first entry is stored. Every sweep
deletes the copies whose end has passed, read from those keys alone, so it reaches no backup a person
took of a living app, whatever window is set or not set. A copy is not listed, read or restored from the moment its
end passes; the sweep deletes its bytes after that.
**A deleted scope's copies are the other (K-84).** Every path that ends a scope (a scope or tenant reap, a fork's or
preview's delete, the sweeps) files the same kind of end for each copy it has, 30 days on: the reap's own,
a person's, and one cut off half-way. That comes after the wipe and before the directory row changes, so a refused
delete ends nothing and a failed one is finished by asking again. A shorter operator window still wins.
Nothing files an end for the copies of a scope deleted before this was built.
Jurisdiction-pinned scopes are refused outright until a per-jurisdiction store exists
(K-32), because the reap must not wipe what the platform may not legally copy.

### 4.3 The entitlement store

D-20 says entitlements gate module loading, and every manifest declares an
`entitlementKey`. Nothing reads it, so the SKU model is a promise with no mechanism.

Build the smallest thing that makes the declaration true: an entitlement set per tenant in
the directory, checked at module load. A module whose key is not held does not register —
its operations do not resolve, exactly as if it had never been registered (the same shape
as manifest `withdraws`). Granting an entitlement is a control-plane action; it is the
point of the console.

One exception, and only one: a module's **own declared schedule**, fired through the system
door, is not gated on the module's key ([#1654](https://github.com/substrat-run/substrat/issues/1654)).
A composed published module's schedule (meridian's `absence/expire-stale`) would otherwise fail on every
install that holds the app's keys but not the module's. Its authority is the schedule's
`system:<moduleId>` grant, which provisioning seats and the kill switch pulls; every
request-reachable door still demands the key. The full rule and its cost are in
kernel-design.md §7.1, beside the loading rule.

Open: whether the check sits on the hot path of every module load or is cached in scope DOs
with event invalidation — kernel-design open question 5. Building the store is what forces
it. Start simple (check at load, no cache); let a benchmark decide.

**Widened by [#33](https://github.com/substrat-run/substrat/issues/33): the flag expresses a
plan.** A grant carries `expiresAt`, `quota`, `plan`, and `grantedAt`/`grantedBy`. Per D-33
these describe the *builder's* subscription (the paying customer), measured in the tenants
underneath. Only expiry is enforced here: an expired grant fails closed at the gate exactly
as if revoked — evaluated lazily at check time like tuple expiry, never swept, and the row
stays listed so a lapsed trial reads as lapsed rather than never-granted. Quota and tier are
expression only; counting usage against them is the builder portal's job (§5's meters).
Grant calls are PATCH-shaped: an omitted field preserves what the row carries (a bare
re-grant on an idempotent provisioning path must not quietly turn a trial perpetual), an
explicit null clears it, and any effective change is a renewal audited with before/after.

**Read at request time, without the CP binding ([#304](https://github.com/substrat-run/substrat/issues/304)).**
Gating module loading is not the same as letting a running app *read* its plan: a hosted
app needs `quota`/`plan`/`tier` at request time to gate a feature or enforce its own quota,
and it may not hold the forbidden `CONTROL_PLANE` binding. Entitlements are therefore **projected
into each scope** alongside roles/tuples (scope-local-permissions.md): `ctx.entitlement(key)` /
`ctx.entitlements()` read the projection locally (a console-managed scope reads it over the same
RPC the permission checker uses), and the per-operation gate fails closed against the projected
view. A grant/revoke fans out to invalidate. This is **open question 5's answer** — cached in
scope DOs with event invalidation, the same project-on-write mechanism §4 (below) says to settle
once for both the entitlement check and the routing/suspension cache, not to answer twice.

### 4.4 The platform actor and the admin audit log

> **Target architecture — the target moves this.** The admin log is written in the object that
> makes the change and shipped to the lake, and the one directory becomes a registry and one object
> per tenant ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)). The
> guarantee described here, a change and its admin row in one transaction, is kept.

The one thing that must not be retrofitted. Every control-plane mutation:

- takes a **`PlatformActor`** — an opaque authenticated subject, **typed distinctly from a
  tenant `PrincipalId`** so the compiler refuses to confuse them (a platform actor is not a
  principal in any tenant);
- writes an **append-only audit row**, stamped platform-side with actor, action, target
  `(tenantId, scopeId?, vertical?)`, before/after, timestamp — never supplied by the caller.

The tenant and app registry writes (create, status, name and reap of a tenant; register,
publish, the staff flags, delete, admission, promote and serving state of an app) commit that
row in the same directory transaction as the change, on both adapters, so a refused audit insert
leaves the prior state for a retry and a refused change leaves no row. A write records its row
whenever its statement writes a row, a same-value write included (blocking installs twice records
two rows); only a write that matches no row, a re-create of an existing tenant or a rename to the
current name records nothing. A promote's own row commits with the channel move, so it precedes the
rows of the scope rebinds a private promote makes after it. The same transaction reads what the
row's `before` records and what the write's guards judge (an unknown app or version, a rejected
or already admitted version, the bound scopes that block a delete, an auto-admitted prod version
that blocks listing, whether a publish self-admits), so the row and the guard see the state the
write saw. A serving write is a compare-and-set on the serving state its #2178 gate judged: the
ref and version, and the DO class set and migration tag the next upload diffs against (#2577), since
a serve of a version that adds a class and a re-serve of the old one bring the ref and version back
over a grown class set. The control-plane serve also passes the state it read BEFORE its upload as
`expected`, and a row whose class set or tag no longer matches it is refused before the gate: those
two are where the upload's class delta and `old_tag` came from. Its ref and version are not
compared. A serve recorded during the upload that moved only those left the upload's migration
right, so the record lands over it as it did before #2577, and the last writer wins what the row
names. Either refusal is `precondition_failed` and writes nothing to the directory. Nothing retries
it. The serve has already uploaded the serving script, so the script runs the refused serve's code
while the row names the other serve's, until a serve lands again. The promote answers that the serve
failed and to promote again, except when the refused upload itself added a class. The runtime's tag
is then already past the row's, a re-serve diffed from the row names an `old_tag` the runtime
refuses, and the promote says that promoting again cannot land until the record is repaired by hand.
That is the one interleave nothing after the upload can resolve: two overlapping serves that both
change the class set. Only serialising serves (a lease on the serving row across the upload) would,
and that is not built.

The class set and tag joined the DO's `expected` (the host's own read, which the in-unit write
compares) as optional fields, under the same method name, because the coordinator and the
ControlPlaneDO can briefly run each other's previous release:

| coordinator ╲ DO | before #2577 | from #2577 |
|---|---|---|
| **before #2577** | ref and version compared | ref and version compared (the fields it omits are not) |
| **from #2577** | ref and version compared: the class set and tag go unchecked for the rollout window | all four compared |

A new name that an older DO refuses would fail closed instead, but only after the upload had
landed, which leaves the script ahead of the row: the state the compare-and-set exists to prevent.
Comparing the ref and version alone for that window is never weaker than before #2577. The
scope-level writes follow the same rule (preview-and-snapshots.md).

The role, grant and org writes at a **tenant node** do too (#2526): `defineRole`, and `assignRole`,
`grant`, `grantToOrg`, `grantToSystem` and `grantToConnection` with no scope, plus `createOrg` and
`addMember`. Each writes its directory state and its row in one directory transaction, and reads the
guards it judges in that transaction: the role's reservation, the org a grant or a membership names
(one deleted meanwhile is refused `not_found`), the connection a grant names (revoked, or in another
tenant, refused), the switch record a system grant is refused by, and the role a definition replaces,
which is its row's `before`. `unassignRole`, `removeMember` and `applyMembership` already committed
that way. The rule for "changed nothing" is the one above: every one of these is an upsert, so a
write that sets the value a row already holds (a re-grant, a re-assignment, the same definition
again) still records a row. Only a write that matches no row, a same-name rename or a re-create
(`createOrg` of an org that exists, `createTenant` of a tenant that exists) records nothing.
On the Cloudflare adapter every tenant-level one of these but `createOrg` then fans the tenant's
state out to its scopes (scope-local-permissions.md §4), `grantToConnection` included since #2526.
The fan-out runs after the commit: when a scope refuses the projection, the call is rejected with
`conflict` while the write and its row stand, `reconcileTenantProjection` brings the refusing scope
up to date, and a retry records a second row.

At a **scope node** the tuple lives in the scope's own store, which no directory transaction
reaches. `assignRole`, `unassignRole`, `grant`, `grantToOrg`, `grantToSystem`,
`grantEntityShape` and `mintCapability` record an `intent` in the directory before asking the
scope to change and an `applied` or `refused` outcome after its answer (#2527). Both rows carry
the same `after.operationId`; `after.phase` distinguishes a request from a confirmed effect.
An uncertain scope failure or failed outcome insert leaves the intent discoverable; the scheduled
settle records `unknown` if no outcome arrives. A repeat `unassignRole` records `refused` with
`changed: false`, never a new revoke. A successful audited scope write normally adds **two**
directory rows where it previously added one. The directory export keeps both raw rows, and the
append-only retention rule below is unchanged. Readers that want confirmed effects use only
`applied` outcomes; a request or `unknown` cannot prove a scope mutation. `grantToConnection` at a scope
node commits its directory record and its row as one unit first, and delivers the tuple after it.
If the delivery fails, the call throws and the record and its row stand without the tuple, which
fails safe (less access, never access with no row). On the Cloudflare adapter the reconcile
re-seats the tuple from the record. **The SQLite adapter has no re-seat from the record**: nothing
there reads it but `listConnectionGrants`, so only a re-grant delivers the tuple.

This first slice covers SQLite and a Cloudflare host serving its own ScopeDO. The shared control
plane has a module-less placeholder for scopes served by another deployment. Its existing
permission-write path still uses one admin row, and hosted `mintCapability` still refuses before
an audit intent. A generic authenticated delegation route is needed before those hosted writes
can use the same intent/outcome rule.

The hostname and entitlement writes do too (#2526): `bindHostname`, `setHostnameStatus`,
`setHostnameIssuance`, `unbindHostname`, `grantEntitlement` and `revokeEntitlement`. Each reads its
row, judges its guard and its no-op, writes, and records its admin row in one directory
transaction, and the row's target and `before` come from that read. `bindHostname`'s unit holds the
scope check, the name's current holder (a name another live scope holds is refused `conflict`; one
whose holder was archived or reaped is reclaimed), the demotion of the surface's old canonical,
and the bind, so a refused bind leaves the old canonical where it was.

These six do not follow the upsert rule above. Each one **judges** whether it changes anything,
and when it does not, it writes nothing and records no row: a status the name already holds, an
issuance poll that finds the same status, records and id (the reconcile sweep polls on an
interval and must not add a row each time), an entitlement grant whose merged expiry, quota and
plan equal the held ones, a revoke of an entitlement not held, and an unbind of a name not bound
(or, with an owner, bound to another scope).
The judgement is made in the unit, so a write another caller made in
between is what it compares against. `bindHostname` makes no such judgement: a re-bind resets the
name's issuance state, so it always records a row.

On the Cloudflare adapter a changed entitlement still fans out to the tenant's scopes after the
commit. A scope that refuses it rejects the call with `conflict` while the change and its row
stand. A retry changes nothing, so it does not fan out again: `reconcileTenantProjection`
converges that scope.

The remaining writes that change only directory state also record their row in the same
directory transaction: impersonation sessions, identity pools and links, connections,
store-driver release and rollout state, tenant-store ledger rows, access-log and issue
maintenance, and `restoreDirectory`. A restore appends its own row after loading the dump's
rows but before committing the import transaction; the rows loaded from the dump are not
rewritten. Writes that also change a scope's own store still have the separate-store window
described above.

For Cloudflare, these audited units use new replied ControlPlaneDO method names. A coordinator
deployed before the DO still uses the old methods and records its own row; a coordinator deployed
first meets an unknown method and the write is refused before it can lose its row. Deploying the
DO first avoids that temporary refusal.

Same argument as K-4, and the reason the kernel is trusted at all: a surface that can act
without a durable record of who acted is worse than no surface. (If §3's record-keeping
app lands, this log *becomes* that scope's outbox rather than a second mechanism.)

`HostAdmin`'s five existing methods (defineRole / assignRole / grant / grantToOrg /
addMember) move behind this actor-taking, audited surface. Their current signature — no
caller, no record — is a v0 stopgap the code comment already admits.

**The staff roster holds people only.** A staff sign-in (the session cookie or the CLI's bearer
session, both gated by the D1 roster) is how the control plane tells a person from the
automation token, which also acts as staff. D-63 relies on that: a store driver release is stored,
rolled out and rolled back only by an actor whose credential is a rostered sign-in (#2300). So
no roster entry may be an automation identity, a shared mailbox, or anything else that can
finish the login without a person. Such an entry would publish releases as if it were one.

**A store driver release reaches a fleet of any size, a request at a time** (#2300, #2312). A rollout
or rollback walks every app any version ever declared the driver in. One request walks at most
300 apps and uploads at most 100 scripts; then it ends `paused` and answers 202 with
`remaining`, the apps not walked yet. Posting the same rollout (or rollback) again continues
it from the attempt's **walk ledger**: what each earlier request walked, kept by the directory per
declaration (app, binding, and the version that first declared it), written in the same
transaction as the request's `paused` end. A continued request walks only declarations the ledger
does not hold, in (app, binding) order:

- An app declared between two posts is walked by the next, wherever its slug sorts, and one
  deleted is not walked. A slug deleted and registered again is a new declaration, walked again.
- A request ends `good` only when the pending list it read under its exclusive hold was complete
  and it walked all of it. No push can create a script while that hold is held.
- Only a `paused` request is continued. A request that stopped without its end (the invocation
  died, its lease lapsed) reads `diverged`, and the next post walks every app again. That
  re-walk is cheap: a script already on the release uploads nothing. Anything else between two
  posts, such as another release, a rollback, a `failed` or `diverged` end, also starts afresh.
- A failure part way returns every app **the attempt** reached, its earlier requests
  included, to the release it started from. **When that is more than 300 apps, nothing is
  returned**: the request ends `diverged` and its refusal says so. The operator sees a 409 or 502
  naming the app it stopped at and the count it reached. `GET /store-drivers/:driver` then shows
  the rollout `diverged` and `rollbackTarget` = the current good release. The recovery is
  `POST /store-drivers/:driver/rollback`, repeated while it answers 202, until it ends `good` with
  every script back on that release.

**Which rollback, and what blocks a rollout** (#2300). `GET /store-drivers/:driver` answers `rollbackTarget`,
and `POST /store-drivers/:driver/rollback` always goes there:

- A request that runs out of its 100 uploads or its 300 walks ends `paused`. It is not a fault: post
  the same rollout, or the same rollback, again.
- A `failed` request never decides where a rollback goes. It moved nothing, or returned what its
  attempt moved. The exception is a canary that fails on a later page: that request moves and
  returns nothing, so the apps earlier pages moved stay on the new release. Their `paused`
  rows still count, so `rollbackTarget` is the current release and a rollback converges them.
- A rollout of the **current** release (a re-post, paged past one request) never moves the
  rollback target, whatever it ends: every script it touches stays on the current release, so a
  rollback still goes to the previous good one.
- A rollback that has not finished (`paused`, or `diverged` because an upload failed or a request
  lost its hold) is continued: posting the rollback again goes to its target, never back.
- While a rollback to an **earlier** release is unfinished, **every rollout is refused** (409). The
  recovery is to post the rollback again until it ends `good`.
- A rollback **onto the current release** (undoing a rollout that diverged) does not block a
  rollout. If a script there refuses to go below its schema, that rollback cannot finish, and
  rolling forward is the way out.
- If the target of an unfinished rollback has had its approval revoked, the rollback answers 422
  and every rollout 409 until a person approves that release again (D-65). No deploy is needed:
  approvals are data, and a re-approval carries the facts the first approval fixed.

**A rollback across the store driver rename** (K-53, #2324). The release tables were named
`store_kind_*`, keyed by `kind`, before the rename, and each start of the control plane moves a
directory that still has them onto `store_driver_*`, rows kept. Code from before the rename, run
again (a rollback), recreates its `store_kind_*` tables beside the moved ones. On the next start
of later code, an empty one is dropped, and one holding rows over an empty `store_driver_*` table
takes its place. A table holding rows under **both** names cannot be resolved by the start: it
logs `the directory holds rows under both …`, keeps both, and every directory dump of it is
refused at restore until one is cleared. The remedy is to restore a directory dump taken before
the pre-rename code ran again (a restore replaces every table), or to export the `store_kind_*`
rows, carry over any still wanted, and drop the `store_kind_*` tables by hand. This cannot
arise: no pre-rename build registers a driver, so none can write a release, rollout or hold,
even if one runs again.

One invariant this log carries alone, worth naming: grant tuples persist no `grantedBy` —
the tuple table stores `(subject, relation, object, expires_at, revoked_at)` and nothing
else — so the admin log is the **only witness** of who granted what, and effective grant
provenance exists exactly as long as every grant write flows through this audited surface.
Any future write path that touches tuples without landing here (a scope-local mint, a
migration backfill) silently destroys provenance; per §4.2's algebra rule, that is a
decision-log event, not a patch.

**Ordering: a directory write commits with its row; the writes not moved yet, and those outside
the directory, still record it as a separate step ([#1292](https://github.com/substrat-run/substrat/issues/1292),
[#2526](https://github.com/substrat-run/substrat/issues/2526)).** The window is being closed one
group of verbs at a time, onto one helper per adapter (`writeAndAudit` in the `ControlPlaneDO`,
`directoryWriteAndAudit` in adapter-sqlite), which writes a directory mutation and its
`_substrat_admin_log` row in one transaction. Already on it: the scope directory writes
(preview-and-snapshots.md), the tenant and app registry writes, the role, grant and org
writes at a tenant node, and the hostname and entitlement writes, all listed in §4.4 above.
`reapTenant` clears the tenant's entitlements, among its other directory rows, in the same unit as
its status flip and its row. A new directory verb uses the helper.

The writes still recording their row as a separate step, after the mutation, are:

- **Directory writes not moved yet** (the later groups of #2526). Among them are
  `registerIdentityPool`, `unlinkIdentity`, `pruneAccessLog` and `recordStoreDriverRelease`
  (`uploadStoreDriverRelease`), and the rollout's begin and finish (`rollOutStoreDriver`,
  `rollBackStoreDriver`). The issue lists the rest: impersonation, identity links, connections
  and the access-log drain.
- **`deleteSnapshot`**, which removes a preview's directory rows, its hostname bindings included,
  and records its row after.
- **Rows written by a call of their own.** `recordStoreDriverRebuildRun` (`rebuildStoreDriver`)
  and `recordWireWalk` (`walkWireAuth`) write only the row; the state the row describes was
  written by the caller's earlier calls (a rebuild's claim and advance, a walk's
  `recordWireAuth` for each script).
  `recordOutsideConnectorRelease` (`uploadOutsideConnectorRelease`,
  `approveOutsideConnectorRelease`, `revokeOutsideConnectorRelease`, #2614) writes only the row,
  and the row is the whole record: the bytes it names are in an object store, and a release's live
  approval is read back from the newest approval or revoke row naming its digest. A normal revoke is
  instead judged and written in one directory unit, refused while a live connection holds the release
  or a delivery stamped with it is still owed (`revokeOutsideConnectorReleaseUnlessSelected`), and a
  connection's move between releases (`selectOutsideConnectorRelease`) writes its digest and its row in
  one unit. The provider's hold around a release (`beginOutsideConnectorStart`,
  `endOutsideConnectorStart`, `settleOutsideConnectorDelivery`, `outsideConnectorStartsPending`) writes
  no row: a start's lease and a delivery's stamp are fleet machinery, as the drain's own records are,
  and each is deleted when its call returns or its delivery settles.
- **Mutations outside the directory**, which no directory transaction reaches: the scope-node
  `assignRole`, `grant`, `grantToOrg` and `grantToSystem` (the tuple lives in the scope's
  store), `mintCapability`, and anything that lands in D1 or R2. These stay two writes.

For those, on the Cloudflare adapter the row is its own `ControlPlaneDO` RPC, and on the SQLite
adapter it is a later statement outside any transaction the mutation ran in. Neither adapter
swallows a failed log write: `recordAdmin` throws and the verb fails, but the mutation has
already committed, so the caller sees an error for a change that stands. If the process dies
between the two writes, the mutation has no row at all. Retrying the verb then reads the
already-mutated state as its `before`, so the retry's row lands and the original transition's
diff is lost. A verb that writes nothing on its retry (a rename to the current name, or a
re-create such as `createTenant` or `createOrg`) records nothing on that retry; one that writes
the value already held records a row. What the log promises is that **every verb that returns
having changed something has written its row**. A verb that found nothing to change returns
without one. For the writes still separate, it does not promise that no mutation stands without
one, and the gap matters most for the scope-node grant writes, where the row is the only
provenance. Two verbs place the row on purpose, because for them a missing row is the harmful
half-state. `rewindScope` on the Cloudflare adapter records its intent **before** the
destructive PITR (K-33); on SQLite there is no PITR and the verb only refuses.
`beginImpersonation` still writes its session row first, but it writes the log row **before
returning** the session, so no caller ever holds a session the log does not name (K-42). A crash
in between leaves a session row that was never handed to anyone.

**Retention: the admin log is never swept ([#36](https://github.com/substrat-run/substrat/issues/36)).**
Because it is the sole witness of grant provenance (above), and because Tier-2 directory
history is kept indefinitely for bokföringslagen (kernel-design §5.3), the admin log has **no
TTL and no retention sweeper** — a decision, not a gap. Its only cost is unbounded growth, and
the mitigation is a bound on *reads*, not on the record: the HTTP read surface (`GET /admin-log`)
**defaults** a page size rather than dumping the whole table, and `nextCursor` still walks the
entire log (ULID order is chronological, so the last row's id is the cursor). The in-process
`auditLog(filter)` stays deliberately unbounded — an internal caller that wants everything asks
for everything; a silent cap there would let a truncated page pass for the whole log. When a
tenant is reaped (§4.8) its scope data and PII directory rows are destroyed, but its admin-log
rows are **kept** — the witness of what was done to that tenant must outlive the tenant.

**The admin-log read pattern is now the platform-wide list convention** (contracts
`pagination.ts`): every GET list route on the control-plane surface — tenants, scopes,
apps, versions, channels, channel history, hostnames, roles, the admin log — accepts
`limit` (default 20, max 200) + `cursor` (+ `order` where the walk direction is meaningful)
and returns `{ entries, nextCursor }`, keyset over the list's own sort key. `nextCursor` is
the last entry's key when the page came back full, `null` when short (the walk is done).
The same two-layer rule holds everywhere: kernel `HostAdmin.list*` reads stay unbounded
unless a page is passed (internal enumerate-everything callers — sweeps, catalogs,
reconciliation — must never mistake a page for the inventory); only the HTTP egress
defaults a page. Dashboard list routes (`/api/teams/:teamId/apps`, `/api/teams/:teamId/apps/:id/deployments`,
`/api/teams/:teamId/apps/:id/events`, …) follow the identical shape.

### 4.5 The console

Thin, over the above. In build order:

1. Tenant list; tenant detail (scopes, entitlements, status, **which app** each scope runs).
2. Create tenant; provision scope; suspend / archive.
3. Entitlement grants.
4. **Roles and grants — the permission diff** (the *runtime* half; see below).
5. Read-only history: the admin audit log; per-scope events via §5.4's admin-query RPC.
6. Fleet view: per-app deployment versions, migration status, scopes-behind counts —
   the §5.4 "fleet questions never fan out" surface, answered from the directory index.
   Migration status and scopes-behind are not there for a hosted app: nothing writes its
   migrations to the directory (kernel-design §5.3).

**The Data view and the SQL console refuse a scope the deployment does not hold
([#2563](https://github.com/substrat-run/substrat/issues/2563)).** Like the other introspection
reads (#2544), a table page or a console statement for a scope the deployment does not hold
(reaped, never provisioned there, or a copy a carry wiped) is a `409` with the shared sentence,
never an empty answer, and on Cloudflare the one call into the scope's object is refused inside it, with nothing stored. The
carry is the exception: it reads `_substrat_meta` of a wiped copy to find the `carried_away`
tombstone, so that copy answers by design. The two forms are separate by name at every layer
(`readScopeTable` guarded, `readTombstoneTable` not), and only the readers of that mark call the second
(a test holds the list). Of them `storeMark` alone says that a copy was wiped: a mark that names a script
is proof of it, and one that names a class (`scope-class:…`, a move into or out of a facet) is not.

On the wire, the guard is opt-in for now. Apps deploy independently of the control plane, so
flipping the default in one step would break an older control plane's carry reads against a newer
app. `GET /internal/tables/:table` guards when the query carries `held=1` (strictly that
value) and reads as before without it; the control plane's Data view sends it, its tombstone read
does not. The SQL console has no tombstone reader, so `POST /internal/query` is guarded outright,
with no flag: an older control plane's console against a newer app gets the `409` for a gone
scope, which is the intended behaviour. An app that predates the flag ignores it and answers as it did. The default flips to guarded in
a later release, once no control plane that omits `held=1` for a screen can call.

**Links into the substrate, not just identifiers.** The console has always rendered the refs
that identify a scope's runtime — `servingRef`, a version's `deploymentRef`, the scope id its
Durable Object is named after — but never said *where* they resolve, which left staff pasting
ids into the provider's search box. `GET /platform/runtime` answers the one thing the browser
cannot derive (account + dispatch namespace; **no credential**, and `null` on a control plane
that has none); `GET /tenants/:t/stores` exposes the #301/#473 ledgers as inventory — the D1
database id and R2 bucket name behind each tenant; and `GET /platform/do-namespaces?script=…`
resolves a script's Durable Object namespaces to the ids the dashboard addresses them by,
through a host-injected reader (nothing in the platform record carries that id), narrowed
server-side so an account-wide listing never crosses to a browser. From those, tenant detail
and scope detail build dashboard links. Two properties keep it honest: every link is built
from coordinates we actually hold (anything missing renders as the plain id, never a guessed
URL), and a Durable Object gets its *name* plus a link to its **namespace** rather than a
fabricated per-object link — there is no such page, and the name (`idFromName(scopeId)`) is
the handle a human can carry.

**The permission diff is the sleeper feature** — and it split in two once built.

The **build-time half shipped first, without the console and without a kernel change**:
`tools/permission-diff.mts` renders `demos/*/PERMISSIONS.md` from each app's exported
`MODULES` + `ROLES`, checked in and CI-diffed with `--check`. It turns out roles are
tenant-agnostic constants and manifests are exported consts, so the whole artifact is a pure
function of code — nothing to boot, and therefore no ULID to launder out of the output. It is
also the **first instance of D-22/D-29's emit → check-in → CI-diff pipeline**, which both
decisions describe in the present tense and neither had built; OAS and event-schema emission
plug into the same convention.

Plan decision 39 gives the build-time artifact a **runtime home**: the deploy manifest
carries the registry itself (keys + descriptions, role templates, entity-grant shapes)
beside the `digests.permission` hash that already committed to that exact content.
Per-version and immutable — stamped at push, so it cannot drift from the bundle — which
lets admission render a mechanical version-to-version permission diff and lets any
tenant-facing surface (the dashboard's permissions view) display the declared surface
without a hardcoded copy. Deliberately *not* a mutable "current permissions" table (a
second source of truth for a code-declared fact) and *not* a self-describe endpoint on
running apps (a build-time fact should not be a runtime question). On an
opaque-bundle push the registry is pusher-claimed (self-serve-deploy.md §3) — verified only
under the controlled build. The digest is not: the control plane computes it from the registry it
was sent and stores that one, so the digest a promote compares and the registry a review shows are
of the same surface. A digest sent with another value is replaced, and the push answers a warning.
A version published with no registry gets a digest no other version has, so its promote always asks.

That leaves the console the **runtime half**, which the artifact structurally cannot cover:
capability **grants** (per-principal, per-entity, minted with random ULIDs — only their
declared *shapes* are in the artifact) and **operator-defined roles** (created against a live
deployment, never in provisioning code). Rendering those is exactly what D-23's proof paths
were built to power ("explain / view-as / the reviewable permission diff").

So the argument for the console is now narrower and more honest than "the checkpoint has no
home". It has one; CI goes red on an unreviewed change to shipped role design. What the
console adds is the surface for permission state that *only exists at runtime* — and turning
"someone should read this diff" into "someone clicked approve".

Plan §6 already lists the ops console as **build, internal first** — registry/tenant health,
migration and reconciliation status, billing state, and consented, audited support
impersonation. This is that line item.

#### The assistant

The console can answer a question about the fleet: a model reads this API through tools and
answers from what it read (`POST /assistant/ask`, `packages/control-plane-api/src/assistant.ts`).
It is the dashboard's Ask ([#2283](https://github.com/substrat-run/substrat/issues/2283)) with
staff reach, and the reach is why its rules differ:

- **It only reads, and its reads are opted in one at a time** (`ASSISTANT_READS`), where the
  dashboard offers every declared GET. A dashboard read is bounded by the asker's team. A read here
  is bounded by the roster alone, and this API serves credentials, exports, table rows and tenant
  logs. A read the plane gains is not a tool until someone adds it.
- **So is every field.** A read names the fields the model is shown, and only a string, a number, a
  boolean or a list of strings can be named, so free-form JSON (an admin row's `before` and `after`)
  does not compile. A field a record gains is not sent until it is named, and a test pins each list.
- **A read runs as the person**, re-entering the API with their credential, so the route's guards
  hold and its K-24 rows name them. A model's arguments only fill encoded segments and query values
  of a path written in that file, so nothing a tenant's failure message talks a model into can
  reach a route off the list.
- **No word the model writes is stored.** K-24 keeps what a read was narrowed by, so a word copied out
  of the question must never become a filter. An argument is an id, a number, a date or a word off a
  closed list, or it is an app's slug, a provider or a cursor that an earlier read of the same
  question returned as that. An error is logged by its kind, without its message.
- **A list that may be missing something says so**, since a short or empty list is what makes a model
  sure of something wrong. The answer itself says that more may follow, that it was cut, from when it
  is whole (failures are kept 90 days, sweep runs 14), or that no read has shown the id it was narrowed
  by to exist. What cannot be answered truthfully is not a read: a hosted app's migrations run in its
  own deployment and are not in the directory, so the migration progress is left out. The person's
  time zone goes with the question, and a time they name is read in it.
- **It is a person's, not a token's**: the route takes a staff sign-in, as a store-driver release
  does. Every question put to the model leaves an `assistantAsk` row (§4.6) first, and no row means
  no model. A question over the daily limit reaches no model and leaves none. The row holds who
  asked, the question's length, the number of turns and an id. It does not hold the question.
- **A read that failed is said by the route, not by the model.** An answer with no read behind it, or
  with a refused or failed one, carries a sentence the route wrote. When every read failed, the
  model's text is not shown.

One question makes at most 6 model calls that answer (one the provider failed is tried once more)
and 12 reads of 12 KiB, and the model and its reads get at most 45 seconds. Its answer is at most
1200 characters, without links. All staff together have 200 questions over a rolling 24 hours per
environment (`AI_ASSISTANT_DAILY_LIMIT`), and a question that cannot be counted is refused. The
cost is the platform's own, so it is on no tenant's ledger: each question put to the model writes
one `assistant.usage` log line with the same id as its access row, its outcome, its reads, its
tokens and its list price. A question that ran out of time has no token count.

`AI_ASSISTANT` turns it on. It is on in TEST and off in production. Off, the route answers 501 and
`GET /assistant/status` says so, which is what the console asks before it offers one. What the model
is shown leaves the platform for Workers AI, which the privacy policy states
(`apps/docs/privacy.md`, "AI in our operations console"). So a change to `ASSISTANT_READS`, or to
where the assistant is on, is a change to that page. `AI_ASSISTANT_MODEL` may name another model
Cloudflare runs itself (`cloudflare:@cf/…`), and nothing else.

### 4.6 The staff access log (K-24)

> **Target architecture — the target moves this.** The access log is one of the data sets that
> leave the directory for the lake, with a bounded recent window kept
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)).

§4.4 records who **changed** the directory. It does not record who **read** it, and
until #42 there was no point: every operator shared one actor, so a read log would have
said "someone" four thousand times.

With per-person actors real, reads get their own log — `_substrat_access_log`, holding
actor, method, the tenant/scope asked about, a bounded parameter summary, and the
**result count**.

**Where it lives:** the directory, in the ControlPlaneDO's own SQLite, beside the admin
log — the same store, because it is the same kind of fact about the same data. Not D1
(that is the staff roster, an app concern), and not the outbox (that is per-scope, for
domain events).

**Why not in the admin log:**

| | admin log | access log |
|---|---|---|
| records | mutations | reads |
| is | permanent evidence | operational history |
| lifetime | append-only, forever | drains to Tier 2, then prunes |

One table would force one retention policy on both. The stricter would win, so read
noise would be kept forever *and* would bury the mutation rows an auditor came for.

**All reads, not a curated subset.** "Who enumerated every tenant" is what an incident
asks, and a subset decides in advance which reads will not matter. Reading the access
log is itself logged.

**One exception, the platform's own bookkeeping** ([K-73](../decisions/K-073-the-platform-s-own-bookkeeping-reads-are-recorded-as-one-access-log-row-per-pass.md),
#3326). The reads the scheduled pass makes as its sweep actor are recorded as ONE row for the
pass (`method: summarizedReads`): the window, the count per method, and how many distinct
tenants and scopes they named. They were about 95% of the log. Anyone else's read, in the same
isolate or not, is still a row of its own.

The pass builds more than one host: a scope's drain, the event drain's reach and the deployment
resolvers each make their own. They share one summary (`AccessSummarySlot`, carried by the copy of
the worker's env the pass runs on), so all of them land in the one row. A request, a kicked drain
and a drain object run on the worker's own env, which carries none: their reads are a row each. So is
a read made for a person (`on_behalf_of`), whoever makes it.

The summary is in memory until its row is written, so a copy is kept in the object that holds the
pass's claim: before the first read, then every 100 reads or 5 seconds. A pass that is killed leaves
that copy, and a later pass writes its row, marked `unfinished: true`. Its counts are then the
least the pass read, and `until` is when they were last kept. It is written once the pass can no
longer be running (16 minutes after it began), so by the second pass after it at the latest. A
process killed between writing the row and dropping the copy leaves two rows with the same `since`.

`result_count` is what makes a row worth keeping. *"Called listScopes"* is navigation;
*"enumerated 4,000 tenants"* is an incident, and only the count tells them apart.

`on_behalf_of` (#2860) is the person a read was made for when the credential carried
one — the dashboard reads a team's data over the team's own credential, so `actor` is the
platform service and the person rides beside it, as on the admin log (#977). Null means
"not recorded", never "nobody": a staff read, where the actor is the person; a sweep; a
team credential minted without a person (a CI or service token); a read the control
plane makes through its configured host rather than the request's attributed view; and
a row written before the column.

**Denials land here too (K-35).** `assertAllowed` throws `PermissionDenied` and, until
this, nothing recorded it — a refused call left no row in any log, because both
`recordAdmin` and `recordAccess` run only on the success path. A denial is
attacker-influenceable volume (a probing client mints unlimited rows), which is exactly
the retention argument above: operational history, not permanent evidence, so it belongs
beside reads — rate-bucketed per actor/key/window if volume demands — and never in the
admin log.

A denial raised inside a scope operation could not reach this directory-side log at all:
it happens in the scope's serialization domain, and the rollback it is evidence of would
erase it. K-35 settled that with the **scope-local twin** — `_substrat_denials` in the
scope's own database, written as a fresh autocommit after the rollback — and #867 gave it
the reader this section promised: `HostAdmin.listDenials` and `HostAdmin.summarizeDenials`,
`GET /tenants/:t/scopes/:s/denials[/summary]`, and a per-scope card in the console. Both
reads are actor-stamped and recorded here, like every other `HostAdmin` read, so *reading
the denial log is itself logged* — the rule stated above holds for it too.

The bucketed read is the default surface rather than a refinement, and for the reason this
section already gives: because the volume is attacker-influenceable, a newest-first page of
rows lets whoever wrote the last hundred hide everyone else. Buckets are ordered by count,
so the quiet actor survives the loud one. The window's floor is reported **unfiltered**
beside them for the same honesty `drained_at` buys below — until a Tier 2 sink exists the
window simply *is* the retention, and absence before the floor means "no longer held",
not "never happened".

#### Hot storage is not retention

The log ships with a **`drained_at` marker**, and only drained rows are pruned.

Pruning purely on age would destroy evidence while calling itself a retention policy —
if the window is 90 days and an auditor asks about March, the answer is gone. That is
the failure K-21 rejected for tuples, one layer up.

So the DO window bounds **storage**, and the record's **lifetime** belongs to Tier 2.
The precedent is the outbox, which carries `drained_at` for exactly this reason (§5's
meters note it is written nowhere yet — the column exists ahead of the sink, which is
the point).

#### The sink, and the cycle that closes the window

Tier 2 is an **`AccessLogSink`** (kernel) — a seam, not a vendor. The control plane binds
an R2 implementation that writes **NDJSON**, one row per line, to
`access-log/<firstId>-<lastId>-<digest>.ndjson` in the platform's own backup bucket. The key is the
batch's id range, which is also its time range (a ULID sorts chronologically), so *"which
object holds March"* is answered without a manifest, followed by 16 hex characters of the
SHA-256 of the batch's ids. Re-shipping an identical batch overwrites in place rather than
accumulating duplicates, and two batches with the same first and last id but other rows between
them are two objects, so neither replaces the other. Objects written before the digest
(`access-log/<firstId>-<lastId>.ndjson`) are still dated by their key.

NDJSON rather than a JSON array because a truncated object still parses up to its last
newline, and because a line format is what Splunk, Datadog, a compliance-automation
platform and a human with `jq` all already consume. That was the argument in #36 against a
vendor-specific push connector: it would have coupled the platform's retention policy to
one company's roadmap.

The platform sweep runs one cycle per pass, and **the order is the whole safety property**:

1. read the oldest undrained rows (bounded per pass — a cron tick has a budget);
2. **ship** them, and let the sink confirm durability before it resolves;
3. only **then** delete what was shipped (`deleteShippedAccessLog`): the batch's own rows, by
   id, while undrained, in one write. It used to stamp `drained_at` and then delete in a
   second write; one write is one row written per access row instead of two. By id: a row
   is removed only once its own shipment is confirmed, and any other row waits for its own
   (an id is minted where the read happened, so one object's id range may start below the
   previous one's end);
4. **prune** rows an earlier release stamped `drained_at` and did not delete.

Reversing 2 and 3 turns one failed upload into permanently deleted evidence. A throw
anywhere leaves every row exactly where it was, and the next tick retries — the shipment is
idempotent by key, and the delete is idempotent by its `drained_at IS NULL` guard. A tick
that died between 2 and 3 ships the same rows again. Step 4 prunes independently of what
this pass shipped, so a stamp left behind by an earlier release self-heals rather than
stranding rows.

The egress is itself audited: `drainAccessLog` in the admin log records how many rows left,
the batch's last id (`upToId`), and the object they landed in with the rows put in it (`ref`,
`rows`), so a staff read of the admin log alone can hold each drain to an object that holds at
least its rows (a batch deleted in slices names one object on each slice's entry, so its
`rows` is held against the sum of `drained` over the entries naming it); and `pruneAccessLog` records how many were then deleted — written in
the delete's own transaction, as they were for the stamp and the prune, and both with
the applied payload in `after`, per `adminLogEntry`'s contract. *Which* rows a pruned range
covered is answerable from the permanent log, not only from the object store.

**Tier 2 has its own end** ([#557](https://github.com/substrat-run/substrat/issues/557)).
The shipped batches would otherwise be kept forever; `ACCESS_LOG_RETENTION_DAYS` names how
many days the sweep keeps one, dated by its newest row (a batch straddling the cutoff is
kept whole — never dropped while it holds in-window rows). Unset, the default, keeps every
batch: an operator opts into deletion by naming the window, the same posture as every
retention knob here. The admin log's own drain/prune rows are never touched, so the egress
stays witnessed after its payload expires.

**A deployment that binds no sink drains nothing, prunes nothing, and its window stays
unbounded.** That remains a stated limitation — but it is now one an operator opts out of
by not configuring a target, rather than one the platform imposes on everyone. It is the
same opt-in posture as the two retention windows in §4.4/§4.8: the platform never deletes
evidence on a schedule a human did not choose.

Note what this does **not** do. The **admin log is never swept** — it is the compliance
witness, and no drain, prune or sink applies to it. The two logs have different retention
because they are different things, which is the whole reason they are two tables.

**Volume is not the pressure.** These are staff reads — a handful of operators, thousands
of rows a day rather than millions, which a singleton DO absorbs comfortably. The
pressure is **duration**: an append-only log with no drain grows forever in a store that
cannot be sharded. That argues for the marker, not against the DO.

**The §7 bound stays.** There is no admin-query RPC into scope databases, so this covers
directory metadata and never tenant business data. The exposure being closed is the
directory — adding logging must not be the moment that limit quietly widens.

**A read an app serves to staff (#4737).** An app can declare reads that only staff use, by name
(`staffReads` on `mountPlatformSurface`). Staff ask for one, for one scope, at
`GET /tenants/:tenantId/scopes/:scopeId/staff-reads/:name`. Builder and tenant credentials
cannot. The control plane checks the (tenant, scope) pair (K-3). It then asks the deployment at
the one route that takes a name (`/internal/staff-read/<name>`), so a name cannot lead to any other
`/internal/*` route. It sends the platform's credential and nothing of the staff member's. The call
is limited to 30 s and the answer to 1 MiB. An answer that contains the platform's credential is
held back. Before the deployment is asked, the read writes an `appStaffRead` row in this log, with
the read's name, the app and the query (`outcome: asked`). If that row cannot be written, the app
is not asked. A second row records the outcome: `answered` with the count, or `failed` with the
status. The lake keeps the name, the app, the outcome and the status. The read itself is handed no
`env` and no host, only the scope's read-only console (`introspectScopeQuery`), so nothing the
platform hands it can write. The console's hidden-data refusal applies too (`hiddenQueryRefusal`),
and a value staff gave is bound to a placeholder (`scopeQueryParams`, at most 100), never written
into the statement.

### 4.7 The router and the hostname map (K-26)

> **Target architecture — the target replaces two things here.** The router reads routes from an
> edge read model, not from the directory object on every request
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)). The shared secret
> the router presents gives way to a signed envelope, and an app holds public keys only
> ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)). One
> router per environment (K-26) stands.

§4.2 provisions a scope. Nothing yet gives it a URL, so "validate it works in
production" has nowhere to point — the console fakes it with a `VITE_PORTAL_BASE`
env var. This is what #31 step 4 builds.

**One router for the whole environment.** A kernel-owned worker resolves
`hostname → (tenant, scope, vertical, surface, region)` from directory data and
dispatches to the app's worker.

The map half is built: `bindHostname` / `setHostnameStatus` / `setHostnameIssuance` /
`listHostnames` on `HostAdmin`, and `resolveHostname` — which takes **no actor and is not
logged**, the same machine-path carve-out `resolveIdentity` gets (K-24), because it runs
once per request. It resolves only active bindings whose correctly paired scope and
owning tenant are active (#1713). The uncached directory read returns no route for
any non-active lifecycle state; the router returns its existing neutral 404. Bindings
are preserved, so restoring lifecycle needs no rebind. Active previews and embedded
scopes without a deployment still resolve, with stable/per-version selection unchanged.

**An archived app keeps its platform address.** The binding itself is the hold, with no table
or column of its own (`hostnameIsHeld`): an `active` row with no custom-hostname id, whose
first label has no `--`, on a non-fork scope that is `archiving`, `archived` or `reaped`. Each
adapter judges it inside the unit that acts on the row. `unbindHostname` answers `kept` and
writes nothing; `listHostnames` leaves held rows out unless asked (`held`); a reap, of one scope or of a tenant, leaves them; and `bindHostname`
refuses another tenant as it refuses any taken name, until the tenant is reaped and twelve
months have passed since the scope was archived. Staff release one with `free`, naming the
holder. One team keeps at most `KEPT_ADDRESS_LIMIT` (20) of them (#5796): `archiveScope` judges that
in its own unit and releases the team's longest archived ones, as many as it added and no more, so a
team already over the limit stays where it is. It never releases a name of the scopes it archives,
answers the released names, and writes an `unbindHostname` admin row for each. Staff raise the number
for one team with the quota of its `kept-addresses` entitlement; a lower quota does not lower it.
`keptAddresses` answers the count, the limit and a forecast for a dialog.
A custom domain set `active` on a deployment with no custom-hostname provisioner has no
id to tell it by, and is held too; the staff release is the way out.

This corrects the earlier getScope-only rationale: CP-less deployments do not consult
the directory in `getScope`. CP-backed `getScope` retains its own gate. Suspension
takes effect on the next directory lookup, not requests already dispatched, existing
long-lived connections, or direct internal traffic. CP-less schedules and retries
remain outside this request-path correction; #1713 remains open for that decision.
No schema, route wire shape, cache, or stored-data change is needed. Mixed rollouts
can retain the old behavior on old directory implementations; reverting the gate
restores the suspension gap. Deployment and rollback are separate operator actions.

The **issuance** half is built too (#305). A custom-domain bind no longer stops at a
`pending` row a human flips: the control plane calls Cloudflare for SaaS
(`custom_hostnames`) through an injected `CustomHostnameProvisioner` seam — created on
bind (→ `verifying`, with the DNS records the tenant must publish stored on the row), and
polled by a scheduled reconcile pass (`reconcilePendingHostnames`) to `active` or
`failed`. The seam is injected like the WfP uploader, so the transport package holds no
Cloudflare credential and the builder never holds one (D-34). A PLATFORM hostname minted
under a base domain we control (`PLATFORM_BASE_DOMAINS`) rides the wildcard cert and is set
`active` on bind — no per-hostname CF call. Binding is guarded by the vendored Public
Suffix List (`@substrat-run/psl`): a custom domain that is a bare public suffix (`co.uk`,
`pages.dev`) is refused, because a cookie on it would span tenants (D-35). Absent a SaaS
zone (dev / self-host), a custom bind records `pending` and issuance simply does not run.

Not one router per app: cert and DNS lifecycle in one place means a new
app gets custom domains for free instead of repeating the Cloudflare for SaaS
dance. And **not one per jurisdiction** — see residency below.

This does not erode D-30, and it is worth saying why, because a shared component in
front of every app resembles the shortcut D-30 rejects. That shortcut is one
DO class per customer's code, which forces lockstep published module upgrades across apps
owned by different companies. A router forwards; deployments stay separate.

#### `surface` — a scope can front two apps

§5.5 specified `hostname → (tenant, scope, vertical)`. One hostname per scope is
already wrong: the shop serves a **storefront** and a **back office** from one scope,
and RallyPoint a **player app** and a **manager console**. Same data, different
audience and chrome — the split is deliberate and it is not a second source of truth.

So the map says which app answers. Adding that once hostnames are issued and DNS
records exist is the retrofit `OrgId` and the identity key already paid for.

#### The trust boundary

App workers get **no public route** — only a service binding from the router.

Otherwise the router's assertion of `(tenant, scope)` is a header, and anyone who can
reach the worker directly can forge it. There was precedent: the Callout demo's worker (since removed)
reached the control plane by service binding rather than public URL.

Built, with one addition the design did not originally call for: the router also
presents a **shared secret** (`x-substrat-router`), which the app verifies through
`readRoutedNode` in `@substrat-run/vertical-host`.

The no-public-route rule is the real boundary, but it is a *deployment fact*, and
`workers.dev` is on by default — so "only the router can reach this worker" is one
forgotten toggle away from false, and the consequence is total: a forged tenant header
reads another tenant's data. The secret makes the boundary hold in code even when the
configuration slips. Belt and braces, where the failure is silent and unbounded.

The router **strips every inbound `x-substrat-*` header** before setting its own —
by prefix, not by name, so a header added later is covered by default.

An app with no router in front (a single-tenant box, or `wrangler dev`) sets
`STANDALONE=true` and serves its own node. That is deliberately a *separate* flag from
`ALLOW_DEV_HEADER`: that one lets any caller be any principal, and wanting a standalone
deploy should not mean switching on impersonation.

#### Residency is configuration, not topology

A router per jurisdiction is the intuitive answer and the wrong one. Cloudflare
covers both halves without deploying anything per region:

| Half | Mechanism | Granularity |
|---|---|---|
| Processing, TLS termination | **Regional Services** ("Regional Hostnames") | per hostname |
| Storage, execution | **DO jurisdiction** (`eu` / `us` / `fedramp`) | fixed at id creation (K-7) |

Hostname is already the key the router indexes on, so `region` is one more column
rather than a second topology.

**Refined by K-30, after getting this wrong once.** The paragraph above is right that
residency is configuration rather than router topology. It was wrong about where the
configuration attaches. **TLS terminates before any of our code runs**, so nothing the
router knows can move it — the hostname is the only lever, and a region carried in the
map cannot influence termination that already happened.

Regional Hostnames accepts wildcards ("wildcards are supported for one level"), so:

| | Hostname | Regional config |
|---|---|---|
| Default | `<slug>.eu.substrat.run` | one wildcard `*.eu.substrat.run`, set once |
| Custom | `app.acme.com` | per hostname, inside the Cloudflare-for-SaaS onboarding |

Two configs cover every tenant instead of one API call each. That is not just less work:
a per-hostname call necessarily happens *after* the hostname resolves, leaving a window
where an EU tenant's TLS terminates outside the EU. A wildcard exists before any tenant
does, which removes the window rather than sequencing around it.

The cost is that a two-level hostname is beyond Universal SSL, so this **requires
Advanced Certificate Manager**.

**Apps deploy per jurisdiction; the router does not.** Bindings are per-deployment,
so `substrat-fsm-eu` holds an EU D1 and opens EU-jurisdiction DOs — a worker that
*cannot* reach US storage beats one that chooses not to, the same reasoning as the
router having no `SCOPE` binding. The router stays single because it is stateless and
holds nothing regional; `verticalFor` keys on `(slug, region)`.

K-30 specifies that the router **rejects a request whose hostname region contradicts
its scope's jurisdiction** — an integrity check between the edge configuration and the
directory, two systems that can drift, rather than a second enforcement point re-deciding
something `getScope` owns.

**That check is specified and NOT built** ([#958](https://github.com/substrat-run/substrat/issues/958)),
and this paragraph used to claim otherwise in the present tense. The router cannot make
it today even if it wanted to: neither adapter's hostname read joins `scopes.jurisdiction`
(`packages/adapter-cloudflare/src/control-plane-do.ts`, `packages/adapter-sqlite/src/index.ts`),
so the resolved route target carries a region and no jurisdiction to compare it against.
`dispatch` in `apps/router/src/worker.ts` then declines the comparison by name, on
grounds that contradict the paragraph above — that re-checking a region already pinned by
two configuration halves would be *a third enforcement point that can disagree*.
Until #958 settles which of the two readings wins, an EU-residency claim rests on the
wildcard Regional Hostnames config and the DO jurisdiction alone, with nothing detecting
a drift between them. Do not read anything below as describing a refusal that exists.

Two things this forecloses:

- **Workers KV has no jurisdictional storage restriction**, so it is not available as
  the cache for the router's per-request directory read — caching a hostname's route
  there would place residency-bound directory data in a globally-cached store. The
  disqualifier is the store's missing residency guarantee, not a binding ban: a
  regionalized worker *can* bind KV, and Regional Services regionalizes execution and
  TLS termination without extending to a worker's outgoing subrequests. **(Corrected
  2026-07-31, K-36:** the original "KV cannot be used with Regional Services" over-read a
  "not supported" compatibility-matrix cell into a hard prohibition.**)** Open question 5
  inherited a stronger corollary — that the read therefore cannot be cached *at all* —
  which **K-36 retires**: D1 (`eu`/`fedramp`, 2025-11-05) and DO (`eu`/`us`) jurisdictions
  are residency-safe cache stores KV lacked, so a jurisdiction-pinned D1 replica of the
  hostname map or per-jurisdiction cache DOs is available for the hot path. What open
  question 5 still owns is *freshness*, not residency: any route cache must invalidate the
  instant a tenant is suspended (§7).
- **D1 carries residency through a `jurisdiction`, never a location hint.** A
  jurisdiction is a hard constraint and restricts read replicas to it; a hint is
  explicitly best-effort. This answers kernel-design open question 7.

Two costs, stated:

- **Regional Services is an Enterprise add-on.** The EU-residency claim carries a
  plan dependency, which belongs in D-32's cost model rather than in a procurement
  conversation.
- Cloudflare logs a `DurableObjectId` outside its jurisdiction for billing and
  debugging. The ID design already anticipated this — `contracts/src/ids.ts` requires
  ids to encode nothing precisely because of it.

The contract currently allows `jurisdiction: 'eu' | null`. Cloudflare offers `us` and
`fedramp` too; widening is additive when a customer needs it.

**Consequences for the code, not yet built** (K-30): `hostnameRegion` widens beyond
`'eu'`; `bindHostname` derives the region from the scope's jurisdiction rather than
accepting it as an independent input, so the two cannot disagree; the router refuses a
region that contradicts the jurisdiction (#958 — see above; it needs the jurisdiction
carried on the resolved route target first); `verticalFor` keys on
`(slug, region)`; and an app's single identity database becomes per-jurisdiction —
the Callout demo (since removed) held Better Auth identities for every tenant in one
`AUTH_DB` regardless of their scope's jurisdiction.

#### Two things this defers

**Hostname provisioning is scope lifecycle, not a string.** The custom-hostnames API,
DNS validation and certificate issuance are states a scope passes through (§4.2), not
a column someone sets — now built as `pending → verifying → active|failed` driven by the
`CustomHostnameProvisioner` seam and the reconcile pass (#305, §4.7 above).

**Cache invalidation gets open question 5's answer, not a second one.** Routing puts
the directory on the request hot path, so a cached route that keeps serving a
suspended tenant blunts what §7 calls "a live weapon". That is the same tension as
the entitlement check — hot path or cached with event invalidation — and it should be
settled once, for both.

**Proposed answer: the routing read model** ([#3395](https://github.com/substrat-run/substrat/issues/3395),
[K-72](../decisions/K-072-the-router-reads-routes-from-a-kv-read-model-the-directory-publishes.md),
proposed). The directory publishes every route and every app's serving policy to Workers KV.
Triggers on the five tables the route read joins capture each change into an outbox in the same
transaction, the directory drains it after every call, and the scheduled pass reconciles drift.
The router reads memory → KV → the directory, which answers every miss. The router stops routing
a suspended tenant or a removed hostname, and takes a promote's policy, in an estimated four
minutes: 180 s in memory and 60 s of KV edge cache, plus KV's propagation, which Cloudflare
documents as "60 seconds or more" and which has not been measured here. That aims at D-77's
five minutes (proposed), a target chosen for request latency and KV reads over freshness, not a
guaranteed maximum: an operator who suspends a tenant or removes a hostname should expect the
router to keep serving it for up to about five minutes, and possibly longer if KV propagates late. A scope whose lifecycle delivery has landed
(§4.2) refuses sooner, at its own door, with no new mechanism. A residency-pinned route is
never written to KV (K-36); the router keeps reading it from the directory.

**There is no switch.** The router reads routes and peer-call answers from the read model wherever
its `ROUTES` namespace is bound, which it is in production and in test, and the directory is the
fallback for every key the read model does not hold: a key not published yet (asked with `publish`,
so the next read finds it), a residency-pinned one, a refusal, or a read KV failed. A router with no
namespace bound (a local run, a test) reads the directory alone. The modes that once chose between
these were removed once production had run on the read model (routes from 2026-12-03, peer answers
from 2026-12-06, with no directory fallback in a clean window; #3707): `ROUTE_READ_MODEL` (`off` /
`compare` / `on`), its `vars` default `ROUTE_READ_MODEL_DEFAULT`, and `PEER_READ_MODEL`. A secret
still set under one of those names is not read, and deleting it is housekeeping, not a change of
behaviour. Going back to the directory on every request is a code change to the router.

What answered is read from the router's own traffic. Every request the router routes writes a line
(`router: 'request'`) carrying
`routeMode` (`on`, or `off` when the `ROUTES` namespace is unbound; a window from before the modes
were removed may also hold `compare`) and `routeSource` (what answered: `memory` for this isolate alone, from read-model
entries it already held or a directory answer it remembered, `kv` when an entry
came from Workers KV, `directory` when the control plane answered, which in `on` means a miss or a
KV failure). The router's datapoint carries the same two values as `ROUTER_REQUEST_POINT.routeMode`
and `routeSource`, so one query over the `substrat_router` dataset gives the split across the
fleet. The query and the judgement of its answer are code, in `apps/router/src/route-read-evidence.ts`,
held by fixtures: `routeReadEvidenceQuery` writes one window bounded at both ends (at most a day)
with a row cap, and `routeReadEvidence` judges the answer. It sends nothing. A person runs the query
against the Analytics Engine SQL API with their own credential and pipes the answer back:

```sh
node apps/router/scripts/route-read-evidence.mjs --sql --dataset substrat_router \
  --from 2026-12-03T10:00:00Z --to 2026-12-03T11:00:00Z   # prints the query
node apps/router/scripts/route-read-evidence.mjs < answer.json  # exit 0: `on` is established
```

The judgement reports the mode every recorded request ran (`mixed` when they disagree), the `on`
traffic's split between `memory`, `kv` and `directory` with the edge's and the directory's share, and
whether any count is an estimate (a datapoint that stood for more than one request). It also lists
each reason the window cannot establish the mode, rather than dropping the rows behind it:
`no-traffic`; `unrecorded`, for datapoints with neither field, from a router built before them, and
counted beside the recorded share; `unrecognised`, for a value or a pairing the router never writes
(`off` and `compare` are always answered by the directory); and `saturated`, for an answer cut at the
cap. `established` is `on` with none of them.

Serving from the edge is most of the `on` traffic answering from `memory` or `kv`; the judgement
reports the share and sets no threshold. A share of `directory` that stays high under `on` is
the read model not answering, which has two causes the datapoint does not tell apart, since the
router falls back to the directory for both: KV reads failing (check Workers KV's own status and
the `ROUTES` namespace's read errors first, since a complete read model shows the same split
while KV is down), or KV holding no entry for the hostname (then the publisher or the backfill
needs looking at). A
hostname that resolves to nothing is answered 404 and writes neither a line nor a datapoint, so
the query counts routed requests only. A datapoint from a router built before these fields reads
both as `''`.

**Peer-call answers have their own check.** Under `PEER_READ_MODEL=compare`, before the modes were
removed, the router wrote one
line (`router: 'peer-read-model'`) for **every** peer call it compares, agreements included, with
the outcome (`agree`, `miss`, `mismatch`, `error`), the path the read model answered from (`memory`
for a warm isolate, `kv` for a cold one) and the time. `peerReadEvidence`
(`packages/adapter-cloudflare/src/peer-read-evidence.ts`) judges a window of them. It reports
parity only when something was compared, the read model answered warm and cold at least once each,
nothing failed to read, the read model never refused a call the directory dispatched, and no key
stayed wrong more than five minutes (D-77) after the directory's answer for it changed. It also
reads out each revocation, timed from the first comparison that saw the refusal, since no line says
when the directory changed: how long its key was still seen wrong (a lower bound), and when a cold
read first agreed (KV was right by then, which bounds nothing about how long it was wrong), against
K-72's 240 s estimate and D-77's bound. A revocation no comparison saw wrong, or with no agreeing
cold read inside the bound, is `not-established`, never passed. The same
judge reads the workerd parity check (`packages/adapter-cloudflare/test/peer-read-model.test.ts`,
`K-72 peer parity`), which stages what a live window cannot be told to contain: a warm and a cold
cache, a promote, a moved binding, a suspended caller and a suspended tenant. A second check
(`test/peer-parity-todo-notes.test.ts`) runs the same judge over a legitimate pair: `todo` and
`notes`, whose `substrat.calls` name each other, pushed and installed in one tenant through the
host's admin calls, and called both ways through the resolver the router's peer handler builds,
with the caller the router's dispatch set. `compare` keeps no empty read in memory, so it cannot show the 60 s an isolate under
`on` holds a refusal after access is restored; that delay is a late answer, never a late revoke. Both
checks stay as checks on the resolver and the publisher. No router writes `compare` lines any more;
the judge still reads a window from before. Peer lines are collected read-only, with an **unfiltered** tail. The
lines are logged inside the router's `PeerCalls` RPC events, which `wrangler tail --search` does not match, so a
`--search peer-read-model` tail captures nothing. The judge picks the lines out of everything else the tail holds:

```sh
wrangler tail substrat-router --format json > peer.ndjson   # unfiltered; Ctrl-C to end the window
node apps/router/scripts/peer-read-evidence.mjs < peer.ndjson   # a `compare` window: exit 0 is parity
```

A window with no `compare` line reports `no-comparisons` rather than passing.

**Under `on` the router says where each peer answer came from** (#3707). One line per peer call that
reaches the read (`router: 'peer-read-model'`, `mode: 'on'`): the key, the source (`memory`, `kv` or
`directory`), the decision's outcome alone (`dispatch` or `refused`), the time and `durationMs`, the milliseconds the lookup took (from before the
read model was asked to its answer, on the resolver's clock; the gates' decision is not in it, #4131).
**A Worker's clock only advances over I/O**: a KV or directory read is I/O and is measured, while a
`memory` hit does none and reads `0`, which is its cost and not a defect. The judge reports it per source
(count, p50, p95, max) and counts a line from before the field apart, never as `0`. A `directory`
answer carries the reason it was asked, the first that holds: `kv-error` (KV could not be read),
`refusal` (never published), `environment` (a named environment's call, D-83), `pinned` (K-36: the
directory says so only to `on`, which asks it with `explain`) or `unpublished` (a dispatch KV does not hold
yet: the key's first ask, or one before the flush). A call refused on its depth or its declared
`calls` reads nothing and writes no line, and neither does a router with no `ROUTES` namespace bound.
`peerOnReadEvidence` judges a window of them: **established** only when the window holds a read, a
dispatch was answered from memory and one from KV, KV never failed and no key stayed `unpublished`
past D-77's five minutes (a run ends at a read from KV or a refusal). `memory` includes an answer an
isolate remembered from the directory, as a route's does, which is why the dispatch from KV is
required. Every directory fallback is listed by key and reason; a refusal, an environment's call and
a pinned call are the directory's by design and are never a gap. The script judges a window holding
any `on` line as `on`, or any window with `--on`, so an empty one fails as `no-reads`:

```sh
node apps/router/scripts/peer-read-evidence.mjs --on < peer.ndjson   # exit 0: on established
```

Before a window, `scripts/peer-test-preflight.mjs --tenant <team>` (read-only, a staff `substrat login`
session for that environment's control plane) says whether the window can show anything: the
directory publishes to its routing namespace, one tenant holds one live, primary, unpinned install
of `todo` and of `notes` with a hostname each, each install's version declares the call to the
other, and whether a router has asked for a peer answer yet. It prints the steps still owed, then
the window's own (the collection, a call each way, the judge). It was written for the `compare`
window, and still prints that switch's step, which no router reads any more.

### 4.8 Tenant delete lifecycle ([#36](https://github.com/substrat-run/substrat/issues/36))

The tenant analogue of the §4.4 scope reap. Before this, `deleting` was a dead status —
written once (a dashboard team-delete) and never consumed, so a tenant marked for deletion
kept every byte forever. The lifecycle closes that:

```
active ──delete──▶ deleting ──(grace window / staff "reap now")──▶ reaped   [terminal tombstone]
  ▲                   │
  └──── un-delete ────┘   (restore during the grace window)
```

- **`deleting` is a reversible grace state.** It is an ordinary `setTenantStatus` transition
  (not a distinct action — like suspend, its before/after status is the record), so it fails
  `getScope` closed for every scope, exactly like `suspended`. Entering it stamps `deletingAt`;
  leaving it (an un-delete → `active`) clears it. **No data is reclaimed here** — the scopes are
  merely inert, and the tenant restores whole. Deliberately *not* eager: the tenant gate already
  makes the scopes fail closed, so archiving them on entry would only make the reversal harder.
- **A team's owner starts it from the dashboard.** `POST /tenants/:t/delete` is the one lifecycle
  move a tenant's own credential reaches: its own tenant, into `deleting`, and never back. A repeat
  keeps the first `deletingAt`. The dashboard checks the owner and asks first, so a refusal or an outage
  leaves the team as it was; a delete whose answer was lost is finished by repeating it. After that an event
  written in the owner-checked transaction, and its executor (`apps/dashboard/src/team-deletion.ts`), carry
  the rest until it lands. The sweeper's repeats start ten minutes
  after the delete, so none lands while the request is still taking the apps offline. The dashboard also archives the team's apps
  and unbinds their names, so an un-delete by staff brings back the tenant and its data, and the
  apps, names and logins have to be restored by hand.
- **A tenant that manages others is not deleted before them.** Managed tenants (D-80, `provisionedByTenant`)
  sign in at their manager's auth-servers and are billed through it, so while one of them is `active` or
  `suspended` the manager enters neither `deleting` nor `reaped`: a 409 that names them. The other way round is
  refused too: no tenant is created or un-deleted under a `deleting` or `reaped` manager. Both are judged where
  the directory writes, so staff routes, the sweep and a tenant created during the delete meet the same answer.
  Moving managed tenants to another manager is not built.
- **A deleting tenant does nothing new.** The router serves none of its hostnames. Its logins are
  unlinked and are offered no workspace, and its push credentials are refused every write. The monthly
  overage charge skips a month that began after `deletingAt`, unless the tenant pays for managed tenants.
- **`reaped` is terminal.** Every scope is reaped (§4.4's storage wipe, per scope) and the
  tenant's PII/config directory rows — identities and identity pools, membership tuples, roles,
  entitlements, orgs — are cleared. The `tenants` row is **kept as a tombstone** (burned slug +
  audit history) and the admin log is **kept whole** (§4.4's retention decision). Irreversible:
  only a `deleting` tenant may be reaped, and `reaped` never returns to `active` (`setTenantStatus` refuses any change from `reaped` with a conflict). `reapTenant` is
  the tenant-level analogue of `reapScope` and is directory-side only — the per-scope byte-wipe
  runs above the kernel (a hosted scope's DO is CP-less), so the caller reaps every scope first,
  then clears the directory.
- **Reaping a team revokes its connections.** In the reap's own unit, each live connection of the
  team is revoked through the ordinary revoke's statements (row tombstoned, sealed credential and
  connector state deleted, grant records tombstoned), the sealing keys of the team's connections are
  deleted, and so are its connect links not yet spent. The reap's audit row names the connections
  it revoked (`after.connectionsRevoked`, absent when there were none). A unit revokes at most `REAP_CONNECTIONS_PER_UNIT`; a
  team with more is refused with the ones revoked committed, and the next reap goes on. A cut-over
  tenant (K-68) is handed back first, and the dual-write carries the same removals to its object.
  As a second line, the connector sweep sweeps no connection of a team that is not `active`, and
  opening a connection answers none for such a team. A suspended team's connections are left as
  they are, so it comes back with every one of them, and so does a team un-deleted before its reap.
  Nothing refreshes a provider's token while the team is paused this way, so whether a provider's
  grant still works after a long pause depends on how long that provider's refresh token lives.

**Keep vs clear.** The line is the same one the §4.4 scope reap draws, lifted to the tenant:
destroy the data (scope storage) and the PII/config (identities, tuples, roles, entitlements,
orgs); keep the *witness and the burned name* (the `tenants` row + the admin log). A reaped
tenant reads like a missing one at the gate but is still visible as a tombstone in the console.

**Two ways to reap**, both staff-gated and both riding one seam:

1. **Reap now** — `POST /tenants/:t/reap`, refused unless the tenant is `deleting` (409). The
   console arms it with the same type-the-slug gate the scope reap uses. Skips the grace window.
2. **The grace-window sweep** — `runPlatformSweep`'s tenant-reap phase reaps any `deleting`
   tenant whose `deletingAt` is older than `TENANT_RETENTION_DAYS` (the tenant counterpart of
   `SCOPE_RETENTION_DAYS`). **Opt-in and unset by default** — the reap is irreversible, so a
   deployment must name a window before the sweep ever destroys a tenant; a null `deletingAt`
   (marked before the column shipped) is never auto-reaped. The default reaper composes the
   scope-reap seam (archive-if-needed → wipe each scope's DO in its app deployment →
   `reapScope`), so the control plane's orchestrated per-scope wipe applies here for free.

**Finding what nothing will clean up ([#3313](https://github.com/substrat-run/substrat/issues/3313)).**
Both reaps act only on what is already marked: an archived scope, a `deleting` tenant, a fork
past its `expiresAt`. An active scope nobody uses, a fork with no expiry, or a scope stuck half
made stays forever. Once a UTC day, `runPlatformSweep`'s stale-scopes phase lists them, in one
directory transaction (kernel `stale-scopes.ts`, run by both adapters):

| Finding | Decided from |
|---|---|
| `tenant-not-active` | a live scope whose tenant is suspended, deleting, reaped or gone |
| `vertical-gone` | a live scope naming an app the registry no longer holds |
| `unreachable` | an active primary scope with no hostname and no peer binding |
| `stuck-provisioning` | a scope still `provisioning` a day after it was created |
| `no-expiry` | a fork or preview, not archived, with no `expiresAt`: the GC never reaps it |
| `expired-not-reaped` | a fork or preview a day past its `expiresAt` the GC has not reaped |
| `archived-undated` | an archived scope with no `archivedAt`, which the retention reap skips |
| `idle` | an active primary scope with no routed request in 30 days (advisory) |

Every finding but `idle` reads only directory rows, so no scope is woken. **"Last used" is the
daily request rollup** (#2501): the newest UTC day the router counted a request it dispatched to
the scope. Nothing is stamped on the request path, since that would be a directory write per
request. So `idle` is advisory: a scope reached only by peer calls or schedules shows no request,
and one used once a year looks like a dead one. It is judged only when the rollup has read every
day of the window. Until then the `idle` findings already listed are kept as they are.

Each finding is one row keyed `(scope, finding)` with the first and latest report that made it,
so the list shows how long each has been true. A finding the latest report no longer makes is
deleted. Staff read it at `GET /stale-scopes`, and the console lists it on the Scopes page,
grouped by finding. Each row opens the scope, where Archive and Retire are the way to act. The pass
that takes the day's report writes one `stale-scopes` line to the control plane's log with the
counts. **The report moves nothing.** It deletes no scope and changes no retention setting.

**Which scopes the platform has not reached** is another staff read, `GET /scope-visits` (#3540): every
active scope whose storage gauge holds no reading from the last 30 hours, with `not-tried`, `no-answer` or
`failed`, and a code for what stood in the way (`no-deployment`, `script-gone`, `unreachable`, `timed-out`,
`refused`, `unsupported` or `threw`), never the app's own words. The gauge reads a scope on the visit it gets each day, so its newest reading is its last visit.

**Not tenant export** — that is the next section, and deliberately a separate act: deleting a
tenant and handing a tenant its data are different requests, arriving from different people,
and the second must not be a side effect of the first.

### 4.9 Tenant export ([#36](https://github.com/substrat-run/substrat/issues/36))

GDPR Art. 20 portability, and the escrow handover: `GET /tenants/:t/export` returns one
tenant, whole, in one file.

**Composed only from the sanctioned reads.** `listScopes`, `listOrgs`, `listMembers`,
`listRoles`, `listEntitlements`, `listIdentityLinks`, `listHostnames`, the store ledgers,
`listConnections`, and `exportScope` per scope. That is a constraint, not an implementation
note: §7 says the control plane must not acquire a back door into scope databases, and an
export that reached past the audited surface would *be* that back door — with lint blind to
it. Because every part is already K-24 access-logged, the trail is a property of the parts
rather than something this route has to remember.

**A different shape from a directory dump ([#40](https://github.com/substrat-run/substrat/issues/40)),
on purpose.** A directory dump is raw
tables for *recovery* — complete, byte-faithful, replayable, and unreadable to a customer. A
tenant export is one tenant's slice in the platform's own documented vocabulary (`tenant`,
`scope`, `org`, `role`, `entitlement`, `identityLink`), so the receiving party can read it
without knowing our schema. Only the per-scope `data` is raw, because that half has to be
loadable — and the round trip (export → `importScope` → same tables, same row counts) is a
test, not a claim.

Four rules the format follows, each of them a way of not lying about what the file is:

- **Masked by default; `?full=true` is the break-glass.** Same posture as `scope pull`, and
  both halves go through one heuristic — the directory records and the scope tables. An
  Art. 20 fulfilment is a deliberate, audited `full` export, which is the right shape for a
  request that is deliberate by definition.
- **Tombstones are exported; their data is not.** An archived or reaped scope's *record* is
  part of the tenant's history, so it appears in `scopes`; a reaped scope has no storage left
  to read, so nothing in `data` claims to be its data.
- **Stores are inventoried, not contained.** Per-tenant D1/R2 stores appear as a ledger
  (kind, app, binding, ref). Their bytes are not in the file, and saying so is the point:
  an export that silently omitted them would read as "this is everything".
- **The admin log is `full`-only.** It records what *staff* did — not data the customer
  provided, and it carries staff actor ids and internal action vocabulary. Not Art. 20
  material, but exactly what an escrow or a dispute needs, so break-glass reaches it.

**Jurisdiction is checked across the whole tenant, and refuses as a unit.** One pinned scope
taints the file (K-7/K-32: an export lands on a machine outside the platform's control), so
the route refuses rather than exporting the global scopes and quietly omitting the rest — a
partial export that does not announce itself as partial is the failure worth avoiding.

**Retention is settled** ([#557](https://github.com/substrat-run/substrat/issues/557)): the
admin log is append-only with no sweeper — kept whole, §4.4's decision — the access log
prunes only what has drained, and the stored copies (`scopes/` reap copies, `access-log/`
batches) live under operator-chosen windows, unset by default. Every deletion schedule on
the platform is one a human named.

### 4.9 Directory backup and restore ([#40](https://github.com/substrat-run/substrat/issues/40))

> **Target architecture — the target replaces the daily whole copy.** A directory object recovers
> by point-in-time restore and an incremental export
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)).

Everything above protects one tenant's world. This protects the map that makes every tenant
addressable — and §7 already named the stake without resolving it: *the directory becomes a
real database, with its own migrations and backup story… losing it is losing the platform, not
losing a cache.*

**Three jobs, and only one of them wants a scheduled backup.** The scope-level ones are
already answered, better, by mechanisms that are not this:

| Job | Instrument | Status |
|---|---|---|
| Operational rollback of one scope | DO SQLite PITR (~30 days, continuous) + `rewindScope` | Built. **Strictly better than a daily copy — scheduled per-scope backups are deliberately not built.** |
| Survive a reap | The copy the reap takes first (§4.4, [#493](https://github.com/substrat-run/substrat/issues/493)) | Built |
| Portability / escrow / DSAR | On-demand `exportScope`, a few times a year | Separate ([#36](https://github.com/substrat-run/substrat/issues/36)) |
| **Losing the directory itself** | **This** | **Built** |

PITR protects against corruption *inside* a database. It cannot answer for the directory,
because the directory is a single Durable Object: a control-plane bug that deletes it outright
leaves nothing to point PITR at, and no scope knows its own tenancy, hostname or bound version
well enough to rebuild the map from below.

**The mechanism.** `exportDirectory` is a logical row-dump of the whole directory — tenants,
scopes, hostnames, apps, entitlements, identities, *and the audit spine* (a directory
restored without its history cannot say what the platform did before the restore). The
platform-sweep cron calls `backupDirectoryIfDue` last in each pass, after the phases that
mutate the directory, so a copy is of a settled directory rather than one mid-sweep.

- **Read and stored a page at a time** ([#2868](https://github.com/substrat-run/substrat/issues/2868)).
  The whole dump outgrew the directory's 128 MB isolate (every push keeps its manifest in
  `vertical_versions`), and from 2026-09-09 every attempt reset the directory instead of
  storing a copy. `exportDirectoryPage` answers about 4 MiB of cells at a time, and the store
  writes each page as its own object under a manifest written last, so an unfinished copy is
  never listed. The first page copies every table into a snapshot inside the directory's own
  SQLite, in one turn, and every page reads that: the copy is of one instant, whatever is
  written, replaced or migrated while its pages are read. The last page drops the snapshot. One
  a copy left behind is dropped by the next copy's first page, a table per turn and before the
  snapshot's own transaction
  ([#3422](https://github.com/substrat-run/substrat/issues/3422): dropped inside it, a 1.5 M-row
  leftover doubled that transaction, and every retry failed and reset the directory). Pages a
  cut-off copy left in R2 are swept by a later commit once they are a day old.
- **A copy may span passes** (#3422). A scheduled pass reads a copy for at most five minutes
  (`DIRECTORY_COPY_PASS_BUDGET_MS`), then pauses it. The attempt note keeps the next page's cursor
  and the pages written so far, and the next pass resumes from there, on the same snapshot. A copy
  that needed 834 of a cron invocation's 900 s one day was killed the next, which is what this
  prevents. A pause older than 12 hours, or one the directory no longer holds (a later copy or a
  restore replaced its snapshot), starts again. `force` reads the whole copy in one call.
- **Append-only and log tables are read by reference** ([#3325](https://github.com/substrat-run/substrat/issues/3325),
  the interim [D-78](../decisions/D-078-a-directory-object-recovers-by-point-in-time-restore-and-an-incremental-export-not-a-daily-whole-copy.md)
  names until the tenant-scale RFC's step 3). The snapshot wrote one row per directory row a
  day, 44 % of the directory's rows written, and most of it was five tables: the admin log and
  the version migrations (append-only) and the admin log, access log, ops failures and sweep runs
  (logs). The admin log is a **log**, not append-only, because the K-70 window prune can take its rows.
  The cost days (`_substrat_cost_days`) are read so too, as a log: a read day's numbers are never written
  again, and what changes in place is whom a row is attributed to, which the rollup brings up to date after a restore.
  A day whose scripts were counted before it could be read has its rows replaced when it is: a copy that has not
  read the table to its end by then is refused, since the new rows may take the old ones' row ids in another order.
  With `DIRECTORY_BACKUP_BY_REFERENCE=on` those are not copied; their pages read the live table
  up to the rowid it held at the first page. An append-only table that loses a row under that
  horizon while the copy is read refuses the copy, and a deploy that alters one of the tables
  does too. A log table may lose any number of rows meanwhile, but when it has been read to its end the
  rows it still holds under the horizon are counted, and a copy that carries fewer is refused: one row
  read for each of them, once a copy. Stored with the copy (`left`) is at least how many left. It is a count, so a gap no
  larger than the number of rows that left after they were read is not seen. A refused copy is not stored:
  the copies before it are kept, staff get one `refused` fault for the day, and a new copy is tried after six hours. What
  each log may lose or change, and why the copy is still right, is in
  `adapter-cloudflare/src/directory-copy-reference.ts`. `verify` copies as before and reports
  what a by-reference copy would have held; unset or `off` is the copy as before.

  **What a restore brings back, and where to read it.** A copy holds the rows its tables held when it
  was read, so a restore from it brings back every row the directory still had that day. It does **not**
  bring back what had already left the directory: drained access-log rows (in R2 under `access-log/`),
  ledger rows past their retention (gone by policy), and, once an admin-log window prune is on
  (`DIRECTORY_LAKE_PRUNE` naming `admin_log` with `DIRECTORY_LAKE_ADMIN_WINDOW_DAYS`, off everywhere
  today), the **admin-log rows older than that window, which are in the lake only**, sealed in its
  archive (`directory-lake-archive.md`). The person restoring reads this here, in the registry's header
  and entry (`directory-copy-reference.ts`), and after a restore finds those older rows through the
  lake's admin-log read, not in the restored directory. Which copy is whole is
  `GET /api/directory/backups/reference`. **Open decision for the owner:** after a tenant is deleted its
  archive key is gone, so that tenant's pruned admin-log rows cannot be opened once the copies that still
  hold them have aged out (30 days). No prune is on, so nothing is lost today; it must be decided before
  one is switched on.
- **A PITR bookmark with every copy** (#3325). The first page takes the directory's
  point-in-time-recovery bookmark right after the snapshot, and the copy's manifest carries it,
  so a rewind of the live object (within Cloudflare's 30 days) and a restore of the copy name
  the same instant.
- **Cadence: one copy a day.** Enforced by reading the newest stored copy, not by a second
  trigger — so the quarter-hourly cron takes one per day, a missed tick is caught up on the
  next pass (late, never never), and the schedule needs no durable state of its own. A copy
  that fails is waited out for six hours before the next is tried: each attempt is noted
  before its first read, so even one that resets the directory leaves the note behind.
- **A failed copy is an ops failure** (#3422), operation `directory.backup`, so the staff digest
  mails it and the console's Issues view lists it. A copy that throws is recorded where it
  throws. One whose pass was cut off says nothing, so the next copy to start records it. For two
  days of failed copies the cron's log line was the only sign, and nobody saw it.
- **Retention: 30 copies**, matching the DO PITR horizon so the two defences expire together
  instead of leaving a window covered by neither. Pruned only *after* a successful capture: a
  failed backup must never be the thing that deletes the last good copy.
- **RPO ≤ 24h, RTO ≤ 1h** for a directory loss. The RPO is the cadence. The RTO is the
  runbook below, which is minutes of work plus deploy time; it is stated as an hour because it
  includes noticing.

**What this does and does not cover.** The bucket lives in the platform's own Cloudflare
account, so it survives *losing the directory* — a bug, a bad migration, a deleted DO — but
**not losing the account** (billing suspension, account compromise). That is an honest limit,
not an oversight: the `DirectoryBackupStore` seam is provider-neutral precisely so an
off-account target is a drop-in when that risk is worth paying for.

**Restore is a REPLACE, not a merge.** The dump's contents become the directory, and anything
created since the copy was taken is gone — a merge would silently interleave two histories of
the same tenant. The dangerous case is therefore not a slip of the fingers but a *replayed*
restore against a control plane that already recovered, so `POST /directory/restore` refuses a
directory that still holds tenants unless the body says `overwrite: true`. An empty directory —
the actual disaster — needs no such ceremony.

**Runbook.** Rehearsed in the contract suite against both adapters (capture → diverge →
restore → keep serving), which is what turns this from a claim into a procedure:

1. `GET /api/directory/backups` — what is held, newest first. This is also the answer to *is
   the backup actually running?*, and the reason the routes 501 rather than answering an empty
   list when no store is bound: "nothing held" and "nobody is looking" must not read alike.
1a. `GET /api/directory/backups/reference` (#3389) — can the by-reference copy be relied on. `verdict` is
   `whole` (the last copy that read tables by reference passed its counts, and `lastByReference.capturedAt`
   says when; the note says what was counted, and that log tables were not on a copy stored before they were), `not-whole`, `none` (the switch has not produced one yet) or `newest-not-by-reference` (a newer copy
   was taken the old way, so read `faults`). `faults` are the failure-ledger rows `directory.backup.reference`, one
   per day's copy and cause (`differs`, `refused`, `read-failed`), each saying what failed and what to do.
   `newestSizes` is the newest copy's own count of each table, largest first: the rows its pages carry and the bytes
   they take in the stored pages (the table's JSON), and whether the table was read from the snapshot the copy's
   first page takes or by reference. The copy counts them while it writes the pages it stores anyway, so no read is
   added; a pause carries the count to the pass that resumes it, and the manifest keeps it (`tableSizes`). A copy
   written before sizes were kept, or resumed from a pause that carried none, has `null`. The snapshot is one
   transaction over every table read from it, so the `snapshot` rows are the ones to watch.

   **What a restore from a by-reference copy finds.** The copy stores the rows it read: the pages hold the tables
   themselves, so nothing in it points at a live table. What it leaves out is what already left the directory
   before the copy: drained access-log rows (in R2 under `access-log/`), rows removed by the ledgers' retention
   (gone by policy), and, once the K-70 prune is on, admin-log rows older than its window (in the lake only;
   `directory-copy-reference.ts`). A restore from the copy alone has the rows the directory held that day.

   **Turning it on in TEST, and reading one night.** Set `DIRECTORY_BACKUP_BY_REFERENCE=verify` first and read
   `faults` after a night: an empty list and a `whole`-less `none` verdict mean `verify` found nothing differing
   (it still copies everything). Then `on`; the next due pass stores one copy, and the same read says `whole` with
   that copy's `capturedAt` and per-table `expected`, `read` and `left`. A `refused` fault on two days running means a
   prune or a deploy is changing a table under the copy every night: find it and report it. Whatever the fault,
   leave the switch as it is: the copies already stored are kept, and a refused or failed copy is tried again
   within hours. Turning it `off` is not the way back, because the next copy is then a snapshot of every table
   in one transaction, which is not shown to be safe for a large directory. The production switch stays with
   the owner.
2. `GET /api/directory/backups/:capturedAt` — pull the dump to disk if you want it off-platform.
   It joins the copy's pages into one answer, so a copy larger than the control plane's isolate
   (today's are) cannot be served this way; read its manifest and pages from the bucket
   (`directory/<capturedAt>.json`, then `directory/<capturedAt>/<stageId>/<n>.json`) instead. The
   restore in step 3 does not depend on this step.
3. `POST /api/directory/restore` with `{ capturedAt, overwrite }`. The directory is replaced,
   the schema is re-asserted forward (a copy taken before a directory migration is carried to
   the running code's shape, never rolled back to the old one), and the restore is audited as
   `restoreDirectory` in the log it just replaced. **A copy is read a page at a time**
   ([#3494](https://github.com/substrat-run/substrat/issues/3494)): today's copies are hundreds of
   megabytes, more than the control plane's isolate holds (128 MB) and far more than one RPC to the
   directory carries (32 MiB). So the route reads the stored pages one by one (the store's `pages`),
   and the host stages each in the directory object (`stageRestorePage`, one RPC per piece of at
   most 8 MiB). The directory then replaces itself from that stage in one transaction
   (`commitStagedRestoreAndAudit`), with the same refusals, epoch and audit row as a whole dump; the
   row's `after` says `paged: true` and how many pieces were staged. A restore that fails or is cut
   off part-way leaves the directory as it was and its stage is discarded; a stage nobody wrote to
   for 15 minutes is replaced by the next restore. The stage is the directory object's own: no dump
   carries it, and a dump that names it is refused. Every directory table is built from the
   running code's schema and takes only the dump's rows, by column name: the `_substrat_*` tables
   since #1898, so a dump cannot decide how the tenant-level tuples and roles the checker reads
   compare, and the registries (`tenants`, `scopes`, `verticals`, …) since #1912, so a dump cannot
   decide a default such as `verticals.tenant_provisioner`'s either. A dump that names a table
   this code does not build, spine or not, is refused whole, naming each such table; so is a
   column named for SQLite's rowid, or a table with a foreign key to the spine. A column this
   code does not know is kept as a plain untyped column, with its values.
   A refusal that says `does not build: <table>` means the dump holds a table this version of
   the control plane has no schema for, so it could not read those rows even if it loaded them.
   Two ways on: roll the control plane forward to the version that took the dump (a newer
   release builds the table) and restore again; or, when the named tables are not ones any
   release built (a hand-made or foreign table), remove them from the dump and restore again.
   A refusal naming `_substrat_identities_new` or `_substrat_admin_log_new` means the dump was
   taken from a directory a torn pre-#1573 rebuild left behind, whose rows may exist only in
   that scratch table: move them into the real table's rows in the dump, drop the scratch
   table from it, and restore again.
4. **Then re-check what the directory does not hold.** A restored directory brings back the map;
   it does not bring back what was never in it, and a recovery that stops at step 3 is only
   partly done:
   - **The schedule kill switch's record rolls back with it** (#1674). `_substrat_system_switches`
     is a directory table, so it comes back as it stood when the copy was taken, while each
     scope's own OFF marker is untouched. The admin log rolled back with it too, so it cannot
     say what moved after the copy; the scopes can. For each scope (`GET /scopes`), read
     `GET /tenants/:t/scopes/:s/system-grants`, which reports the scope's own position
     (`schedules`) beside the record's (`recorded`):
     - `schedules: off`, `recorded` not `off` — switched off after the copy. Repeat the OFF
       (`DELETE .../system-grants`), with the incident's reason: it is idempotent on the scope
       and records it again. Left alone, the next wipe of that scope would lose the switch.
     - `schedules: on`, `recorded: off` — ambiguous after a restore: switched back on after
       the copy, or a scope that lost its marker (the drift the record exists to repair).
       Left alone, the next reconcile switches it OFF — the fail-closed answer. If it was
       restored on purpose, repeat the restore (`POST .../system-grants`), which records `on`.
     - Everything else agrees and needs nothing. Never replay OFFs from memory or from a log:
       an OFF followed by a restore after the copy would switch a healthy module back off.
     A dump taken before the table existed is backfilled from its own admin log instead.
   - **The staff roster is in D1** (`AUTH_DB`, `staff_actor` — §4.4/#42), deliberately outside
     the directory DO. A directory restore does not restore who may sign in; that database has
     its own backup story (Time Travel), and recovering into a *new* deployment means pointing
     at it or re-seeding it.
   - **Worker secrets are not data.** `PLATFORM_SECRET`, the OIDC client config, `CF_API_TOKEN`,
     `SESSION_SECRET` — none live in the directory, so a recovery into a fresh worker re-puts
     them (`scripts/secrets.mjs`). A restored directory in front of a worker missing
     `PLATFORM_SECRET` looks healthy and provisions nothing.
   - **A connection revoked after the copy stays revoked** (#4828). The restore reads the
     revocations the directory holds (`_substrat_connections.revoked_at`, the tombstone a revoke
     keeps) before it drops anything, and applies each again once the copy has loaded, in the
     same transaction and at the time of the revoke: the row is tombstoned, its sealed secret and
     connector state deleted, its grant records tombstoned (`reapplyConnectionRevocations`). So a
     copy older than a revoke never hands back the credential. What it cannot see is a revoke the
     directory being restored over no longer holds: restoring into an empty directory, or over one
     that was itself restored from an older copy, loses the revocations made after the copy, as it
     loses every other write after it. A connection whose team the directory being restored over
     holds as reaped also loses its sealing keys, as the reap deleted them, so a copy older than
     the reap brings back none of the team's credentials.
   - **Sealed rows need their key.** Anything a deployment stored through a `SecretBox` (the
     `_substrat_connection_secrets` shape) restores as ciphertext, readable only with the same
     key that sealed it — so key rotation and directory restore have to be reasoned about
     together, or you recover rows you cannot open.
   - **Scope data is untouched by all of this.** It lives in the apps' own Durable Objects,
     which is exactly why restoring *the map* is a different and much smaller act than restoring
     the world.

### 4.10 Impersonation: acting as a principal (K-42, [#868](https://github.com/substrat-run/substrat/issues/868))

§4.4 records who changed the directory, §4.6 who read it and who was refused inside a
scope. None of them let a staff member **see what a named person sees** — so supporting a
customer's live app meant asking them to screenshot things, and the only
impersonation in the tree was `ALLOW_DEV_HEADER`, correctly labelled *"never a production
path."*

A **session** is the unit. `HostAdmin.beginImpersonation(actor, { tenantId, scopeId,
principal, reason, minutes?, mode? })` mints one; `ScopeHost.getImpersonatedScope(session,
tenantId, scopeId)` is the fourth scope door, beside the principal, connection and system
ones. Inside, the operation is ordinary: the permission model answers about the
**impersonated principal**, through the same checker, with no override branch — so a
session against somebody who holds nothing is refused precisely where they would be.

**Two actors on every record.** The outbox envelope, the scope-local denial row and the
platform-intent journal each gain an `impersonation` (`{ session, by }`), stamped
kernel-side on K-34's pattern. `actor` stays the impersonated principal, because that is
who the permission model answered about and whose domain fact it is; this says who was
holding the keyboard. Module code can neither supply it (it is not on `DomainEventInput`)
nor suppress it — and it cannot **read** it either, which K-34 did not need: an app
that could see the session could hide rows from it.

| | what bounds it |
|---|---|
| authority | the impersonated principal's, resolved the ordinary way |
| time | `expiresAt`, capped at `IMPERSONATION_MAX_MINUTES`, re-read on **every** invoke |
| intent | a required `reason`, recorded on the session and in the admin log |
| effect | `read-only` unless asked otherwise — the transaction is rolled back, not committed |

**Read-only is a mechanism.** The effecting verbs (`emit`, `requestPlatform`, `grant`,
`revoke`, `link`) refuse by name, which is the half a support engineer sees; the rollback
is the half that holds when a handler writes a row with plain `ctx.sql.exec` and calls
none of them. The operation still runs and still answers — only its writes do not survive.

**The admin entry precedes the session** (K-33's failure ordering): `beginImpersonation`
records before it returns, so a durable row exists before any operation can run under it.
`endImpersonation` closes one early and is idempotent; `listImpersonations` reads the log
and is access-logged like every other staff read (§4.6). Sessions are never deleted — one
that existed is why some rows carry the stamp they do — and an expired session is a
different fact from an ended one.

**Not built here:** the HTTP route and the console's "viewing as…" banner. This is the
kernel seam and both adapters; the surface above it is its own piece of work.

## 5. Billing: meter, do not bill

**No billing system, no payment rail, no invoicing in v1.** Instead: make the meters that
are honestly computable *honest*, and display them.

- **Meter 1 (base fee: per tenant + per active scope)** is a `COUNT` over the directory once
  `status` actually transitions — which §4.2 delivers. Free. Ship it as a number.
- **Meter 2 (per-module licensing)** becomes computable the moment §4.3's entitlement store
  exists: entitlement flags *are* the SKUs (§9). Also free.
- **Meter 3 (usage: Tier-2 events retained, storage GB, API calls)** is computable for
  everything but exact API counts (amending D-30's "uncomputable",
  [#39](https://github.com/substrat-run/substrat/issues/39)):
  - **Storage** of scope databases (§5.2): readable on demand per tenant, and kept as a stored
    daily gauge, thirteen months of day rows, that `/meters` serves without waking a scope.
    Attachment bytes are kept beside it, as the scope's attachment rows record them, and never
    in it. Per-tenant D1 databases and lake history are not in it either.
  - **Model usage** (D-59): the `_substrat_model_usage` ledger, drained from `model-usage`
    platform intents and kept 400 days, read at `/model-usage`. The app reports its own
    lines, so the ledger is as complete as what apps report.
  - **Events retained**: every row shipped to the lake carries a `bytes` column, so lake bytes
    can be summed per tenant (after removing rows shipped twice; the query is in
    `pipelines-sink.ts`). No route reads them yet, and a lake row names no app.
  - **API calls are not computable exactly.** Reads emit nothing on the spine, and the router's
    request datapoints in Analytics Engine are sampled and kept three months, so any count
    taken from them is an estimate. That estimate is now kept: the platform sweep rolls each
    closed day up into the directory, one row per (tenant, app, scope), before the
    datapoints age out (§5.3). An exact counter at the router comes only when pricing uses
    requests as a unit.
  - **Still pending** ([#2501](https://github.com/substrat-run/substrat/issues/2501)): the
    billing retention horizon itself, which waits on the maintainer's bookkeeping (§5.3). The
    request rollup, the daily meter snapshot and the ownership history (§5.1) and the attachment
    bytes (§5.2) are kept. None of it prices anything.
- **Meter 4 (network transactions)** needs the cross-tenant order flow (§5.4, plan §8.4),
  which does not exist.

The rule: **a meter you cannot compute is not a pricing decision, it is a data-pipeline
project.** §9's four meters are a commercial design, correctly made in advance; meter 4 and
the exact half of meter 3 sit downstream of infrastructure still on the roadmap. Build what
falls out of work you are doing anyway, show the numbers, and let the first invoice wait until someone is
actually paying — at which point the pricing conversation will have facts in it.

### 5.1 What the meter counts ([#38](https://github.com/substrat-run/substrat/issues/38))

> **Target architecture — the target moves this.** Meter days, usage and cost days are data that
> grows with tenants times time: shipped to the lake, with a window kept in the object
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)).

Meters 1 and 2 are one directory read — `HostAdmin.readMeters(actor, { tenantId? })`,
served at `GET /meters[?tenantId=]` (staff-only) and rendered in the console's **Meters**
view, plus a per-tenant card on the tenant page. A reading is recomputed per call and
stamped `readAt`, because a persisted running total is the first half of the billing ledger
D-30 declined to build. What is kept instead is a daily snapshot of the reading, not a total
(below).

Two rules turn row counts into *commercial* numbers, and both live in one place
(`foldMeterReading` in the kernel, fed by each adapter's three projections) rather than in
whichever surface renders them:

- **Billable means effective, not stored.** Suspending a tenant does not touch its scopes'
  rows, but `getScope` fails closed for all of them (§4.1) — so a scope stored `active`
  under a non-active tenant counts as suspended, exactly as the console's `effectiveStatus`
  has always counted it. A meter over stored status would invoice a tenant-wide outage.
  The same rule makes meter 2 agree with meter 1: a SKU held by a suspended tenant is still
  *held* (suspension revokes nothing) but is not revenue, so it is absent from the billable
  count while the tenant's own row still shows the grant.
- **Expiry is decided at `readAt`.** An expired grant is gate-dead (#33), so it bills
  nothing — but it is reported as `expired` rather than omitted, because a lapsed trial is
  a renewal, not an absence.

Meter 2 groups by `(entitlementKey, plan)`: the flags *are* the SKUs (§9) and `plan` is
what makes a tier data instead of operator convention, so "how many tenants are on `pro`
of this module" is a read rather than a re-derivation.

**Meter 4 has no route, no field, and no placeholder**, and the console says so where an
operator would go looking for the number. Its absence is a property of the architecture (no
cross-tenant order flow), not a slice that was skipped. **Meter 3 is not one reading on
`/meters`**: its computable parts are read where they are kept (storage on `/meters` and
`/meters/storage`, model usage on `/model-usage`, estimated request counts on `/meters/requests`).
Lake bytes have no reader yet; the console's Meters view says the same. Exact API counts stay
absent because reads emit nothing on the spine.

#### Kept daily ([#2501](https://github.com/substrat-run/substrat/issues/2501))

A recomputed reading answers for now only. A past day's meters 1 and 2 cannot be read back from
the directory, and the admin log does not hold them either: it records scope transitions,
tenant status and entitlement grants and revokes, but not an expiry, which is decided lazily
from `expires_at` and leaves no trace of its own. So the scheduled pass keeps the reading.

- **One row per (UTC day, tenant)** in the directory's `_substrat_meter_days`: the tenant's
  status and whether it is billable, its scopes by effective status (`meterScopeCounts`), the
  same counts split by the app each scope runs, and every grant it holds (key, plan,
  expiry) with whether it was live at the snapshot's instant. The fold is `foldMeterReading`,
  so a kept day follows the same two rules as `/meters`, and the per-app split counts each
  scope with the fold's own `countScope`, so it sums to the tenant's counts. Counts and keys only.
- **A reaped tenant has no row.** It is a tombstone that holds no scope and bills nothing; one
  row per day for every tombstone would grow the table with nothing in it. A tenant being
  deleted still has a row, not billable.
- **Taken by the first pass of the day, in one transaction.** The pass reads the tenants, their
  scopes and their grants and writes the day's rows in the same directory transaction, so the
  rows are one instant's reading, `readAt`. The first pass of the day takes it, and the later
  passes find the day taken and do nothing. A snapshot is the state at that instant, early in
  the day, not an account of the whole day: a scope created and archived between two
  snapshots is in neither.
- **Placed after the scheduled work, just before the request rollup.** Its reading is the
  directory as the pass leaves it, reaps included. Ahead of the rollup, a slow Analytics Engine
  answer cannot push the reading later, and both run before the access-log drain, which
  ships their reads in the same pass. The snapshot has a deadline (30 seconds), past which the
  attempt counts as failed; a snapshot that commits after it still stands.
- **A failed attempt writes nothing, and the next pass tries again.** `_substrat_meter_day_takes`
  keeps one record per day: when it was last tried, when it was taken, how many tenants it met,
  and why the last attempt failed. A failed day is retried on every pass of that day, since the
  snapshot is a directory read with no outside budget to spare, and the earlier in the day it
  is taken the closer it is to the day's start. A failure reaches the failure digest once, when
  its run begins: an attempt that repeats the error of the attempt before it, across midnight
  too, is counted and not mailed again until a snapshot is taken. Every attempt carries its run
  on (`failingSince`, `failingCount` on the day's record), and every pass of a day not yet
  taken makes one, so the scheduled pass's log line names the run on every pass it lasts. A day
  no pass managed to take keeps its failed record and no rows: a later day cannot take it.
- **A day no pass took is not a day without tenants.** `GET /meters/days` (staff-only) serves
  the rows over an inclusive window of days (by default the 31 days ending today), narrowed
  with `tenantId`, with the record of each day in the window and `truncated` when a page stops
  at its bound.
- **Kept for the billing horizon, and through a tenant reap.** The rows follow
  `BILLING_ROLLUP_RETENTION_MONTHS`, `null` until the maintainer's bookkeeping sets it, so
  nothing is pruned (§5.3). Reaping a tenant keeps its rows, as it keeps its request rows: they
  are what a final invoice, or a dispute about one, is answered from.
- **Opt-in per deployment.** The hosted control plane turns the phase on; a host without the
  directory methods skips it.

#### Who owned an app, and when ([#2501](https://github.com/substrat-run/substrat/issues/2501))

Usage is attributed per tenant and per app, and a past period bills the builder who owned
the app then. `verticals.owner_tenant` says only who owns a slug now, and a slug deleted and
registered again, perhaps by another tenant, left no trace of its first owner outside the admin
log. So the directory keeps each registration as a period.

- **`_substrat_vertical_owners (slug, owner, since, until)`**, `owner` null for a
  platform-owned app. A period opens in the transaction that inserts the `verticals` row and
  closes in the one that deletes it. A slug never changes owner in place (a conflicting
  re-registration is refused), so those are the only two transitions, and a partial unique index
  holds at most one open period per slug.
- **Backfilled, at start and after a restore.** Every app with no open period gets one from
  its own `created_at`: on each start of either directory, and inside a directory restore once the
  dump's rows are in, so a dump taken before the history comes back with one. A registration
  before that, of a slug deleted and registered again, is in the admin log only. A restore also
  closes an open period whose slug has no `verticals` row (kept, not dropped), at the restore's
  reading of the wall clock or the period's own `since` if that is later, so the slug can be
  registered again; a dump with two open periods of one slug is refused. That is the whole
  reconciliation: it changes nothing about a slug that has a row, so a closed period from the dump
  can overlap the one backfilled from `created_at`, and an open period's owner is kept as dumped.
  A `since` ahead of the clock closes at that `since`, and a later registration then opens a period
  that overlaps it. Every period stamp is read on the one wall clock both hosts stamp `created_at`
  with (`verticalOwnerNow`).
- **Served for a deleted slug too.** `GET /verticals/:slug/owners` (staff-only) lists every
  period, oldest first; a slug never registered has none.
- **Kept for good.** One row per registration is tiny, and it is the record a later invoice or a
  dispute needs, so it is not governed by `BILLING_ROLLUP_RETENTION_MONTHS` and nothing prunes it.
  A tenant reap keeps the periods that tenant owned, as it keeps the `tenants` tombstone and the
  billing day rows: a period names a tenant id, never a person. A horizon for it later would be
  an additive change.

### 5.2 Storage, read on demand ([#1524](https://github.com/substrat-run/substrat/issues/1524))

One tenant's storage is the sum of its **scope databases**, and it has two forms. The
**live reading** is taken when someone asks and is not kept: `GET
/meters/storage?tenantId=…[&cursor=…&limit=…]` (staff-only, like `/meters`), rendered as
the **Storage** card on the console's tenant page. The **stored gauge** (below) is the
daily sample the platform sweep keeps in the directory, which `/meters` reads without
waking anything. Each scope
answers `SqlStorage.databaseSize` on Cloudflare and `page_count × page_size` on SQLite,
through `HostAdmin.scopeDatabaseSize` when the scope is co-located and through the
app's `/internal/database-size` when an app's deployment holds its DO.

**The on-demand reading came first, by decision.** A stored gauge would have bundled a
migration, a cadence and a billing-truth decision before anyone had seen a number, and the
cadence looked like a trap: a reading wakes the scope. The stored gauge below answers that
without a wake of its own. The on-demand reading stays the live one:

- **No fleet-wide form.** `tenantId` is required, and the card reads nothing live until the
  button is pressed.
- **Bounded per request.** A reading is one page of the tenant's scopes, at most 200
  (default 50), with at most 8 reads in flight. A tenant with thousands of scopes is read a
  page per press, and the card says how many scopes remain unread.
- **A partial sum says so.** A scope whose read fails (its DO is unreachable, or its
  deployment predates the route and answers 501) is listed with the error and left out of
  the sum, and the reading is `complete: false`. A sum is labelled a total only when ONE
  page, read from one directory listing, covered every non-reaped scope and none failed. A
  walk over several pages is never a total. The directory has no revision to compare between
  pages, so a scope reaped and another provisioned mid-walk can swap places with every count
  still agreeing, and the card says the directory may have changed. A scope naming an app that
  no deployment resolves fails. It is never read from the control plane's own namespace,
  where it would wake an empty placeholder and report that size.
- **Reaped scopes are counted, not read.** Their storage is gone.

**Explicitly excluded**, in the reading's `excluded` field and on the card:

- **Attachment files.** Their bytes live in a blob store. The scope holds only their rows. The
  stored gauge keeps what those rows sum to beside its figure (below), never in it.
- **Per-tenant D1 databases** (`GET /tenants/:id/stores` lists them, without sizes).
- **The lake.** Its `bytes` column is event history as shipped, a different quantity.

Preview forks are scopes of the tenant and are included. Backups are objects in a bucket
and are not. The number is what the scope databases occupy, free pages included, which is
what Cloudflare bills a DO for. It is not live row volume.

#### The stored gauge

The scheduled pass keeps a **stored** figure beside the live one, and `GET /meters` serves it
as `storage` on each `perTenant` row and summed on the reading. Serving it is a directory read.

- **Every scope that holds a store is measured.** That is every status but `provisioning`
  (no store yet) and `reaped` (its store is gone). An archived or suspended scope still holds
  its storage until reap, so it is in the figure and on the bill.
  `archiveScope` deliberately accepts a scope still in `provisioning` (a failed provision is
  archived; it is how a stuck scope is abandoned). Such a scope never held data, so the
  archive records the status it left in `scopes.archived_from_status`, written with
  `archived_at` and cleared with it on unarchive. A scope archived from `provisioning` is
  neither read (a read would create the spine it never had) nor counted. A row archived
  before the column existed has NULL there and is measured as before; there is no backfill.
- **No wake added to the serving fleet.** The pass already reaches every active scope's DO on
  every tick, through the platform-intent drain (`/internal/platform-requests` → the scope DO).
  The storage phase runs straight after it and reads an ACTIVE scope only when that drain
  reached it in the same pass (the executor drain, on a host with no platform drain), so the
  read is one extra request to a DO that is already awake. A NON-SERVING scope (suspended,
  archiving, archived) is reached by no drain, so the phase reads it anyway: that is the one
  wake the gauge adds, at most once a day per such scope, inside the same batch. On the hosted plane
  the read goes through the app's `/internal/database-size`, the same route as the live
  reading, with the same rule: no deployment resolves, the read fails; it never falls back to
  the control plane's placeholder namespace.
- **Bounded.** A scope is due when the phase last tried it a day ago or never has. At most 100
  scopes are read per pass, never-tried first, then the longest since a try; the rest wait for
  the next pass (`deferred` in the sweep report). `batch: 0` pauses sampling. Every try is
  kept in `_substrat_scope_storage_attempts` (one row per scope, with the error if it failed),
  which is what the phase picks by: a scope that keeps failing is tried once a day, never on
  every pass ahead of the readable ones, and reaches the failure digest once a day.
- **One row per scope per UTC day** in the directory's `_substrat_scope_storage`, the day's
  latest reading (a later same-day reading replaces it, an older one never does). The row is
  written only for a non-reaped scope the directory holds under the named tenant. Kept
  **thirteen months**, pruned by the same phase at most 500 rows per pass. A reap deletes
  the scope's attempt row and keeps its day rows until retention (#2515): history reads admit a
  reaped scope through its tombstone row, while `latest`, the attempts and `/meters` do not.
- **A failed read keeps the last value, and is named.** It is a `storage` error in the pass
  report and the scope's attempt row, and the figure on `/meters` counts it (`failing`, with
  `lastFailedAt`), so the console says "the last read of N scopes failed" rather than letting
  them go silently missing. The next successful read clears it. A scope bound to no app
  is skipped, not failed. An app deployed before `/internal/database-size` (it answers 501,
  or 404 with no route at all) is a **standing condition**, like a paused cross-app edge:
  it is recorded as the scope's failing attempt, with "redeploy it" as the reason, but kept out
  of the pass's `errors`, so the failure digest does not mail it every day.
- **Labelled by coverage and age.** The figure carries `sampled` of `total` non-reaped scopes
  and the `oldestReadAt` it is "as of". The console calls it a total only when every scope is
  sampled, none is failing and the oldest sample is under two days old; otherwise it is
  `partial`, `failing` or `stale`.
- **History, not yet a price.** The day rows are what a byte-day (and so GB-month) figure
  needs, through `HostAdmin.listScopeStorage`. Nothing prices them yet, because a GB-month
  over days the pass did not sample is a coverage question the bill has to answer first.
- **Attachment bytes beside it ([#2501](https://github.com/substrat-run/substrat/issues/2501)).**
  The same attempt reads what the scope's attachment rows sum to, and keeps it as its own day
  row in `_substrat_scope_attachment_storage`, the database table's shape and rules: the day's
  latest reading and thirteen months of days. A scope reap keeps them until retention, as it
  keeps its database days (#2515), and a reaped tenant or a deleted fork forgets them. `/meters` serves
  it as `storage.attachments {bytes, sampled}`. It never enters `bytes`, whose basis stays the
  scope databases, and attachments stay in `excluded` for that reason.
  - The figure is what the rows record, not what the blob store holds, and it can be off in
    either direction. Bytes in the blob store that no row names (an orphan the sweep of #2314
    has not collected) are not in it. And a fork or snapshot that is itself a stored scope
    carries its parent's rows, which name the parent's blobs, so the same bytes count once per
    copy and the sum can exceed what the store holds. A price per stored byte has to settle
    both before it reads this figure as blob-store bytes.
  - On the hosted plane it is read through the app's `/internal/attachment-size`, behind
    the same gate as every `/internal` route; a co-located scope through
    `HostAdmin.scopeAttachmentBytes`. Each read is bounded like the store read beside it.
  - A deployment built before the route (501, or a route miss) cannot read it. That is
    neither a failure nor a size of 0: the attempt carries no error for it, the day's
    attachment sample stays as it was, and `sampled` counts only the scopes that were read.
  - A failed attachment read keeps the database sample and the store reading taken with it,
    and is the scope's error, as a failed store read is.
  - `/meters` serves each scope's latest attachment day however old it is, with no bound on its
    `read_at`. A deployment rolled back to a version without the route keeps serving the last day
    it read, for up to the thirteen months retention holds it. The store figure has the same gap.
    Both are left as they are here for parity, and an age bound for the two together is a
    follow-up.

### 5.3 Requests, rolled up daily ([#2501](https://github.com/substrat-run/substrat/issues/2501))

The router writes one Analytics Engine datapoint per request it dispatches, keyed by tenant
with the app and scope beside it (`ROUTER_REQUEST_POINT` in contracts names each
ordinal, and the router's own test holds what it writes to that layout). Analytics Engine
keeps those datapoints three months and samples them under load. Billing history needs longer
than that, so the scheduled pass keeps a compact copy.

- **One row per (UTC day, tenant, app, scope)** in the directory's
  `_substrat_request_days`, holding that day's count. A request that resolved to no app
  is kept under none. Counts only: no path, no principal, no content.
- **The total, and its split by status.** `requests` is every request the router routed,
  whatever it was answered. Beside it each row keeps `class2xx` to `class5xx` from the status
  class the router writes, and `rateLimited`, the requests answered 429: the router's own
  rate-limit refusals, and an app's. The router's 502 when no deployment answers is in
  `class5xx`. Which of these a price counts is a later billing decision. The split is kept
  now because it cannot be recovered once Analytics Engine ages the datapoints out.
- **Every count is an estimate.** It is `sum(_sample_interval)` over the day's datapoints,
  never `count()`, and every row says `estimated: true`. `sampled` says whether Analytics Engine
  actually reweighted any of them.
- **Sampled at read time too, which is still to be checked against live data.** The rollup
  asks one fleet-wide question per day. Analytics Engine may answer a large query from a
  sample of its own, and a group with very few requests could then be missing from the answer
  rather than reweighted. How far that happens for this query at the fleet's size has not yet
  been checked against live data. Until it has, no count here is claimed exact, and a missing
  (tenant, app, scope) on a read day is not proof that it served nothing.
- **A closed day, read once.** A day is read an hour after it ends, so the datapoints of its
  last instant have landed, with one query for the whole fleet. The oldest unread day goes
  first, since it is the next one Analytics Engine ages out. A pass reads at most seven days,
  so a first deploy backfills the 85 days it can still reach over about thirteen passes. A day
  read successfully is never read again. The lookback is refused past 88 days, so the first day
  read starts within 89 days, the shortest three months. Further back, the datapoints may have
  begun to age out, and a part of a day, or an empty answer, would pass for the whole day.
- **After the scheduled work, and bounded.** The phase runs after all the scheduled work of the
  pass, just before the access-log drain, since it waits on an outside service and nothing else
  depends on it. Each read has a deadline (30 seconds), and a read past it is an ordinary failed
  day. The most the phase can delay is the drain, which then ships the phase's own access rows
  in the same pass.
- **A failed read writes nothing, and ends the pass's reads.** `_substrat_request_day_reads`
  keeps one row per day the rollup tried: when, whether a read succeeded, and why the last one
  failed. A failed day is tried again an hour later, and the days after it wait for the next
  pass, so a standing failure (a credential without Analytics Engine read, a wrong dataset, an
  outage) costs one query a pass, not a batch. It reaches the failure digest once, when its
  streak begins: a failure that repeats the previous attempt's error is counted, not mailed
  again, until a read succeeds. It stays visible all the same. Each failed attempt carries its
  run on (`failingSince`, `failingCount` on the day's record), and the scheduled pass's log line
  names the run on every pass it lasts: its error, when it began and how many attempts it holds.
  That includes the passes between hourly retries, which read nothing: they take the run from the
  newest attempt on record, add no attempt to it and mail nothing.
  A malformed count refuses the whole day.
- **A saturated day is visible, and blocks nothing.** One query answers at most 50,000
  (tenant, app, scope) groups. A day with more would be a part of the day passing for the
  whole, so it is refused and recorded with `saturated: true` on its record. It is reported
  once and not read again, since its group count will not shrink, and the days after it are
  still rolled up. Reading such a day needs a paged read, which this is not yet.
- **A day without traffic is not a day not yet read.** `GET /meters/requests` (staff-only)
  serves the rows over an inclusive window of days (by default the 31 days ending today),
  together with the record of each day in the window, so a surface can tell the two apart.
- **Kept for the billing horizon.** The day rows follow `BILLING_ROLLUP_RETENTION_MONTHS`, as
  the daily meter snapshot's do (§5.1). Until the maintainer's bookkeeping sets that horizon it
  is `null` and nothing is pruned: keeping everything is the reversible default, since a pruned
  row cannot come back. No existing retention follows it; the storage gauge stays thirteen
  months and model usage 400 days.
- **Kept when a tenant is reaped, on purpose.** Reaping a tenant (§4.8) deletes the storage
  gauge's rows with its scopes, but not its request rows, as model usage is kept too. They
  are what a final invoice, or a dispute about one, is answered from. They hold counts only,
  and they leave with the billing horizon like every other row.
- **Hosted only, for now.** The reader needs the account's Analytics Engine and the router's
  dataset (`ROUTER_ANALYTICS_DATASET`), never defaulted. Without them the phase does not run,
  and a self-hosted directory keeps the empty tables.

## 6. Auth: the sequencing

**Identity does not gate building this.** The data model — tenant record, lifecycle,
entitlement store, audit log — needs to know *that* there is an actor, not *how* it
authenticated. §4.4's `PlatformActor` is that seam: implement it now, run a dev stub behind
it locally, and the whole control plane is buildable and testable without touching identity.
D-16 already commits to identity being a swappable adapter; this is that being cashed in.

Two consequences:

1. **Real auth gates *exposing* the console, not *building* it.** Nothing with cross-tenant
   reach goes anywhere non-local on a stub. The demos' former `x-principal`
   header was a dev affordance; a super-admin on top of it is a
   liability, not a milestone.
2. **Platform-staff auth is a different regime from tenant-user auth.** Staff: SSO, MFA, no
   self-service signup, short sessions, a small closed population, plausibly its own IdP
   tenant. Tenant users: the tenant sign-in path, self-service, org membership. Two jobs; only one
   is on this critical path.

Inverting the order means designing the admin's auth before knowing what the admin *does* —
and the actions decide the auth. Whether destructive actions (suspend, archive, entitlement
revocation) need four-eyes approval is a real question that changes the session and approval
design, and it is unanswerable until the action list is real. Build the actions; let them
specify the gate. (Kernel-design open question 14.)

## 7. Consequences and risks

- **Open question 9 is now the center, not a footnote.** The control plane orchestrates N
  per-app deployments: module-version upgrades across apps owned by different
  companies (§7.8, open question 12), migration sweeps, reconciliation, and the fleet view.
  This document builds the *directory-side* control plane. The *deployment-side* one — who
  runs a published module upgrade across apps, and what revalidates app-declared substates
  and custom fields against a new published module version — is the next hard problem and is **not**
  answered here.
- **The directory becomes a real database**, with its own migrations and backup story. Today
  it is an incidental index; after this it holds the tenant registry, the entitlement store,
  the hostname map, and the admin audit log. Losing it is losing the platform, not losing a
  cache. §3.2's reconciliation (tenant-root authoritative, global index a projection) stops
  being a paragraph.
- **`boundary-lint` is unchanged.** The control plane is not module code — it never receives
  a `ctx`, never runs in a scope's serialization domain. It must not acquire a back door into
  scope DBs: the only sanctioned path is §5.4's audited admin-query RPC, and that should be
  lint-visible.
- **Suspension is a live weapon.** Tenant `status: suspended` failing `getScope` closed is
  correct, and is also a one-click outage for a paying customer. It needs the audit log and,
  plausibly, the four-eyes question above.
