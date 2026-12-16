---
status: proposed
layer: kernel
description: A platform-run object per scope, declared as a driver and reached through its own door. #2207.
---

# RFC: scope stores

> **Target architecture — this RFC is a source of the target.** It is the store of
> [target §2](../target-architecture.md#2-inside-an-app-scope-worker-store). What this document
> says is built, or not built, was true on the day it merged; the current state is in
> [target-architecture.md](../target-architecture.md) and only there. One thing changed after it: a
> store is never shared between a tenant's apps, and it is reached with a proof an operation minted
> (K-64).

**Status:** accepted (K-49 and K-50 ratified 2026-10-15; D-63 ratified, with a hash-and-commit pin, once [#2306](https://github.com/substrat-run/substrat/pull/2306) merges; D-64 as proposed on [#2298](https://github.com/substrat-run/substrat/pull/2298) not accepted as written; the envelope's own record, K-52, proposed on the same pull request and ratified 2026-10-16; the open items of §10.8 remain open) · **Tracking:** [#2207](https://github.com/substrat-run/substrat/issues/2207)
· **Evidence:** the `scope-store-binding` spike, summarised in [What the spike showed](#what-the-spike-showed); its code and findings are in the history at commit `f9a9ef5b74`
· **Decisions:** [K-49](../decisions/K-049-a-scope-store-is-a-platform-run-object-per-scope-reached-by-its-own-door.md),
[D-63](../decisions/D-063-a-store-kind-is-platform-code-registered-and-pinned-like-a-connector.md),
[K-50](../decisions/K-050-a-hosted-scope-store-s-lifecycle-is-driven-by-the-platform-from-its-own-record.md)
(the hosted lifecycle, §10)
· **Proposed alternative:** [store-instances.md](store-instances.md), a tenant-level instance
that several verticals of one tenant connect to (not decided)

**Naming:** the code and docs say *driver* for the platform-registered, pinned code that backs
a store (renamed in #2324; recorded in K-53, which K-64 supersedes and which keeps the word). The ratified records K-49, K-50 and D-63 and the proposed
K-52 keep the word *kind*, and mean the same thing by it.

A vertical can hold state in four shapes, and none of them is a service with its own runtime.
`runtimeNeeds.stores` is the vertical's own Durable Object classes. A static `d1` binding is
one database for every tenant. `tenantStores` is one platform-minted relational database per
tenant. `blobStores` is bytes per tenant. Module code has no `fetch`. A connector runs on an
event, at least once. `peerClient` calls another vertical. `ADMISSIBLE_BINDING_TYPES` refuses
`service`, and a `durable_object_namespace` with a `script_name` is refused on a binding the
vertical declares.

The first driver is a graph-database-shaped store: a Python schema and data engine, one
repository per scope, that needs its own script and is called synchronously from the operation the user is waiting on. The mechanism is generic. A new driver
adds a catalog, not a method.

## 1. The trust boundary

The spike ran a counter Durable Object in one worker and addressed it from another with
`idFromName`, through a `durable_object_namespace` binding whose `scriptName` pointed at the
first worker. Two results decide the shape:

- On a script two callers share, the caller chooses the name. One caller incremented
  `tenant-1/vertical-b/scope-1/GRAPH`. The other caller, bound to the same script, read `1`.
  Nothing checked that the name's vertical was the caller.
- One script per vertical closes that. The same name on `store-a` and `store-b` was two
  objects. It does not close the same hole between two tenants of one vertical: they would
  share that script, and a caller who chooses the name can address the other tenant.

So the vertical never chooses the name. `getScopeStore` takes a binding. The platform
builds `<tenantId>/<vertical slug>/<scopeId>/<binding>` from the pair the router asserted
when it dispatched the request, the same pair `getScope` checks against the directory (K-3).

The vertical's worker holds neither the store's Durable Object namespace nor the signing
key. A call leaves the worker as `fetch` of `store.substrat.internal`. Egress forwards
that host to the router's `ScopeStoreCalls` entrypoint and refuses a call that has no
dispatch policy or no scope. The caller is `OUTBOUND_POLICY`, which the router set when
the worker started and which the worker cannot write. The router checks that the scope is
the one in that policy and that the binding is declared on the version being served, signs
the object name, and addresses `substrat-store-<driver>-<vertical>` in the dispatch
namespace. The key is bound on the router and on the store script. This is the same shape
as a call between verticals. The router hands the store's envelope back as the store answered it, a
refusal included, cut by `clientSafeStoreError` to what a client may read, so the store's
`code` reaches the vertical as `storeCode`. An answer outside the envelope is `substrat.bad_envelope`
(502), as on the in-process path. A store it cannot reach is `substrat.unavailable` (503), and a call
the platform refuses carries the refusing rule's code (`substrat.scope_mismatch`,
`substrat.undeclared_binding`, `substrat.reserved_operation`, `substrat.too_large`, #2406) or else
`substrat.refused`. The `substrat.` prefix is the platform's alone (#2815): a store
that answers with it is a bad envelope, so its answer is never mistaken for the platform's.

A direct `durable_object_namespace` binding remains for local development and for tests.
It is not an isolation boundary: code in that worker can address any name the binding
reaches. Hosted isolation is the hop above, not that binding.

The signature is HMAC-SHA256 over the object name. The spike's check compared the MAC to
the header and never to the object being addressed, so one signature opened every object.
The design closes that by having the store script remember the first name it accepts and
refuse a later call that names a different object, including one that carries a valid MAC
for that other name. The object cannot read its own `idFromName`, which is why the
remembered string is the signed name. **This is design intent. The spike does not
implement or exercise it** (see Not yet evidenced). Superseded: the entry module binds an
object to its name by its id instead, and the Ed25519 envelope of §10.3 replaces the MAC
([K-52](../decisions/K-052-the-scope-store-envelope-is-ed25519-per-audience-and-an-object-is-bound-to-its-name-by-its-id.md)).

One script per (driver, vertical), upgraded in place. A new release replaces the script.
The objects keep their storage, and the driver migrates its schema when an object wakes.
A script per (driver, version, vertical) would make the next version an empty object and
would require moving every one, so that model is rejected. See D-63. Who uploads the
script, and what a failed upload does to the vertical's push, is still [#2210](https://github.com/substrat-run/substrat/issues/2210).
`substrat dev` runs the driver's runner in-process and does not upload a script.

What the spike did not show is a Workers for Platforms upload. Local miniflare accepts
`scriptName` between workers it was given. The upload API documents `script_name` and
`dispatch_namespace` on a `durable_object_namespace` binding. Whether a user-worker upload
accepts a binding aimed at a platform script is still to be run on an account that has
the product.

## 2. The door

`ScopeStubOptions` is observers. Its comment says they carry no authority and change
nothing about what the stub may do. `getImpersonatedScope` is a separate door for the
same reason: an authority that arrives as an optional parameter on the ordinary path is
one a caller can forget.

`getScope(…, { store })` would put the store on that options bag. This RFC does not.
The door is `getScopeStore(principal, tenantId, scopeId, binding)`. The returned stub
has `tenantId`, `scopeId`, `subjectKind` and `invoke(operation, input)`. `invoke` takes
no `InvokeOptions`. Passing them is an error, the same rule as a silent `ifMatch`.
The type is `StoreStub<Catalog>`, parameterized by the driver's operation catalog.

`getConnectorScope` and `getSystemScope` do not grow a store parameter in this proposal.
A store call is a decision of the vertical's own operation. A later door can be added
if a connector or a schedule needs one; it is not implied.

## 3. Declaration and binding

`scopeStoreNeed` is `{ binding, driver }`. `binding` uses the SCREAMING_SNAKE rule
`tenantStoreNeed` already has. `driver` is `z.literal('graph')` until a second driver
asks to widen it, which is an additive change, the same intent as the comment on
`tenantStoreNeed.kind`. No default: the driver is the choice.

`runtimeNeeds.scopeStores` and `deployManifest.scopeStores` are arrays defaulting to
`[]`. A binding declared twice, or declared as another store's binding, is refused at
push. `ATTACHMENTS` stays reserved.

The platform does not inject a store binding onto the vertical. `ADMISSIBLE_BINDING_TYPES`
does not grow, and the vertical's upload carries no `SUBSTRAT_STORE_*` namespace and no
HMAC key. An undeclared binding is refused by the router before it signs. The name
`SUBSTRAT_STORE_<BINDING>` is the direct binding used in local development and tests,
and that binding is not an isolation boundary (§1).

**Implementation status.** The implementation stack (#2224, #2225) first injected a raw
`SUBSTRAT_STORE_<BINDING>` `durable_object_namespace` into the serving upload, as temporary
scaffolding. #2247 removed that injection: no upload carries a store binding, and a test
holds the serving and per-version uploads to rule L1 (§10.8 item (d), §10.9 step 2). The
router hop of §1 is #2254.

A push that names a driver with no registration is refused twice: by the CLI's push check,
and again by the control plane on upload. A declaration the platform cannot run is not
stored as if it could. See D-63.

The vertical slug is not a field of the Cloudflare host today. It comes from the scope
record when the control plane is present, and from the host option the pure adapter
takes for dev and tests. The host needs it to build the object name. A deployed vertical's
host has no control plane, so in production the name is built by the router and the
control plane, from their own records, and never by the vertical (§10.6).

## 4. The envelope

One envelope, over the object's `fetch`. The request is `{ operation, input }`. The
response is `{ result }` or `{ error: { code, status, body } }`. `StoreError` extends
`SubstratError` with a closed code derived from the status. The store's own `code` and
`body` ride in `extensions`, the way `PermissionDenied` and `ImpersonationRefused` keep
a closed code and add their own facts.

Reserved names, only the platform may send:

| operation | input | result | what it does |
|---|---|---|---|
| `substrat.export-page` | `{ cursor, maxBytes }` | `{ tables, next, revision }` | one page of the driver's dump: table fragments, an opaque cursor for the next page, and an opaque revision (D-69) |
| `substrat.stage-page` | `{ stageId, seq, tables }` | `{ staged }` | hold one page of a dump aside, changing no data a call reads (only `substrat.size`, which counts held stages). A `seq` already held answers `staged: false` |
| `substrat.commit-stage` | `{ stageId }` | `{ tables }` | replace the whole object with the stage, atomically. The one step that changes the object |
| `substrat.discard-stage` | `{ stageId }` | `{ discarded }` | drop a stage, and say whether the object held it |
| `substrat.size` | none | `{ bytes }` | the object's whole storage. The spike read `databaseSize` |
| `substrat.wipe` | none | `{}` | remove all of it |
| `substrat.fence` | none | `{}` | a deletion's wipe (D-71). The store entry answers it and the driver never sees it: the entry writes a tombstone, waits out the calls inside the driver, hands the driver `substrat.wipe`, and from then on refuses every `caller` call and every platform `stage-page`, `commit-stage` and `write-settings` (§10.5) |
| `substrat.erase` | `{ subjectId }` | `{ erased }` | the driver's answer to subject erasure (#2068, D-45) |
| `substrat.selfcheck` | none | `{ operations, settings? }` | build the driver's whole runtime, then name the catalog it serves (#2814), and the settings namespaces it takes (D-100) |
| `substrat.read-settings` | `{ namespace }` | `{ document, revision, status? }` | the settings document the object holds for one namespace, its revision (the sha256 of its UTF-8 bytes), and the driver's word on what it started; `document` and `revision` are `null` when none is stored (D-100) |
| `substrat.write-settings` | `{ namespace, document, ifRevision }` | `{ revision, changed }` | store or, with `document: null`, remove one namespace's document, compare-and-set on `ifRevision`. Refused with 404 `settings_unknown`, 409 `settings_conflict` (with the current `revision`) or 422 `settings_refused`, judged in the order namespace, stored bytes, `ifRevision`, content (D-100) |

The store accepts a reserved name only when the envelope's audience is `platform`. The spike
had no audience. Its MAC covered the name alone, and the control plane made it with the same
key the router used. Since #2293 the control plane signs the Ed25519 envelope of §10.3 with
its own `platform` key (K-52). It calls the store script through the dispatch namespace and
does not go through the vertical. A caller holding a
direct binding, or a request signed for audience `caller`, is refused by the store. The
vertical's stub also refuses `substrat.*` before it fetches, so a vertical cannot ask.
The refusal that matters is the store's. The spike's flag on the caller is not a control:
the caller that holds the binding can leave the flag unset. The spike's MAC over the name
alone, with the audience beside it unsigned, did not carry this either. §10.3 replaced it with
a signed envelope whose audience is inside the signature (Ed25519, K-52).

`substrat.erase` is required of a driver before a hosted deploy stores tenant data. What
it deletes is specified with #2068. This RFC only reserves the name and requires the
operation to exist, so a driver cannot ship without a place for erasure to land.

The driver decides what a dump holds. For the first driver that is the repository. Open sessions
and unsaved drafts are not part of it, so a fork or a restored scope starts without
them. The dump format is `scopeDumpTable` (`packages/contracts/src/introspection.ts`):
name, DDL, columns, rows. Nothing in the four lifecycle operations is specific to that driver.

**A dump moves in pages (D-69).** `substrat.export` and `substrat.import` are gone, with no
compatibility form: a store crossed in one call each way, so it was bounded by the smallest limit on
that path, whatever the driver. A page is a list of table fragments in the shape #2450 gives a scope's
pages, so a table's rows may spread over pages, each fragment names its table again, and every table
appears at least once across a chain (a driver may answer an empty last page). A chain of pages is
one moment of the store: `revision` is opaque, a reader that sees it change along a chain starts
again, and how a driver keeps the promise (a pinned revision, refused writes, a snapshot) is its
own. Any change to what the dump holds changes the revision, the reserved writes included: a
commit, a wipe, and an erase that erased something. The same state reads the same revision across
chains, and a revision that is a hash of the content is allowed, so a commit of identical content
need not move it. A driver never refuses a `maxBytes`; it may cut a smaller page. Under steady writes a multi-page read can answer
409 after three attempts, which the old single call could not; the later bounded paths add backoff.
`maxBytes` bounds the serialized size of a page, except that a page always holds at least one table
heading and one row, so `maxBytes: 1` is valid and means the smallest page. The page the platform
and every host ask for is within the `dumpPageMaxBytes` the registration declares, counted on the
serialized page. A row the driver could not take back in one `substrat.stage-page` is refused by
`substrat.export-page`, naming the table, so that a backup fails when it is taken and not when it
is restored.

A write stages its pages in order under one `stageId` and then commits. A stage that fails or is
abandoned before its commit leaves the object as it was; a lost commit answer can leave it replaced
while the writer reports failure, and the commit is safe to retry. Page 0 of a new stage drops the
old one. A wipe drops every stage, and so does an erase, since a stage may hold the subject: a
restore racing an erase fails at its commit, cleanly. `substrat.size` counts stages. A stage unused
for longer than `STORE_STAGE_MAX_AGE_MS` (seven and a half hours, the age the scope's own staged
load holds) is dropped no later than the next call to the object, so a driver needs no timer. A
commit answers the count of distinct tables, and asked again for the stage last committed it
answers the same count and changes nothing. Only that stage answers: an older one is refused, and a
wipe ends the memory (a new page 0 or an erase does not). A stage id is not used again, so a stage
page naming the stage last committed is refused, and a stage the object does not hold is refused
with status 409, code `stage_refused`. The kernel's `readStoreDump` and `writeStoreDump` are
the reader and the writer every host and the platform use; the writer treats `staged: false` and a
wrong table count as errors.

## 5. Registering a driver

A driver is registered, not owned. The registration lives in this repo, the way `CONNECTORS`
does. It names the driver, the script, the class and the operation catalog. A release of the
driver's code is pinned by two values: the sha256 of the release bundle and the source commit
it was built from, recorded in the registration or in an allowlist file the registration
names (D-63, ratified 2026-10-15). The bytes may live outside this repo and may be published
to the platform first, but a release runs only once both values are pinned here by a
reviewed change. A review of that change is the review of what the platform will run.

A release is published by a person with a staff credential, never by the CI or automation
service token. That rule keys on the actor: the service token resolves to the staff
principal kind too, so publishing refuses a service actor rather than admitting "staff".
The rollout's canary runs on a platform-owned canary object that holds no tenant data and
is never a tenant's scope. It calls every reserved operation (`substrat.size`, `substrat.export-page`, `substrat.stage-page`, `substrat.commit-stage`,
`substrat.discard-stage`, `substrat.selfcheck`, `substrat.erase`, `substrat.wipe`) and asserts each
answer before the rollout continues. A release whose approval records a settings fact (D-100) is held
to the two settings operations and the reserved `_substrat_settings` table too: every chain holds the
table with its two columns and no other `_substrat_*` table, every recorded namespace reads no document
on the fresh object, a namespace no release takes is refused `settings_unknown`, `substrat.selfcheck`
names exactly the recorded namespaces. Before the fixture is loaded, while the object holds nothing
else, the fixture's document for each is written and read back byte for byte, and the object's export
is taken: it carries exactly those documents. A committed stage without settings rows must leave no
document, that export staged and committed must bring each back byte for byte, and the wipe must
remove them, so a commit that ignores the table or keeps documents its stage does not hold is
refused, at a few calls a namespace. A fixture that gives a document for a namespace the approval
does not record is refused before anything is called. A release whose approval records no settings
fact is sent neither operation. Since #2814 the object does not stay
empty: it loads the release's own canary fixture, `driver_<package>/substrat_canary.json`
(a small store dump, `{ tables }`, holding at most 300 rows, and for a release with a settings fact
`settings`, a document per recorded namespace, covered by the release digest and never uploaded into a
script), a row a page between two heading-only pages through the kernel's `writeStoreDumpPages`, must read it back unchanged through
`readStoreDump`, and must then build its runtime over it and serve
exactly the catalog the release's approval records. A release with no fixture is refused. A rollback goes to the immediately previous good
release. The module names in a release are validated, and the names the platform's entry
module imports are reserved. A Python release is one `driver_<package>` package of `.py`
modules and may also carry `python_modules/<path>` for its dependencies (#2390). It does
not ship the workers runtime SDK: the script imports that from the runtime the upload
selects. No driver written outside this repo is registered until a driver
cannot affect data outside the object it serves by construction: a script per tenant, no
outbound access, envelope verification outside the driver, unless a decision record lifts
that rule for it (D-65, D-67).

The platform enforces the sha256; the source commit is what a reviewer checks, and the
link between them holds only as far as the build is reproducible. Every upload of the
script, restore and rollback included, re-hashes the bytes it sends and compares them with
the pin. D-63's "Limits and follow-ups" lists what the pin does not yet settle: withdrawing
a pinned release, a rollback across a schema migration, the canary id, and the allowlist
taking effect at control-plane deploy.

The registration has to show three things. The envelope. The reserved operations,
including `substrat.erase`. No per-object state at module level: an object that wakes
reopens its repository from its own storage. The driver's suite lives in its repo and runs
against the same envelope. This repo's contract suite runs against a trivial test driver
and takes no dependency on a real one.

## 6. The invocation log

An operation name is a fixed label: no `@`, no space and no `:`, at most 64 characters.
The door and the router both refuse anything else.

The host records the call on the request already open: the binding, the operation name,
the outcome and the duration. Not the input. The vertical does not pass an observer.
The platform entry runs the request in an `AsyncLocalStorage`, and the stub reads the
current record from there. An observer the vertical does pass still wins. A call made
where no request is current is not logged and does not throw. Past 16 calls the line
keeps a `storeCallsDropped` count instead of another entry. The principal is the one
the invocation already has. The store does not evaluate it.

## 7. The local runner

D-14 requires the pure adapter to implement the same contract. It does not own an
external process. A runner is handed to `SqliteScopeHost` and satisfies:

- `driver`
- `start` and `stop`
- `invoke(address, request)` where `address` is `(tenant, vertical, scope, binding)` and
  `request` is the envelope, answered with the same envelope
- the reserved operations, on the platform path only

The driver ships the runner. The first driver's is a local process with one repository per address.
The contract suite uses an in-process runner of the trivial driver, on both adapters.
A driver holds its own runner to this section with `scopeStoreRunnerContractSuite`
(`@substrat-run/contract-tests`, #2213), and a dev host reads its bindings from the
declaration with `scopeStoreRunnersFor` (`@substrat-run/adapter-sqlite`).

## 8. Copies, and what a shred reaches

Which stores a scope has is read from the version its script runs, by one rule that the
router's route read and the control plane both apply. A scope pinned to its vertical's
current serving script runs the serving version. A scope with no pin runs its bound
version. A scope pinned to any other script (stamped at provision, or a fork kept on its
copy's script) runs a version nothing names, so it is unknown. Provisioning sets the
serving pin and no bound version, so reading the bound version alone answered "no store"
for an ordinary install. The control plane resolves stores in one place (`scopeStoresOf`)
for backup, full pull, the full tenant export, snapshot, reap, restore, erasure and the
sweep's wipe and storage gauge. The router gives an unknown scope no store, so its store calls are refused.

`mayHoldScopeStores` is the gate. With no driver registered, nothing can hold a store and
every path proceeds as before. Once a driver is registered, an unknown version or an
unreadable manifest makes the operation refuse with 503 rather than skip a store that may
hold data, where a version of the scope's vertical has declared a store (#2394). A store
exists only under a binding some version declared: the router reaches one only through a
version row's manifest, and publish records that row's bindings in the same transaction
(`verticalScopeStores`). So a vertical whose record reads as empty holds no store, and the
path proceeds; a record that cannot be read refuses. A hosted control plane with no route
to the store scripts refuses the same way.

A store dump is opaque to the platform, so a copy can bring an erased subject's rows
back. After a restore, and after a snapshot copy, the platform runs `substrat.erase`
again for every subject whose key row has `shredded_at` set, on every declared binding,
whatever the timestamp. Erase is idempotent. The receipt counts `storeErasuresReplayed`.
A failed call leaves the restore incomplete, and the same call again converges.

Key rows live in the directory, keyed by scope, and a dump does not carry them. So the
replay reads two scopes' marks: the target's, always, because the data now lives there,
and the source's (the upload's stated source, else the dump's `scopeId`) when that source
is a scope of the same tenant on this host. Each subject is erased once. One function
does this for both adapters and the control plane: `replayStoreErasures` in the kernel.

A restore is never refused because its source is unknown. A backup from another host,
an upload, another tenant's scope or a deleted snapshot restores, and the result says
`storeErasureIncomplete` with `storeErasureSourceUnknown` (the restore route answers
`incomplete` and `sourceUnknown`). Running it again does not change that answer, unlike
a failed store call. Both adapters behave the same:

- a reaped source keeps its directory row and its key rows, so its marks are read;
- a deleted snapshot loses its directory row, so its marks are not read.

A scope this host keeps no store for (no binding, or a vertical no store is kept for)
replays nothing and reads no marks. A restore returns the replay's result only when there
is something to report: `storeErasuresReplayed > 0` or `storeErasureIncomplete`. Absent
means no erasure had to be replayed and none is missing, which is also what a restore
returned before stores existed.

A hosted snapshot answers its fork's replay the same way (`storeErasuresReplayed`,
`incomplete`). A restore refuses, before anything is written, a dump store the
destination's version does not declare, or one of another driver.

The gap that remains: a subject erased in a source this host does not know is not
re-erased from the restored stores. Closing it needs a tenant-level erasure ledger that
outlives the scope and travels between hosts. That is not designed here.

A shred calls `substrat.erase` on each declared binding after the scope-side redaction
and before the subject key is destroyed (#2068). The key is what makes every other copy
unreadable, so an empty answer from the stores is a claim that nothing is held, and the
platform does not make that claim when it cannot tell (#2242). Erasure fails closed:

- A scope that may hold a store has its stores erased. "May" means its version's manifest
  declares a store, or the version cannot be named, or its manifest cannot be read, and in
  those last two a version of its vertical has declared a store (#2394). The
  version is the one the router reads (above): the serving pointer's when the scope is pinned
  to the vertical's current serving script, the bound version when it has no pin, and
  unknown otherwise.
- If such a scope's stores cannot be resolved or reached, the erasure is refused (503) and
  the key stays. So does a store that answers with an error. A retry converges.
- A Cloudflare host with no control plane and no `scopeStores.vertical` cannot name the
  scope's store objects. With a store binding present it refuses `unavailable`, as the
  size read and the door do, rather than answering an empty list.
- An empty list means the host knows it holds nothing: no binding, a scope with no
  vertical, or a scope on a vertical the host is not pinned to.

The control plane's rule is gated on the store-driver registry. A push that declares an
unregistered driver is refused, so against an empty registry no deployment can hold a store,
and erasure proceeds as it did before stores existed. `STORE_DRIVERS` registers `graph`
(D-67), so on a hosted control plane the fail-closed arm is live.

`erased` counts what that attempt removed. A retry after a partial failure lists every
binding it asked, with zero for one an earlier attempt already erased. The count is not
carried across attempts.

What remains unsealed is the backup file at rest, until someone restores it. That is
the limit. Tenant deletion wipes each declared store before the scope's own storage
goes. Tenant export reads the store's pages (`substrat.export-page`) through the platform, not
through the vertical.

## 9. Not in this RFC

A real dispatch-namespace upload is [#2210](https://github.com/substrat-run/substrat/issues/2210).
Snapshot, fork, preview, backup and reap are [#2211](https://github.com/substrat-run/substrat/issues/2211).
The storage meter is [#2212](https://github.com/substrat-run/substrat/issues/2212). They
consume the reserved operations above and do not change them.

A store call works during a request. A call from a Durable Object, including a schedule,
does not pass egress and is refused. The platform's own jobs call the store script
directly and are not affected. The first version reaches only the scope the request was
routed to. One script per (driver, vertical) is the cost shape: not one script per live
version. Who is billed for the store script's CPU is part of #2212, and this RFC does
not invent a number.

The door checks the tenant and scope pair and that the binding is declared. It does not
check a permission. The operation that calls does. A store call is not inside that
operation's transaction: if the operation commits and the call fails, the vertical sees
the error. There is no idempotency key. A retry is safe when the operation is. A cold
start is the driver's latency.

`driver: z.literal('graph')` in the Apache-2.0 contracts package is intended. The driver id
is part of the public vocabulary and names a shape, not a product. A second driver widens
the union additively.

Jurisdiction: every scope is `global` today, and a store object follows its scope when
per-jurisdiction ids exist. No placement hint. No keep-alive. No permission model inside
the store.

## 10. The hosted lifecycle is the platform's

*Amendment of 2026-10-13, recorded as [K-50](../decisions/K-050-a-hosted-scope-store-s-lifecycle-is-driven-by-the-platform-from-its-own-record.md).
The owner chose this direction and ratified it together with K-49 on 2026-10-15.*

**Decision.** In a hosted deployment, everything the platform does to a scope's stores is
driven by the platform. That covers export, snapshot, fork, carry, restore, import, reap,
wipe, subject erasure, the size meter, and replaying erasures after a copy. The control
plane drives it, through the dispatch namespace, to the store script. The vertical's own
worker does not drive it, and `CloudflareScopeHost` does not drive it by reading ambient
`SUBSTRAT_STORE_*` bindings. The driver and the vertical come from the control plane's own
reviewed records. Nothing about stores is wired into the vertical's worker, so a deployed
vertical with no control plane needs no record of its own. The vertical never holds a raw
store namespace. It keeps one door, `getScopeStore`, and a call through it takes the router
hop of §1.

### 10.1 Why not wire the vertical

A deployed vertical's host has no control plane: `CloudflareScopeHost` sets `cpLess` when
it is given none (`packages/adapter-cloudflare/src/host.ts`). On main its vertical lookup
for a store therefore reads the `scopeStores.vertical` host option. The lifecycle stack
(#2240–#2247) reads the driver from a `scopeStores.drivers` host option, which only tests set.
To run hosted, that path needs the uploader to write the driver and the vertical into the
vertical's environment, next to the raw namespace binding. Three things are wrong with that:

- It keeps the vertical's code in the trust path. Code in the worker can address any name
  the namespace reaches (§1).
- The vertical states its own identity, and the object name is built from that identity.
- The routes it needs on the vertical (`/internal/scope-store-*`) are deleted again by the
  router hop.

That path would be built, shipped, and then deleted again.

### 10.2 Who can address what

| Caller | Reaches | Through | Its identity comes from |
|---|---|---|---|
| A vertical's operation | The driver's own operations, on a binding the serving version declares, for the scope the request was routed to | `fetch` of `store.substrat.internal`, then egress, then the router's `ScopeStoreCalls` entrypoint, then the store script | The router's `OUTBOUND_POLICY` (vertical, tenant, scope) and the serving version's manifest record |
| The control plane | The reserved `substrat.*` operations, for a scope it operates | The dispatch namespace, then the store script | Its own scope record (vertical) and the manifest of the version the scope's deployment runs, resolved exactly as the router resolves it (§10.6) |
| Anyone else | Nothing | none | none |

A hosted upload carries no `SUBSTRAT_STORE_*` binding. The direct binding, and the runner,
remain for `substrat dev`, tests, and a self-hosted pure host. There the host process is
the platform, and the binding is not claimed to be an isolation boundary.

### 10.3 The signed envelope

A MAC over the object name alone, which is what #2247 and #2254 sign, binds no audience,
no operation and no time. A captured signature therefore stays valid for every operation
on that object, forever. The design replaces it with one envelope that both signers use,
an Ed25519 signature over every field (#2287, `@substrat-run/contracts/scope-store-envelope`):

| Field | Meaning |
|---|---|
| `v` | Envelope version, starting at `1`. The store refuses a version it does not know |
| `aud` | `caller` (the router, for a vertical's call) or `platform` (the control plane) |
| `kid` | The signing key's id: base64url of the first 8 bytes of SHA-256 over its raw public key. A store refuses an id none of its listed keys has |
| `script` | The store script the call is addressed to, as the signer named it. The store compares it with its own name as an opaque string, so an envelope for one driver's script does not open another's |
| `name` | `<tenantId>/<vertical>/<scopeId>/<binding>`, built by the signer from its own records |
| `op` | The operation name |
| `digest` | SHA-256 of the exact request body, which also carries `objectName`, `scopeId` and `binding`, so a signed envelope carries one input |
| `iat` | Issue time, in seconds |
| `nonce` | 128 random bits |

The signature covers a canonical encoding of every field (ten lines since K-67 added the actor, in that order), and
every field travels inside the signed bytes. Nothing the store acts on rides beside the
signature. The store checks, before any of the driver's code runs:

1. The version is known, and (`v`, `aud`, `op`) is in a closed table: `platform` sends
   exactly the reserved `substrat.*` operations, and `caller` sends anything else.
2. `kid` names a listed key for `aud`, the signature verifies under it, and `digest`
   matches the body received.
3. `iat` is inside the freshness window (60 seconds either side).
4. `script` is this store script's own name, and the body names the signed `op` and `name`.
5. The object's own id is `idFromName(name)`. An object is bound to one name by
   construction: a validly signed envelope for another name does not open it, whether it
   has served calls or is fresh, and nothing is stored that the driver could rewrite.

Checks 1–4 are one function, `verifyScopeStoreCall`, which the store entry calls; check 5
needs the object's id and is the entry's own (#2295). The entry reads the body once,
verifies it, and hands the driver those same bytes.

**The size of a call.** The digest is over the exact body, so an entry must hold the whole body
to verify it, and the body is bounded: `STORE_CALL_MAX_BYTES` (contracts, beside the envelope), 4 MiB
in UTF-8 bytes, the unit the digest counts in. The entry refuses a larger one with a plain-text 413,
outside the store envelope like its other refusals, since an answer of the entry's own is never a
store's (#2815). It checks a declared `Content-Length`
first, and refuses before it reads any of the body. A body with no `Content-Length`, or a false one, is
counted as it is read and refused at the limit, the rest unread. Both callers check the same number
before they sign: the platform's `callPlatformScopeStoreAt` throws a 413 `ControlPlaneError`, and the
router's `handleStoreCall` answers 413 to the vertical, in each case with nothing sent. The limit is
the one #2832 shipped; a Python entry that copied the body into Python failed with `exceededMemory`
at about 6 MB (#2811). A store page is at most `STORE_DUMP_PAGE_MAX_BYTES` (3 MiB), so a page and the
call around it stay under it (D-69).

An object admits one envelope once: after the checks above, it spends the envelope's nonce in its
own storage and refuses the same envelope again (K-59, which revisited Q2).

**Who runs these checks.** The store script runs the driver's code, and the driver is not the
platform's code (§1). A wrapper class the driver imports does not hold the checks, because
the driver's own class can leave it out, and a review that "checks one import" proves little.
**The requirement is that the checks run in platform code the driver cannot replace.** The
platform supplies the store script's entry module, and the driver supplies only the class
behind it. That is the role `lint:platform-entry` already plays for a vertical's bundle.
The entry module verifies the envelope and the object's id before it hands the request to
the driver's object (#2295, `packages/control-plane-api/store-entry/entry.ts`, re-emitted under
`lint:store-entry --check`). It constructs the driver once per object instance, with an env that
holds none of the entry's `SUBSTRAT_STORE*` bindings. Two other routes reach the same things,
and the upload closes both with compatibility flags, refusing a driver release that reopens them:
`import { env } from 'cloudflare:workers'` would hand the driver's module every binding of the
script (`disallow_importable_env`), and from compatibility date 2025-11-17 `ctx.exports`, on
the `ctx` the driver is constructed with, would be a loopback to the entry's own object class
and default export (`disable_ctx_exports`). The loopback would still meet every check, but
the driver has no use for it. What the driver keeps is its object's `ctx` (storage included) and
its own bindings. It forwards the object's alarm to it. A driver is otherwise `fetch`-only: an RPC method or a WebSocket handler on its class is not reached.

**What the entry is not.** It is not a boundary against a hostile driver. The driver's module is
evaluated in the same isolate, before the entry's own body, and its class runs with the
object's `ctx`. A driver can therefore replace the globals the checks use, or reach the object's
storage, before or around a check. The entry guarantees that a driver which leaves the checks
out cannot skip them; it does not stop a driver written to interfere with the isolate.
Snapshotting the primitives the checks use in a module evaluated before the driver would
narrow that window without closing it, so it is not done. That boundary is the D-63
review of every pinned release, until a platform mechanism isolates the driver.

**A Python driver.** A Python driver gets the Python twin of the entry (#2296,
`packages/store-entry-python/src/substrat_store_entry.py`), and it runs the same checks
because it runs the same code. Checks 1–4 are not ported to Python. The upload ships
`store-entry/verify.ts`, the function the JavaScript entry calls, bundled as an ES module
(`substrat-store-verify.js`) beside the Python entry, and the Python entry calls it through
the runtime's JavaScript bridge. So the two entries cannot disagree about an envelope. The
Python entry makes check 5 itself (`ctx.id.equals(idFromName(name))`, before the driver is
constructed). It keeps the body in JavaScript: the verifier module reads it once, bounded as above,
and returns the bytes as an `ArrayBuffer`, which the default entrypoint forwards to the object and the
driver's `Request` is built over. The entry makes no Python string of the body, so the driver copies
it into Python only if it asks for text (#2811; the body used to be read twice and copied to Python
each time). It constructs the driver once per object instance with an env stripped of
`SUBSTRAT_STORE*`, and forwards the alarm.
Both flags apply to a Python script unchanged: `from workers import env` reads the same
`cloudflare:workers` env, which `disallow_importable_env` empties, and `ctx.exports` is
absent under `disable_ctx_exports`. The probe shows all of this under `pywrangler dev`. It
builds the script from the bytes the upload ships, and checks every call of a corpus
against the shipped verifier, refusal for refusal.

Against a hostile driver this entry is weaker than the JavaScript one. Python has no private
fields. The driver's module is imported by the entry before the entry's body has finished,
and it runs in the same interpreter. From there it can reach the entry module through
`sys.modules` and replace its functions. It can also reach the entry's object through the
garbage collector, and with it the entry's full env, the store namespace included. So in
Python the stripped env and the cached driver keep a careless driver away from the entry's
bindings, not a hostile one. The control is the same D-63 release review. Not yet shown: a
script that mixes a Python main module with an ES module, uploaded through the
dispatch-namespace API in production. That upload is #2299's, and until it runs there, this
paragraph rests on local workerd.

**Keys (L16).** One Ed25519 signing key per audience. The router holds the `caller` private
key and the control plane the `platform` one. A store script holds only public keys, a list
per audience, so no store script can mint an envelope for itself or for any other script.
The list is what makes a rotation safe: add the new public key to every store script, switch
the signer, then drop the old key. A key listed for both audiences is refused, by the store's configuration
(`scopeStorePublicKeysFrom`) and again by the verifier, which compares decoded bytes, not
spellings: its holder could otherwise sign `platform` envelopes from the `caller` key.
The envelope, the keys and the id binding are recorded as
[K-52](../decisions/K-052-the-scope-store-envelope-is-ed25519-per-audience-and-an-object-is-bound-to-its-name-by-its-id.md),
which amends the MAC, per-script-key and first-name wording of K-49 and K-50.
Generating, provisioning, checking and rotating these keys is
[secrets/store-keys.md](../../secrets/store-keys.md) (`pnpm store-keys`).

### 10.4 What moves and what stays

| Operation | In the stack #2240–#2247 | After this amendment |
|---|---|---|
| `substrat.size` (meter) | Control plane, then the vertical's `/internal/scope-store-sizes`, then the host, then the ambient binding | Control plane, then the store script |
| `substrat.erase` (shred) | Control plane, then `/internal/scope-store-erase`, then the host | Control plane, then the store script |
| `substrat.export-page` (backup, pull, snapshot) | Control plane, then `/internal/scope-store-export`, then the host | Control plane, then the store script |
| `substrat.stage-page`, `substrat.commit-stage` (restore, snapshot) | Control plane, then `/internal/scope-store-import`, then the host | Control plane, then the store script |
| `substrat.wipe` (reap, snapshot delete) | Inside the host's `deleteScopeLocal` / `reapScope`, reached by `/internal/delete-scope` | Control plane, then the store script, before the scope's own delete, sent as `substrat.fence`, which the entry answers and the driver receives as `substrat.wipe` (D-71). Only the control plane fences: the host's own paths still send a plain `substrat.wipe` |
| Erasure replay after a copy | none | Control plane, then the store script |
| A vertical's own operation | `getScopeStore`, then the ambient binding | `getScopeStore`, then the router hop (§1) |

The vertical's `/internal/scope-store-*` routes are never part of a hosted release.
`getScopeStore` and `callScopeStore` stay. The host-side lifecycle (`exportScopeStores`,
`importScopeStores`, `wipeScopeStores`, `eraseScopeStores`) stays for the pure adapter and
for dev, where the host process is the platform.

### 10.5 Each operation

**Export** (backup, full pull, snapshot source). The control plane reads the scope's
bindings from the version record (§10.6) and reads each one's pages with `substrat.export-page`,
in pages of the size the driver's registration declares. It puts the merged pages in the dump's
`stores` as `{ binding, driver, tables }`. A masked pull or a masked
export carries no stores. A store that fails to export fails the export: a dump that says
it is whole while missing a store is not written.

**Restore and import.** In this order: the control plane refuses a dump binding the destination
does not declare (`refuseUndeclaredDumpStores`), loads the scope's own tables (`host.restoreScope`),
then stages the dump's `stores` on each of its bindings with `substrat.stage-page` and commits each
with `substrat.commit-stage`. Only bindings the destination's
version declares, with the same driver, are imported. A dump binding the destination does
not declare refuses the restore before any write. The check therefore runs ahead of
`host.restoreScope`, which loads the scope's own tables first (L8, the recommended answer
to Q4). #2254 does this at `2f442969d` (`refuseUndeclaredDumpStores`, called before
`host.restoreScope`). It reads the destination's declaration through the one resolver of
item (i). Erasures are then replayed (L9–L11):

- The subjects are the union of the target scope's tombstones and the source scope's.
  Each is erased once, on every binding the target declares.
- The source is known when the directory has its row. A reaped scope keeps its row and its
  marks.
- An unknown source never refuses the restore. It is reported as
  `storeErasureIncomplete` with `storeErasureSourceUnknown`, and the route answers
  `incomplete` and `sourceUnknown`. The source's marks were not read, and running the
  restore again does not change that.
- A failed erase is reported as `storeErasureIncomplete` without `sourceUnknown`. The same
  restore again converges.
- A target with no store restores unchanged. The receipt carries no replay fields, and an
  absent receipt field means nothing had to be replayed and nothing is missing.

This is on #2254 as pushed at `2f442969d`: `replayStoreErasures` in
`packages/kernel/src/scope-store.ts`, behind both the host's replay and the control
plane's. Before that commit, #2254 read only the source's marks, through a caught page
loop. Which destination stores the replay reaches is decided by the version resolution in
§10.6 (item (i)).

**Snapshot and fork.** A snapshot is an export of the source scope, then an import into
the snapshot scope, then the replay above. The snapshot scope has its own id, so it has its
own store objects. Deleting a snapshot wipes its stores before its own storage (L6). The
snapshot's replay outcome is reported as a restore's is (L10, L11). #2254 does this at
`2f442969d`: the snapshot route returns `storeReplayFields`.

**Carry and preview.** There is one store script per (driver, vertical), upgraded in place
(D-63). A version carry therefore moves no store object, because the object name has no
version in it. A preview scope is its own scope with its own objects. Its stores are
created and reaped with it, and its outbound effects stay inert as every non-primary
scope's do (#2005).

**Reap and wipe: unroute, then fence the stores, then the scope.** Every path that deletes a
scope's storage first stops the scope being routed. It then calls `substrat.fence` on each
binding (L17), and only then deletes the scope's own storage (L6). The paths are tenant reap,
scope storage deletion, preview reap, snapshot deletion and the sweeper's two reaps. The router
serves a scope while it is active. A vertical call that lands after the wipe would repopulate
the object, which then outlives its scope with nothing left to reach it. A tenant reap and a
retention reap archive the scope first, which stops the routing. Scope, preview and snapshot
deletion unbind its names too.

PR #2285 does this for snapshot deletion, preview reap and the sweeper's snapshot reap. Each takes
every refusal it can decide up front first: the reap claim (a copy move in flight), a copy the
platform cannot reach, and the store resolution. A refused delete therefore leaves the scope
routed and its stores untouched. Only then does it unbind every hostname of the scope, fence and
delete.

Unbinding by hostname is the fast path, not a drain: a request already running, or a call signed and
still on its way, is not stopped by it. The durable fence is the object's own (D-71). The store entry
answers `substrat.fence`: it writes a tombstone, waits out the calls inside the driver, hands the driver
`substrat.wipe`, and writes the tombstone again, since a driver's wipe may `deleteAll()`. The object then
refuses every `caller` call with 410 (`store_fenced`), whenever it was signed, and every platform
`stage-page`, `commit-stage` and `write-settings` (D-100); a `read-settings` reaches the driver. The check is made in the object because a check at signing cannot stop
a call signed just before it. No router, no driver and no envelope changes for this. The stores are read
again once the scope is no longer served, so the fence reaches every binding a running request could still name. A plain
`substrat.wipe` fences nothing, and the canary and the contract keep using it.

Where the scope's row outlives the fence (scope reap, tenant reap, retention), the directory records
`stores_fenced_at` immediately before the first fence, and only if the scope is still archived, so an
unarchive that got in first wins. From then on the scope cannot be unarchived or restored into, and its
tenant cannot be un-deleted, each refused naming a new scope as the way out. The fence waits for a call
until its `fetch` returns, so a driver does all its writing before it answers, which the review of a
release holds (D-63).

A wipe that fails stops the delete. The scope's own storage is not deleted around the
store, and the delete is retried. `platformStoresFence` does this by throwing when
a store call fails. A path that cannot tell which stores a scope has must fail the same way
(L7). #2254 does this: a scope whose stores cannot be named, or a hosted control plane with
no route to the store scripts, refuses the delete with 503 and keeps the scope (item (j)).

**Subject erasure, fail closed.** Erase never concludes "nothing to erase" when it cannot
tell. The key is destroyed only after every store that may hold the subject has answered.
"Cannot tell" and "cannot ask" are `unavailable`, which is 503
(`packages/contracts/src/errors.ts`). 502 stays what it already means: a downstream that
answered badly (`substrat.bad_envelope`). There are two arms. They are written in the #2242 review
fix, which was not pushed when this amendment was written (local head `a070e7f46`; the
pushed #2242 is `6349900b3`, where a host with no control plane and no configured vertical
reads as "no store" and fails open):

- **Host arm** (the pure adapter, dev, and any host holding a direct binding or a runner).
  If the host has no control plane and no configured vertical, it cannot tell which objects
  belong to the scope. It refuses `unavailable`, as the size read and the door do, and the
  subject key survives (`erasureStoreVertical` in `adapter-cloudflare/src/host.ts`). With a
  control plane, a scope row with no vertical is a known "no store", because nothing names
  an object for it.
- **Control-plane arm** (`mayHoldScopeStores` in `control-plane-api/src/api.ts`). It is
  gated on the registered drivers. With none registered, no deployment can hold a store,
  because a push of one is refused, so the arm answers "no store". `graph` is registered,
  so it is live on a hosted control plane.
  - No vertical means no store.
  - Otherwise the version the scope's deployment runs decides (§10.6), with unknown for the
    by-slug rung.
  - An unknown version, or a manifest that cannot be read, may hold a store.
  - A version with no manifest predates kept manifests, and so predates scope stores, and
    holds none.
  - A deployment that may hold a store and cannot be asked keeps the key and answers 503.

The #2242 fix asks the **vertical** (`scopeStoreErase`), which is an interim step: #2254
removes that `VerticalClient` method. After #2254, the shred route erases straight from the
control plane to the store script. The predicate that decides which stores it must reach
is the control-plane arm above. #2254's shred uses that arm, through the control plane's own
resolver and the same gate, and calls the store script itself (item (k)). The host arm stays
the rule for dev and self-host.

A bind that races an erase either sees the erase or fails (L19). The erase reads the
declared bindings and then destroys the key. A bind landing in between could add a binding
the erase never reached. So the erase runs under the same fence a bind takes on the scope,
or it re-reads the resolution after its store calls and starts over if the resolution moved.

PR #2285 takes the first form. Both arms, the orchestrated finalize and the direct shred, take one
atomic claim just before the key goes (`SUBJECT_ERASURE_CLAIM_SQL`). It requires the bound
version, the serving pin, the copy inventory and the serving pointer's exact (ref, version) pair
to still be what the erasure read, and it moves the erasure epoch every bind compares. A bind
that lands first fails the claim (412, key kept). One that lands after is refused. A version's
manifest does not change after publish, so the version identity fences its store set.

**Size and the meter.** The daily sweep calls `substrat.size` per declared binding. A store
that cannot answer leaves that day's store rows unsampled. It is never written as `0`.

### 10.6 Where the driver and the vertical come from

**The vertical** comes from the directory's scope record, `scopes.vertical`. That record
is the control plane's own, and no deployed vertical writes it.

**The version is one resolution, shared by the router and the control plane:** the version
the scope's deployment runs (L14).

- **When the scope rides the serving pin**, that is, the scope's `serving_ref` equals the
  vertical's current serving pointer's ref, it is the version that pointer names.
- **When the scope has a `serving_ref` that is not the pointer's current ref**, the
  pointer's version is not what the scope runs, so it is unknown. Provisioning stamps
  `serving_ref` when the scope is inserted, and the pointer moves on afterwards. A snapshot
  of a source resolved by slug is pinned to its copy's script.
- **When the scope has no `serving_ref`**, it is the bound version,
  `scopes.vertical_version_id`.
- **Otherwise** it is unknown.

Unknown fails closed: an erase may hold a store, a wipe or a restore stops, and the meter
reports the day as unsampled.

This matters because provisioning sets `serving_ref` and leaves `vertical_version_id` null.
Only a bind sets the version id. So an ordinary install has a serving pin and no bound
version.

**Both sides now resolve this way** (items (i) and (q)). Before, neither did:

- The router (`READ_ROUTE_SQL`) read `scopeStores` from the serving pointer's version
  whenever the scope's `serving_ref` was set, even when that ref was not the pointer's
  current one, so it could read a manifest for a scope that does not run it.
- The control plane read `vertical_version_id` only. `manifestStores`, the sweeper's
  `wipeDeclaredScopeStores` and the sweeper's meter read all treated a null id as "no stores".
- The #2242 fix's `mayHoldScopeStores` was the closest. It took the pointer's version only
  when the pointer's ref was the scope's ref, and otherwise read unknown as "may hold".

**The failure this closed, on the common path.** An install pinned to the serving script writes to a store
through the router. Its backup then carried no stores, its reap skipped the wipe, its restore
skipped the replay, and shred destroyed the key while the store still held the subject. That
broke L6, L7, L9, L12 and L15. Item (i) fixed it with one rule that the router and the
control plane both apply.

**The bindings and drivers** come from the resolved version's reviewed manifest record:
`vertical_versions.manifest_json`, field `scopeStores`, parsed by `storedDeployManifest`.
It was accepted at push against `STORE_DRIVERS` (D-63) and is not edited afterwards. The
router does not trust the vertical's claim about which bindings exist.

**Reading the record.** A missing manifest is "no stores" only where the version predates
kept manifests. An unreadable one fails closed: 503, or "may hold" on the erase arm.
`declaredStoresOf` in #2254 already does this.

**Bindings a later version dropped (L17).** Object names carry no version, and the script
is per (driver, vertical). A later version that drops a binding, or changes its driver (which
points it at another script), would leave the old objects holding data. Export, wipe, erase
and the meter would never reach them again, and an erase would destroy the key with the
subject still in the orphan.

A push is not the only way in. A bind, a promote, a rollback of the serving pointer, and a
serving re-upload onto an older version can each change a scope's resolved set of
(binding, driver) to one that lacks a binding or driver changes it. The rule (L17) is that no
operation may change that set while objects of the old set may exist, unless the old
binding stays reachable.

The primary answer (Q5) makes "stays reachable" true by construction. The set the lifecycle
reaches (export, wipe, erase, size) is the vertical-wide union of every (binding, driver) any
version of the vertical has declared, computed from `vertical_versions`. An object that was
never written answers empty. The alternative is a refusal at every one of those doors.

PR #2292 implements that answer, the accepted Q5 answer. The union is a directory record,
`vertical_scope_stores`, kept by `publishVersion` in the transaction that inserts the version, and
read by its keys (`HostAdmin.verticalScopeStores`), with no per-version work once the vertical is
marked indexed. A version stored before the record, or loaded by a directory restore from an older
dump, leaves its vertical unmarked, and the first read or publish indexes every version of it,
oldest first. A driver change is refused at publish (`conflict`), judged against every older version: a
binding keeps its driver for the life of its vertical, so the union holds one driver per binding and a
dump never names one binding twice. A manifest that declares one binding twice is refused there
too. Nothing retires a binding yet (item (v)). A
restore still imports only the running version's bindings (L8), so an export leaves out a binding
only an earlier version declared when its export is empty, and refuses one that holds data, naming
the binding and the way out.

Nothing here is per-vertical configuration that a worker carries. A deployed vertical with
no control plane is covered by the records the platform already keeps.

### 10.7 Rules

Each rule is one assertion a test can make. The follow-up issues cite these ids.

| Id | Rule |
|---|---|
| L1 | A hosted serving upload carries no binding named `SUBSTRAT_STORE_*`, whatever `STORE_DRIVERS` holds. With L18, that holds for every name in the upload, the vertical's own included |
| L2 | A hosted `getScopeStore` call leaves the worker only as `fetch` of `store.substrat.internal`. With no direct binding and no runner configured, the host never falls back to an ambient binding |
| L3 | The router refuses a `substrat.*` operation, a scope other than the routed one, and a binding the serving version does not declare, before it signs |
| L4 | The store refuses an envelope whose signature fails, whose `kid` names no listed key, whose `script` is not its own, whose `digest` does not match the body, whose `aud` does not match `op`, whose `iat` is outside the window, or whose `name` is not the name of the object's own id. Each is checked before driver code runs |
| L5 | A signature for one object, operation or audience does not open another. A validly signed envelope for name Y is refused by the object whose id is `idFromName(X)`, used or fresh |
| L6 | Every scope-deletion path stops routing the scope, then calls `substrat.fence` on each binding (the driver receives `substrat.wipe`), then deletes the scope's storage, in that order. A fenced object refuses every `caller` call and every platform call that would write (D-71) |
| L7 | A failed or undecidable wipe stops the delete, and the scope's own storage is left for the retry. The delete never proceeds around the store |
| L8 | A restore imports only bindings the destination version declares with the same driver. Any other dump binding refuses the restore before any write, ahead of `host.restoreScope`. This is the recommended answer to Q4, pending its decision |
| L9 | A restore re-erases the union of the target's and the source's tombstoned subjects on every binding the target declares, each subject once |
| L10 | An unknown source never refuses a restore. It yields `storeErasureIncomplete` and `storeErasureSourceUnknown` |
| L11 | A failed replay erase yields `storeErasureIncomplete` without `storeErasureSourceUnknown`, and the same restore again converges |
| L12 | Subject erasure never destroys the key while a store that may hold the subject has not answered. "Cannot tell" counts as "may hold", on both arms of §10.5 |
| L13 | A store that cannot report its size is not recorded as size `0` |
| L14 | The driver, the bindings and the vertical for any store call, from the router or the control plane, come from one shared resolution: the scope record's vertical, and the manifest of the version the scope's deployment runs. That is the pointer's version only when the pointer's ref is the scope's `serving_ref`; the bound version when the scope has no `serving_ref`; unknown otherwise, which fails closed. Never from the vertical's environment |
| L15 | A masked export or pull carries no stores, and a failed store export fails the export |
| L16 | One store-envelope signing key per audience, held only by that audience's signer. A store script holds only public keys, a list per audience, and never a key that can mint an envelope. No signer holds a key for an audience it does not sign (K-52) |
| L17 | No operation (push, bind, promote, rollback of the serving pointer, serving re-upload) changes a scope's resolved set of (binding, driver) while objects of the old set may exist, unless the old binding stays reachable. Recommended (Q5): the lifecycle reaches the vertical-wide union of every (binding, driver) any version has declared |
| L18 | A vertical-declared name (store binding, static binding, Durable Object binding) starting with `SUBSTRAT_STORE_` is refused at push and again at upload |
| L19 | A bind that races a subject erasure either sees the erase or fails. The erase never destroys the key after a bind added a binding it did not reach |
| L20 | Store script names are injective: two different (driver, vertical) pairs never get one script name. The store-script name namespace is reserved: no vertical script name can fall in it. A driver id matches `[a-z0-9]+`. Each is refused at registration or at push, with a test |

### 10.8 What #2254 already does, and what is open

#2254 already does most of this decision, together with the stack it lands on: #2242 (the fail-closed erase arm), #2243 (dumps carry stores), #2246 (the store-call line) and #2247 (no store binding on any upload, injective store script names). The letters are kept stable, so a closed item keeps its letter in the first table.

| Already in #2254 and its base | Where |
|---|---|
| The control plane drives size, erase, export, import, wipe and replay straight to the store script through `DISPATCH` | `control-plane-api/src/platform-scope-stores.ts` |
| The vertical's `/internal/scope-store-*` routes and their `VerticalClient` methods are removed | vertical-host, control-plane-api |
| A vertical's call goes `store.substrat.internal`, then egress, then `ScopeStoreCalls`, which refuses `substrat.*`, a foreign scope and an undeclared binding | `contracts/src/scope-store-transport.ts`, `apps/router/src/store-calls.ts` |
| Restore erasure replay, with target and source marks and an unknown source reported | `replayStoreErasures`, `storeErasureSourceUnknown` |
| (d) No upload carries a store binding, and the injector is gone. The serving and per-version uploads build their bindings in one function, which a test holds to L1 | `verticalUploadBindings`, `scopeStoreUploadPlan(…).bindings` is `[]` (#2247) |
| (e) A host with ambient store bindings and no way to name the scope's objects refuses an erase (`unavailable`) rather than answering an empty list | `erasureStoreVertical` (#2242) |
| (g) A dump binding the destination does not declare, or declares as another driver, refuses the restore ahead of `host.restoreScope` | `refuseUndeclaredDumpStores` |
| (h) The snapshot route reports its erasure replay | `storeReplayFields` |
| (i) One resolver names a scope's stores, the rule of §8: the serving version when the scope is pinned to its vertical's current serving script, the bound version when it has no pin, and unknown otherwise. Backup, full pull, the full tenant export, snapshot, reap, restore, the import check, shred and the sweeper all use it | `scopeStoresOf` |
| (j) Every store path fails closed once a driver is registered: a version that cannot be named, a manifest that cannot be read (both where a version of the vertical declared a store, #2394), or a hosted control plane with no route to the store scripts refuses with 503, and the reap keeps the scope. The sweeper's fence and meter go through the same resolver | `scopeStoresOf`, `unreachablePlatformScopeStores`, `declaredScopeStoresFence`, `declaredStoreSizes` |
| (k) Shred erases the stores through the same resolver and gate (`mayHoldScopeStores`), on the orchestrated and the direct paths, and refuses with 503 before the key goes. With no platform path, the host's own co-located stores are erased in its finalize | `platformStoresOf`, `finalizeSubjectShred` |
| (l) A vertical cannot declare a binding in the `SUBSTRAT_` namespace, so no declared binding reads as a store binding | `control-plane-api/src/deploy.ts` (declared-binding check) |
| (p) Store script names are injective over (driver, vertical), and the `substrat-store-` name space is reserved against vertical scripts | `scopeStoreScriptName`, `platformScriptCollision` (#2247) |
| (q) The router's route read applies the same rule as (i), so a scope pinned to another script gets no store | `READ_ROUTE_SQL` |
| (n) Export, wipe, erasure and the meter reach every binding any version of the vertical declared, a driver change is refused at publish, and an export leaves out an empty binding only an earlier version declared and refuses one that holds data (#2292, the accepted Q5 answer) | `vertical_scope_stores`, `HostAdmin.verticalScopeStores`, `scopeStoreReachOf` |
| (b), (o) The platform's store entry runs checks 1–5 in front of the driver, evidenced on workerd with the counter test driver uploaded as the platform uploads it. No store script is uploaded behind it until #2210 (#2295) | `withStoreEntry`, `apps/vertical-egress/test/store-entry.workerd.test.ts` |
| (c) The platform hop is the Cloudflare host's default, control plane or not. Only a runner or `transport: 'binding'` takes another path, `'platform'` beside runners is refused, and on the hop the host's local size, export and erase refuse (`unavailable`) instead of answering "no stores" (#2294) | `scopeStoreTransportOf`, `refuseLocalStoresOnPlatform` |
| (a) The name-only MAC is gone. Both signers sign the Ed25519 envelope of §10.3, over the audience, key id, script, name, operation, body digest, time and nonce, and `verifyScopeStoreCall` holds checks 1–4 (#2293) | `issueScopeStoreEnvelope`, `verifyScopeStoreCall` |
| (m) Snapshot deletion, preview reap and the sweeper's snapshot reap decide their refusals, then unbind every hostname, then fence and wipe, then delete. The fence is the object's own, on every deletion path (D-71). Erasure's two arms take one claim that fences the version, the pin and the serving pointer's pair before the key goes (#2285) | `unrouteScope`, `claimScopeScriptReap`, `SUBJECT_ERASURE_CLAIM_SQL` |

Still open:

| | Open item | Rule | Before #2210? |
|---|---|---|---|
| (f) | Replay and wipe skip when the destination's manifest is null. That is correct for a version that predates kept manifests, and needs a test that says so | L9, L7 | No, later |
| (r) | The erasure replay runs inside one request and starts again from the first subject on a retry, so it converges only while it fits one request's budget. Resuming needs a cursor of its own | L9 | No, later |
| (s) | The direct-path shred's audited receipt lacks the platform's store erasures, because the host's `shredSubject` takes no store list. The answer carries them | L12 | No, later |
| (t) | Peer dispatch carries no store list, so a vertical serving a peer call has its store calls refused | L3 | No, later |
| (u) | A store call works only during a request. A call from a Durable Object, a schedule included, does not pass egress and is refused (§9). The platform's own jobs are not affected | §9 | No, later |
| (v) | Nothing retires a binding from a vertical's record (`vertical_scope_stores`, #2292). The step Q5's decision names, export then wipe then delete the record row, does not exist yet. Until it does, each binding no version still declares costs one store call per scope on every export, wipe, erasure and meter run, and its name cannot be declared again as another driver. It is also the way out for a vertical whose record cannot be read | L17 | No, later |
| (w) | The fence ran on local workerd on both entries, the Python one under the runtime's SDK and the pinned `workers-runtime-sdk`. A deployed run on a test account passed. The probe under `pywrangler dev` has to pass in CI (D-71) | L6 | Yes, before the first approval in production |
| (x) | A deleted snapshot or preview loses its row, so `POST /scopes` with that exact id gives a new scope whose stores refuse for good. It fails loudly and holds no data (D-71) | L6 | No, later |

Also open but not on #2254. The stack's `deleteScopeLocal` skips the store wipe when it is
not given a tenant id (#2243). That is in the Cloudflare host (`adapter-cloudflare/src/host.ts`),
reached by the vertical's `/internal/delete-scope`. `SqliteScopeHost` has no
`deleteScopeLocal`, and its `deleteSnapshot` wipes unconditionally. Hosted, the control
plane's wipe makes that path moot. It still breaks L6 on a Cloudflare host that holds a
direct binding, and is fixed before a driver runs anywhere outside the platform hop.

### 10.9 The migration path

In order. Steps 1–7 came before the first driver was registered (#2210): `graph`, under D-67.
Step 9 does not block it.

1. Land the stack through #2254, with the #2242 and #2254 review fixes. #2243 says "Closes
   #2211". It should say "Part of #2211", and #2211 stays open for (j) and L6/L7.
2. Done (#2247). Delete `scopeStoreScriptBindings`. Change the guard from "no driver while the injection
   exists" to L1, asserted on the serving upload with a test-registered driver. Reserve the
   prefix at push and at upload (L18, item (l)), and the store-script name space with
   injective names (L20, item (p)). The positive twin is that the same upload
   still carries the vertical's own declared bindings, none of which can now use the prefix.
3. Done on #2254, and unroute-then-wipe with the bind fence (m) on #2285. One version resolver (L14, items (i) and (q)), called by the router and by every
   control-plane store path, the sweeper included. With it: wipe fails closed on an unresolvable scope (j), the fail-closed
   erase arm on #2254's shred with `unavailable` as 503 (k), and unroute-then-wipe plus the
   bind fence (L6, L19, item (m)).
4. The orphaned-binding rule (L17, item (n)): the union, the accepted Q5 answer, on PR #2292.
5. Done on #2293. The signed envelope (§10.3), signed by the router and by the control plane
   with keys as L16 says. It replaces `signScopeStoreName`, which is deleted.
6. Done on #2294. Make the hosted transport the platform hop. A host with no direct
   binding and no runner, control plane or not, sends a vertical's call to
   `store.substrat.internal`. The ambient path is taken only where a binding or runner was
   given explicitly (L2).
7. Done on #2295. A platform-supplied store entry module that runs L4 and L5 in front of the driver's
   class (o). Its Python twin, for a Python driver, is #2296 and runs the same verifier. The trivial test driver runs behind it, and the contract suite
   asserts L4 and L5 on workerd. An item under "Not yet evidenced" moves to
   "What the spike showed" only when it passes.
8. #2210 itself: the store script upload. It is the first registration, reviewed against
   D-63, uploaded behind the step-7 entry module. The upload runs only a release the
   registration pins (sha256 and source commit): it hashes the bytes it is about to send,
   on every upload including restore and rollback, and refuses a sha256 that is not pinned.
   The commit is checked in review, not at upload. On #2299: a push or a serve uploads a
   missing script at the release the publish flow rolled out, and otherwise never moves it.
   It rebuilds the script at the release it runs only when what the script was built from
   changed (the entry, the verifier, a key list). The sha256 covers the module the entry imports
   as well as every module's name and bytes, so the same modules under another entry are another
   release. On #2309 the control plane also rebuilds every existing script itself, at the release
   it runs, whenever what the platform builds a script from changes (one digest, its
   fingerprint): a bounded walk on its quarter-hourly pass, resumable from a per-driver cursor,
   under the same shared hold a push takes, and on demand by a person (`substrat store-driver
   rebuild`). So a removed key or a verifier fix reaches every script without a push, and
   `store-driver status` names the scripts it has not reached yet.
   On #2300: a release's bytes are stored by a person (a human staff sign-in, never the service
   token), named by that sha256, before or after the pin lands. A rollout of a stored, pinned
   release holds the driver exclusively, against every push and serve of a vertical that declares
   it (each takes a shared hold for its store upload). It canaries the release in the driver's own
   canary script, `substrat-store-<driver>--canary`, on a fresh object whose tenant and scope ids are
   new and whose vertical segment no slug can be, through every reserved operation. Only then does
   it move each vertical that ever declared the driver. A failure returns the verticals it reached to
   the release it started from. A rollback returns to the immediately previous good release, which
   each rollout records. **Proposed on #2300, for the maintainer to confirm:** each pin carries the
   `schema` its release migrates objects to, and no move (a rollout, a rollback, or the return
   after a failure) goes to a lower `schema` than the release it leaves. That is the
   forward-only answer to D-63's "Rollback against a migrated schema"; D-63's text is not changed.
   One request moves at most 100 scripts and then pauses; posting the same rollout, or the same
   rollback, again continues it. One request walks at most 300 verticals, counting every vertical
   any version declared the driver in, and the next continues from a walk ledger of what the attempt
   already walked (#2312), so a fleet of any size converges, a rollback included
   (`control-plane.md` §4.4).
   A `failed` attempt never decides where a rollback goes. An unfinished rollback (`paused`, or
   `diverged`) is continued by posting the rollback again, and while it goes to an earlier release
   every rollout is refused (409). A rollback onto the current release does not block a rollout,
   since a script's schema can keep it from ever finishing. A target that lost its pin holds the driver
   until a control plane that pins it again is deployed (`control-plane.md` §4.4).
   *(Amended by step 4b of `store-driver-release-approval.md`, #2297: the pins above are now live
   approvals recorded by a person, D-65. The upload runs only a release with one, and a target whose
   approval was revoked holds the driver until a person approves it again, with no deploy. The
   first registration is `graph`, by its id and isolation basis under D-67, with no release in
   source.)*
9. Later: the null-manifest test (f), the Cloudflare host's wipe without a tenant id,
   and a door for schedules (§9). Per-object nonce memory is K-59.

What each open PR keeps:

| PR | Keeps | Loses |
|---|---|---|
| #2240 reserved ops | `callReservedStoreOperation`, and `HostAdmin.scopeStoreSizes` on the pure host | `/internal/scope-store-sizes` and `VerticalClient.scopeStoreSizes` (removed in #2254) |
| #2242 erasure | Ordering (redact, erase, then destroy the key), the host arm, and the control-plane arm's rules | `/internal/scope-store-erase`, and the fix's call to the vertical: superseded by the control-plane-direct erase on #2254 (item (k)) |
| #2243 dump, restore, reap | Stores in the dump; on reap and delete the stores are wiped before the scope's own storage (L6), and on restore and import the scope's tables load before its stores; masked exports without stores | `/internal/scope-store-export` and `-import`. `scopeStoreDriver` / `scopeStores.drivers` become dev and test only. "Closes #2211" becomes "Part of #2211" |
| #2244 meter | The gauge table and the sweep | Its reader moves from the vertical's route to the control plane (in #2254) |
| #2246 invocation log | Everything | none |
| #2247 upload plan | `scopeStoreScriptName`, one script per (driver, vertical), made injective in step 2 | The name-only MAC, replaced in step 5 |
| #2249 docs | Its erasure, backup and meter prose, where it agrees with §10 | Wording that describes injecting a binding |
| #2254 platform hop | Almost all of it, (g) and (h) included | The open items (a)–(f), (i)–(q), done as steps 2–7 |
| #2266 CodeRabbit follow-up | Everything | Its note that `scopeStores.drivers` is unwired becomes "dev and test only, by design" |

### 10.10 Failure modes and compatibility

- **A vertical with no stores.** No version record declares one, so nothing is called and
  nothing changes. This is every vertical today.
- **A version that predates kept manifests.** It holds no store, by construction, and is
  treated as none.
- **Mixed versions during a carry.** The object name has no version, so the old and the new
  version address the same object. The driver migrates its schema when the object wakes
  (D-63). The router reads the declared bindings of the version it is serving, so a binding
  a newer version removed is refused from the moment that version serves. That covers access,
  not data: the objects under the removed binding are what L17 is for.
- **A store script older than the envelope.** It cannot exist hosted. The envelope (step 5)
  and the platform entry module that verifies it (step 7) land before the first
  registration (step 8).
- **A store script newer than the signer.** The store refuses an envelope `v` it does not
  know, and the call fails loudly. An envelope change is a new `v` that the store accepts
  before any signer sends it.
- **The control plane cannot reach the store script.** Export fails, restore is incomplete,
  wipe stops the delete, erase keeps the key, and the meter leaves the day unsampled. No
  path reads unreachable as empty.

### 10.11 Tests

- **The guard (L1, L18).** A test-registered driver, a serving upload plan, and no
  `SUBSTRAT_STORE_*` name in it. The positive twin: the vertical's own declared bindings are
  still there. A push and an upload declaring `SUBSTRAT_STORE_X` (as a store, a static binding
  and a Durable Object binding) are each refused, and the twin `STORE_X` is admitted.
- **Resolver (L14).** A serving-pinned scope with a null version id, a scope whose
  `serving_ref` is not the pointer's current ref, a bound scope, and a scope with neither:
  the router and the control plane resolve the same answer, and the second and fourth fail
  closed on every lifecycle path, the sweeper's wipe and meter included.
- **Ordering and races (L6, L19).** A route test where a call after the wipe is refused
  because the scope is unrouted. An erase whose bind lands mid-erase either retries or fails.
- **Orphans (L17).** A version that drops a binding: either the push is refused, or wipe and
  erase still reach the old object, whichever Q5 settles on. The same for a bind, a promote,
  a rollback and a re-upload onto an older version.
- **Script names (L20).** Distinct (driver, vertical) pairs give distinct store script names, a
  vertical whose script name would fall in the store name space is refused, and a driver id
  outside `[a-z0-9]+` is refused. Each has its admitted twin.
- **Router (L3).** `substrat.*`, a foreign scope and an undeclared binding are each refused
  before signing. The twin: a declared binding on the routed scope is signed and dispatched.
- **Envelope (L4, L5).** Unit tests over the canonical encoding. On workerd, through the test
  driver: a wrong audience, a stale `iat`, a validly signed other name, and a replayed
  envelope after the window are each refused. Each has its admitted twin.
- **Lifecycle (L6–L13, L15).** Control-plane route tests with a fake platform caller:
  ordering, a failed and an unresolvable wipe, the import check ahead of the scope's tables,
  the replay's three outcomes, and both erase arms with registered and unregistered drivers.
- **Contract suite.** The same lifecycle assertions on the pure adapter with the in-process
  runner, so dev and hosted agree on the rules.
- **Still owed** after these: a real dispatch-namespace upload (#2210), isolate sharing, and
  resource limits on rejected traffic.

### 10.12 Open questions

| | Question | Recommendation |
|---|---|---|
| Q1 | How long is the freshness window? | 60 seconds. The router and the control plane sign immediately before dispatch, and a long window only widens replay |
| Q2 | Does an object remember nonces inside the window? | Not in v1. The reserved operations are idempotent, a driver call is a vertical retry the window bounds, and nonce memory is a write on every call. Revisit if a driver registers a non-idempotent operation the platform itself calls. **Revisited 2026-11-04: yes** ([K-59](../decisions/K-059-a-store-object-admits-each-envelope-once.md)). |
| Q3 | The platform supplies the store script's entry module (§10.3). How does it hold the remembered name so the driver's class cannot rewrite it? | A platform-emitted entry module with its own re-emit check (`lint:store-entry`), as `lint:platform-entry` has. It holds no remembered name: before it constructs the driver's object it refuses unless the object's own id is `idFromName` of the verified name, which is deterministic and stored nowhere, so there is nothing for the driver's class to rewrite (shown on workerd in #2295). A wrapper class the driver imports is not enough. **Decided 2026-10-15:** the registration review is a standing condition for everything else a driver in the same isolate could do (§10.3), to be revisited before any driver written outside this repo is registered. The id binding, in place of the first-name memory that K-49 and K-50 still describe, is recorded as [K-52](../decisions/K-052-the-scope-store-envelope-is-ed25519-per-audience-and-an-object-is-bound-to-its-name-by-its-id.md) (proposed), which amends both |
| Q4 | Does a dump binding the destination does not declare refuse the restore (L8), or get skipped and reported? | Refuse. A skipped binding is store data silently dropped, and the operator can restore into a version that declares it. L8 is written to this answer and changes if Q4 is decided otherwise |
| Q5 | A bind, promote, rollback, re-upload or push would drop or driver change a binding while objects exist (L17). Drive the lifecycle over a union, or refuse at every door? | The vertical-wide union of every (binding, driver) any version has declared, computed from `vertical_versions`, as the set export, wipe, erase and size reach. It holds whatever moved the pointer. Refusals at every door are the alternative, and would need one at each of the five. **Decided 2026-10-15:** the union. Retiring a binding from it is an explicit step after export and wipe, and the union never shrinks as a side effect of a push. Implemented on PR #2292: a directory record kept at publish, which refuses a driver change there |
| Q6 | Should a schedule or a connector reach a store? | Not in this amendment. When one needs it, it gets its own door, signed by the platform with audience `caller` for the scope it runs in (§9) |
| Q7 | Does the control plane sign `platform` envelopes for every tenant from one place? | Yes. It already operates every scope's lifecycle, and the envelope's `name` is built from its own record, which is the authority this amendment relies on |

## What the spike showed

The `scope-store-binding` spike ran locally on 2026-10-12: miniflare and workerd for the
JavaScript object, `pywrangler dev` for the Python one, with no Cloudflare account and no
dispatch namespace.

1. **A cross-script binding reaches the object.** A worker holding no store class, bound to
   the store's script by `scriptName`, incremented a counter and read it back.
2. **The envelope tells a result from an error.** An unknown operation answered
   `404 { error: { code: "not_found" } }` with no `result`.
3. **Two scopes do not share an object.** A second scope's name on the same script read `0`.
4. **A script shared by verticals does not isolate them.** One vertical incremented a name
   carrying another vertical's slug, and the other vertical read `1`. The name is chosen by
   whoever holds the binding, and nothing checked it against the caller.
5. **One script per vertical does isolate them.** The same name read `0` through a second
   vertical's script: `idFromName` is per script. This countermeasure needs no shared secret.
6. **A signature over the addressed name refuses a caller without the key**, and a signature
   for one name replayed against another is refused too. The object cannot read its own
   `idFromName`, so the signed name is a header the caller sets, and a key holder can sign
   any name: the key has to live in platform code.
7. **Reserved operations.** A vertical was refused `substrat.size`; the platform's caller ran
   `substrat.size`, `substrat.export`, `substrat.wipe` and `substrat.import`.
8. **Eviction.** A new miniflare on the same persisted directory read back the incremented
   and the wiped object correctly: the class keeps no module-level state.
9. **Python.** The same envelope on a Python SQLite Durable Object answered `increment`,
   `read`, a second scope at `0` and `substrat.size`. This was one script binding its own
   class, not a cross-script binding.

## Not yet evidenced

The spike does not show these, and the isolation argument in §1 rests on the first two:

- **First-name memory, and the audience.** Not in the spike. Both are now evidenced outside
  it, on workerd with the counter test driver behind the platform's store entry (#2295,
  `apps/vertical-egress/test/store-entry.workerd.test.ts`): an object refuses an envelope for
  any name but the one whose id it has, and `substrat.*` is refused for any audience but
  `platform`. No real driver is uploaded behind the entry until #2210.
- **The router hop.** `store.substrat.internal`, egress forwarding, the `ScopeStoreCalls`
  entrypoint and the declared-binding check are not in the spike; callers there address
  the namespace directly.
- **`substrat.erase`.** Not implemented by either probe, and the whole-dump export and import the
  spike had (replaced by pages in D-69) were not run on the Python object.
- **Admission before dispatch.** The store initialises its table before the signature is
  checked in the object, and a binding holder can reach object activation for any name.
  Resource limits on rejected traffic are not measured.
- **Hosted behaviour.** A dispatch-namespace upload, isolate sharing, jurisdiction,
  metering, snapshot and reap (§1).

- **The §10 envelope.** Not in the spike. Signed by the router and the control plane and
  verified by the store entry since #2293–#2295.

The spike itself is not extended: the name binding and the audience are evidenced by the
store entry's own workerd suite instead (above). What it does not show stays design.

## Alternatives rejected

- **`getScope(…, { store })`.** Puts an authority on an options bag that the type
  describes as observers. §2.
- **One shared script per driver, and trust the driver.** The spike's shared script did not
  isolate, and the driver is not the platform's code. The host owning the name fixes the
  addressing. The script split fixes the isolate. §1.
- **The vertical pushes its own Python script.** Every vertical then has its own copy
  and version of the driver, which is the opposite of a generic store.
- **The vertical's host drives the hosted lifecycle**, with the driver and the vertical
  written into its environment at upload. The vertical would hold the raw namespace and
  name its own identity, and the routes it needs are deleted by the router hop anyway. §10.1.
- **Folding the store into `tenantStores`.** Wrong level. A scope store is per scope.
  The per-tenant lists being split into `tenantStores` and `blobStores` is a separate
  defect, [#2221](https://github.com/substrat-run/substrat/issues/2221). A store shared by
  the verticals of one tenant is a different level again, argued (not decided) in
  [store-instances.md](store-instances.md).
